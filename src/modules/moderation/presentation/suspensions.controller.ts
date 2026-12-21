import type { APIGatewayProxyHandler, DynamoDBStreamEvent } from "aws-lambda";
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { newId } from "../../../shared/ids";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import { safeIdSchema } from "../../../shared/validation";
import {
  extractAuthContext,
  isLegacyHeaderlessTestEvent,
  isPrivilegedAuth,
} from "../../../utils/authHelper";
import { sendPushToUser } from "../../../utils/webPushService";
import {
  broadcastAppealResolved,
  executeOrgSuspensionInitiation,
  getOrgAppealMessageCount,
  saveAuditLog,
  sendEmailToCompany,
  syncCompanyIncidents,
} from "../../../handlers/moderator/common";

type DynamoRecord = Record<string, unknown>;

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const log = logger.child({ module: "moderation.suspensions" });
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isAuthorized = async (event: Parameters<APIGatewayProxyHandler>[0]): Promise<boolean> => {
  const auth = await extractAuthContext(event);
  return isPrivilegedAuth(auth) || isLegacyHeaderlessTestEvent(event);
};

const pushBestEffort = (userId: string, payload: Parameters<typeof sendPushToUser>[1]): void => {
  void sendPushToUser(userId, payload).catch((err: unknown) => {
    log.error("Error sending push for suspension", { userId, error: errorMessage(err) });
  });
};

const hideCompanyJobs = async (companyId: string, timestamp: string): Promise<void> => {
  const jobsResult = await docClient.send(
    new QueryCommand({
      TableName: tableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :gsiPk",
      ExpressionAttributeValues: { ":gsiPk": Prefix.VACANCIES_INDEX },
    }),
  );
  for (const item of (jobsResult.Items ?? []) as DynamoRecord[]) {
    const empresaUuid = str(item.empresaUuid) || str(item.companyId);
    if (!empresaUuid || empresaUuid !== companyId) continue;
    const pk = str(item.PK);
    if (pk.startsWith(`${Prefix.JOB}#`)) {
      await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: pk, SK: "METADATA" },
          UpdateExpression: "SET estatus = :st, suspendida = :s, updatedAt = :u",
          ExpressionAttributeValues: { ":st": "Oculta", ":s": true, ":u": timestamp },
        }),
      );
    } else if (pk.startsWith(`${Prefix.VACANCY}#`)) {
      await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: pk, SK: "METADATA" },
          UpdateExpression: "SET estado = :st, suspendida = :s, oculta = :o, updatedAt = :u",
          ExpressionAttributeValues: {
            ":st": "PAUSADA",
            ":s": true,
            ":o": true,
            ":u": timestamp,
          },
        }),
      );
    }
  }
};

const restoreCompanyJobs = async (companyId: string, timestamp: string): Promise<void> => {
  const jobsResult = await docClient.send(
    new QueryCommand({
      TableName: tableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :gsiPk",
      ExpressionAttributeValues: { ":gsiPk": Prefix.VACANCIES_INDEX },
    }),
  );
  for (const item of (jobsResult.Items ?? []) as DynamoRecord[]) {
    const empresaUuid = str(item.empresaUuid) || str(item.companyId);
    if (!empresaUuid || empresaUuid !== companyId) continue;
    const pk = str(item.PK);
    const wasHiddenBySuspension =
      item.suspendida === true ||
      str(item.estatus) === "Oculta" ||
      str(item.estado) === "PAUSADA";
    if (!wasHiddenBySuspension) continue;

    if (pk.startsWith(`${Prefix.JOB}#`)) {
      await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: pk, SK: "METADATA" },
          UpdateExpression: "SET estatus = :st, suspendida = :s, updatedAt = :u",
          ExpressionAttributeValues: { ":st": "Activa", ":s": false, ":u": timestamp },
        }),
      );
    } else if (pk.startsWith(`${Prefix.VACANCY}#`)) {
      await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: pk, SK: "METADATA" },
          UpdateExpression: "SET estado = :st, suspendida = :s, oculta = :o, updatedAt = :u",
          ExpressionAttributeValues: {
            ":st": "ACTIVA",
            ":s": false,
            ":o": false,
            ":u": timestamp,
          },
        }),
      );
    }
  }
};

export const initiateSuspension: APIGatewayProxyHandler = async (event) => {
  try {
    const companyId = event.pathParameters?.id || event.pathParameters?.companyId;
    if (!companyId || companyId === "undefined" || !safeIdSchema.safeParse(companyId).success) {
      return jsonResponse(400, { error: "companyId válido es requerido" });
    }
    if (!(await isAuthorized(event))) {
      return jsonResponse(403, {
        error:
          "Acceso denegado: Gestión de suspensiones exclusiva para Moderadores y Administradores.",
      });
    }

    const parseResult = parseJsonBody<DynamoRecord>(event.body, undefined);
    if (!parseResult.success) return parseResult.response;
    const body = parseResult.data;
    const reason = str(body.reason) || "Infracción de términos de servicio y conducta";
    const rawGraceDays = typeof body.graceDays === "number" ? body.graceDays : 4;
    const graceDays = Math.min(Math.max(1, rawGraceDays), 30);
    const auth = await extractAuthContext(event);
    const callerRole = auth.isAdmin ? "ADMIN" : "MODERATOR";
    const callerId = auth.userId || callerRole;

    const profileCheck = await docClient.send(
      new GetCommand({ TableName: tableName, Key: Keys.profile(companyId) }),
    );
    const profile = (profileCheck.Item ?? null) as DynamoRecord | null;
    if (!profile) {
      return jsonResponse(404, { error: "Organización no encontrada" });
    }
    const targetRole = str(profile.tipoUsuario).toUpperCase();
    if (targetRole && targetRole !== "ORGANIZACION" && targetRole !== "EMPRESA") {
      return jsonResponse(400, { error: "El usuario objetivo no es una organización" });
    }
    if (auth.isModerator && !auth.isAdmin && profile.revokedByRole === "ADMIN") {
      return jsonResponse(403, {
        error:
          "Acceso denegado: Esta organización fue restituida por un Administrador Central y no puede ser suspendida por un Moderador de Comunidad.",
      });
    }

    const res = await executeOrgSuspensionInitiation(
      companyId,
      reason,
      graceDays,
      callerRole,
      callerId,
    );
    return jsonResponse(200, {
      message: "Proceso de suspensión iniciado exitosamente",
      companyId,
      status: "En revisión",
      gracePeriodEnd: res.gracePeriodEnd,
      reason,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const cancelSuspension: APIGatewayProxyHandler = async (event) => {
  try {
    const companyId = event.pathParameters?.id || event.pathParameters?.companyId;
    if (!companyId || companyId === "undefined" || !safeIdSchema.safeParse(companyId).success) {
      return jsonResponse(400, { error: "companyId válido es requerido" });
    }
    if (!(await isAuthorized(event))) {
      return jsonResponse(403, {
        error:
          "Acceso denegado: Gestión de suspensiones exclusiva para Moderadores y Administradores.",
      });
    }

    const parseResult = parseJsonBody<DynamoRecord>(event.body, undefined);
    if (!parseResult.success) return parseResult.response;
    const body = parseResult.data;
    const notes = str(body.notes) || "Apelación aprobada. Suspensión revocada.";
    const timestamp = nowIso();
    const auth = await extractAuthContext(event);
    const callerRole = auth.isAdmin ? "ADMIN" : "MODERATOR";
    const callerId = auth.userId || callerRole;

    if (auth.isModerator && !auth.isAdmin) {
      const graceRes = await docClient
        .send(new GetCommand({ TableName: tableName, Key: Keys.suspension(companyId) }))
        .catch(() => ({ Item: null }));
      const profileRes = await docClient
        .send(new GetCommand({ TableName: tableName, Key: Keys.profile(companyId) }))
        .catch(() => ({ Item: null }));
      const graceItem = (graceRes?.Item ?? null) as DynamoRecord | null;
      const profileItem = (profileRes?.Item ?? null) as DynamoRecord | null;
      const adminRoles = [
        graceItem?.initiatedByRole,
        profileItem?.suspendedByRole,
        profileItem?.dictamenByRole,
      ];
      if (adminRoles.some((role) => role === "ADMIN")) {
        return jsonResponse(403, {
          error:
            "Acceso denegado: Esta sanción fue dictaminada por un Administrador Central con autoridad jerárquica suprema y no puede ser revocada por un Moderador de Comunidad.",
        });
      }
    }

    const orgMsgCount = await getOrgAppealMessageCount(companyId);
    if (!auth.isAdmin && orgMsgCount < 3) {
      return jsonResponse(400, {
        error: `Se requieren al menos 3 mensajes de evidencia o justificación por parte de la organización en el chat de apelación para emitir dictamen final. (Mensajes actuales de la empresa: ${orgMsgCount}/3)`,
      });
    }

    await docClient.send(
      new DeleteCommand({ TableName: tableName, Key: Keys.suspension(companyId) }),
    );
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.profile(companyId),
        UpdateExpression:
          "SET estatus = :st, estadoCuenta = :ec, bloqueada = :b, suspensionStatus = :ss, revokedByRole = :rbr, revokedByUserId = :rbu, updatedAt = :u, GSI1PK = :gsiPk, GSI1SK = :gsiSk REMOVE suspensionReason, suspensionGracePeriodEnd",
        ExpressionAttributeValues: {
          ":st": "Activa",
          ":ec": "ACTIVO",
          ":b": false,
          ":ss": "CANCELLED",
          ":rbr": callerRole,
          ":rbu": callerId,
          ":u": timestamp,
          ":gsiPk": Prefix.PROFILE_INDEX,
          ":gsiSk": "ROLE#ORGANIZACION#STATUS#ACTIVO",
        },
      }),
    );

    const notifId = newId();
    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          ...Keys.user(companyId),
          ...Keys.notification(companyId, timestamp, notifId),
          id: notifId,
          type: "SUSPENSION_CANCELLED",
          title: "Apelación Favorable: Suspensión Revocada",
          message: `El proceso de suspensión ha sido revocado y su cuenta se encuentra nuevamente Activa. Dictamen: ${notes}`,
          url: "/notifications",
          createdAt: timestamp,
          read: false,
        },
      }),
    );

    pushBestEffort(companyId, {
      title: "Apelación Favorable: Suspensión Revocada ✅",
      body: `El proceso de suspensión ha sido revocado y su cuenta se encuentra nuevamente Activa. Dictamen: ${notes}`,
      url: "/notifications",
      data: { type: "SUSPENSION_CANCELLED", companyId },
    });

    void sendEmailToCompany(
      companyId,
      "RESOLUCIÓN FAVORABLE: Suspensión Revocada y Cuenta Restablecida",
      `Nos complace informarle que la apelación presentada ha sido evaluada favorablemente. El proceso de suspensión ha sido revocado y su cuenta se encuentra nuevamente activa en JobNet.\n\nDictamen / Notas del Moderador: ${notes}`,
    ).catch((err: unknown) => {
      log.error("Error sending SES email for favorable appeal", { error: errorMessage(err) });
    });

    await saveAuditLog({
      targetId: companyId,
      targetType: "ORGANIZACION",
      action: "REVOCACION_SUSPENSION_RF7",
      reason: `Suspensión revocada / Apelación aprobada: ${notes}`,
      executorId: callerId,
    });

    await broadcastAppealResolved(companyId, "CANCELLED", event);

    await syncCompanyIncidents(
      companyId,
      "RESUELTO",
      `Suspensión revocada / Apelación aprobada: ${notes}`,
      callerRole,
      callerId,
    );
    await restoreCompanyJobs(companyId, timestamp);

    return jsonResponse(200, {
      message: "Suspensión cancelada y cuenta restablecida a Activa",
      companyId,
      status: "Activa",
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const confirmSuspension: APIGatewayProxyHandler = async (event) => {
  try {
    const companyId = event.pathParameters?.id || event.pathParameters?.companyId;
    if (!companyId || companyId === "undefined" || !safeIdSchema.safeParse(companyId).success) {
      return jsonResponse(400, { error: "companyId válido es requerido" });
    }
    if (!(await isAuthorized(event))) {
      return jsonResponse(403, {
        error:
          "Acceso denegado: Gestión de suspensiones exclusiva para Moderadores y Administradores.",
      });
    }

    const parseResult = parseJsonBody<DynamoRecord>(event.body, undefined);
    if (!parseResult.success) return parseResult.response;
    const body = parseResult.data;
    const reason = str(body.reason) || "Dictamen desfavorable tras proceso de evaluación/apelación";
    const timestamp = nowIso();
    const auth = await extractAuthContext(event);
    const callerRole = auth.isAdmin ? "ADMIN" : "MODERATOR";
    const callerId = auth.userId || callerRole;

    if (auth.isModerator && !auth.isAdmin) {
      const profileCheck = await docClient
        .send(new GetCommand({ TableName: tableName, Key: Keys.profile(companyId) }))
        .catch(() => ({ Item: null }));
      const profile = (profileCheck?.Item ?? null) as DynamoRecord | null;
      const graceCheck = await docClient
        .send(new GetCommand({ TableName: tableName, Key: Keys.suspension(companyId) }))
        .catch(() => ({ Item: null }));
      const grace = (graceCheck?.Item ?? null) as DynamoRecord | null;
      const adminRoles = [
        profile?.revokedByRole,
        profile?.suspendedByRole,
        profile?.dictamenByRole,
        grace?.initiatedByRole,
      ];
      if (adminRoles.some((role) => role === "ADMIN")) {
        return jsonResponse(403, {
          error:
            "Acceso denegado: Esta organización fue habilitada o sancionada por un Administrador Central y no puede ser suspendida por un Moderador de Comunidad.",
        });
      }
    }

    const orgMsgCount = await getOrgAppealMessageCount(companyId);
    if (!auth.isAdmin && orgMsgCount < 3) {
      const profileRes = await docClient
        .send(new GetCommand({ TableName: tableName, Key: Keys.profile(companyId) }))
        .catch(() => ({ Item: null }));
      const profile = (profileRes?.Item ?? null) as DynamoRecord | null;
      const graceEnd = str(profile?.suspensionGracePeriodEnd);
      const isPeriodExpired = Boolean(graceEnd) && new Date() >= new Date(graceEnd);
      if (!isPeriodExpired) {
        return jsonResponse(400, {
          error: `Se requieren al menos 3 mensajes de evidencia o justificación por parte de la organización en el chat de apelación para emitir dictamen final anticipado. (Mensajes actuales de la empresa: ${orgMsgCount}/3)`,
        });
      }
    }

    await docClient.send(
      new DeleteCommand({ TableName: tableName, Key: Keys.suspension(companyId) }),
    );
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.profile(companyId),
        UpdateExpression:
          "SET estatus = :st, estadoCuenta = :ec, bloqueada = :b, suspensionStatus = :ss, suspensionReason = :sr, suspendedByRole = :sbr, suspendedByUserId = :sbu, dictamenByRole = :dbr, dictamenByUserId = :dbu, updatedAt = :u, GSI1PK = :gsiPk, GSI1SK = :gsiSk",
        ExpressionAttributeValues: {
          ":st": "Suspendida",
          ":ec": "SUSPENDIDA",
          ":b": true,
          ":ss": "SUSPENDED",
          ":sr": reason,
          ":sbr": callerRole,
          ":sbu": callerId,
          ":dbr": callerRole,
          ":dbu": callerId,
          ":u": timestamp,
          ":gsiPk": Prefix.PROFILE_INDEX,
          ":gsiSk": "ROLE#ORGANIZACION#STATUS#SUSPENDIDA",
        },
      }),
    );

    await hideCompanyJobs(companyId, timestamp);

    const notifId = newId();
    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          ...Keys.user(companyId),
          ...Keys.notification(companyId, timestamp, notifId),
          id: notifId,
          type: "SUSPENSION_CONFIRMED",
          title: "Resolución Final: Cuenta Suspendida",
          message: `Su cuenta ha sido suspendida definitivamente. El inicio de sesión ha sido bloqueado y sus vacantes han sido ocultadas del Job Board. Motivo: ${reason}`,
          url: "/notifications",
          createdAt: timestamp,
          read: false,
        },
      }),
    );

    pushBestEffort(companyId, {
      title: "Resolución Final: Cuenta Suspendida 🚫",
      body: `Su cuenta ha sido suspendida definitivamente. Motivo: ${reason}`,
      url: "/notifications",
      data: { type: "SUSPENSION_CONFIRMED", companyId },
    });

    void sendEmailToCompany(
      companyId,
      "RESOLUCIÓN FINAL: Cuenta Suspendida por Infracción",
      `Le informamos que tras evaluar el expediente y la apelación correspondiente, se ha emitido un dictamen desfavorable. Su cuenta ha sido suspendida definitivamente de la plataforma JobNet, su inicio de sesión ha sido bloqueado y todas sus vacantes han sido ocultadas del Job Board.\n\nMotivo del dictamen: ${reason}`,
    ).catch((err: unknown) => {
      log.error("Error sending SES email for final suspension", { error: errorMessage(err) });
    });

    await saveAuditLog({
      targetId: companyId,
      targetType: "ORGANIZACION",
      action: "SUSPENSION_DEFINITIVA_RF7",
      reason: `Suspensión ejecutada definitivamente: ${reason}. Dictaminado por: ${callerRole}`,
      executorId: callerId,
    });

    await broadcastAppealResolved(companyId, "SUSPENDED", event);

    await syncCompanyIncidents(
      companyId,
      "BLOQUEADO",
      `Suspensión definitiva confirmada para la organización: ${reason}`,
      callerRole,
      callerId,
    );

    return jsonResponse(200, {
      message: "Empresa suspendida definitivamente y vacantes ocultadas",
      companyId,
      status: "Suspendida",
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const getSuspensionStatus: APIGatewayProxyHandler = async (event) => {
  try {
    const companyId = event.pathParameters?.id || event.pathParameters?.companyId;
    if (!companyId || companyId === "undefined") {
      return jsonResponse(400, { error: "companyId válido es requerido" });
    }
    const auth = await extractAuthContext(event);
    const legacyBypass = isLegacyHeaderlessTestEvent(event);
    if (!legacyBypass) {
      if (!auth.isAuthenticated || !auth.userId) {
        return jsonResponse(401, { error: "No autorizado" });
      }
      if (!isPrivilegedAuth(auth) && auth.userId !== companyId) {
        return jsonResponse(403, {
          error: "No tienes permiso para consultar el estado de esta organización.",
        });
      }
    }
    const profileRes = await docClient.send(
      new GetCommand({ TableName: tableName, Key: Keys.profile(companyId) }),
    );
    const graceRes = await docClient.send(
      new GetCommand({ TableName: tableName, Key: Keys.suspension(companyId) }),
    );
    const profile = (profileRes.Item ?? {}) as DynamoRecord;
    const graceItem = (graceRes.Item ?? null) as DynamoRecord | null;
    return jsonResponse(200, {
      companyId,
      estatus: str(profile.estatus) || "Activa",
      bloqueada: Boolean(profile.bloqueada),
      inGracePeriod: Boolean(graceItem),
      gracePeriodEnd:
        str(graceItem?.gracePeriodEnd) || str(profile.suspensionGracePeriodEnd) || null,
      reason: str(graceItem?.reason) || str(profile.suspensionReason) || null,
      createdAt: str(graceItem?.createdAt) || str(profile.updatedAt) || null,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

const imageStr = (image: Record<string, unknown> | undefined, key: string): string => {
  if (!image) return "";
  const raw = image[key];
  if (typeof raw === "object" && raw !== null) {
    const value = (raw as { S?: unknown }).S;
    return typeof value === "string" ? value : "";
  }
  return "";
};

export const handleSuspensionExpiry = async (event: DynamoDBStreamEvent): Promise<void> => {
  for (const record of event.Records ?? []) {
    // Only DynamoDB TTL deletions are expiry events. Manual deletes (e.g.
    // approving an appeal or reactivating a vacancy) must never trigger the
    // automatic suspension/deletion path.
    if (record.eventName !== "REMOVE") continue;
    const principalId = record.userIdentity?.principalId;
    if (principalId !== "dynamodb.amazonaws.com") continue;
    const oldImage = record.dynamodb?.OldImage as Record<string, unknown> | undefined;
    if (!oldImage) continue;
    const pk = imageStr(oldImage, "PK");
    const sk = imageStr(oldImage, "SK");

    if (pk.startsWith(`${Prefix.SUSPENSION}#`) && sk === "GRACE_PERIOD") {
      const companyId = imageStr(oldImage, "companyId") || pk.replace(`${Prefix.SUSPENSION}#`, "");
      const status = imageStr(oldImage, "status");
      if (status !== "IN_REVIEW") continue;
      log.info("TTL expired for company suspension", { companyId });
      const timestamp = nowIso();

      await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: Keys.profile(companyId),
          UpdateExpression:
            "SET estatus = :st, estadoCuenta = :ec, bloqueada = :b, suspensionStatus = :ss, updatedAt = :u, GSI1PK = :gsiPk, GSI1SK = :gsiSk",
          ExpressionAttributeValues: {
            ":st": "Suspendida",
            ":ec": "SUSPENDIDA",
            ":b": true,
            ":ss": "SUSPENDED_BY_TTL",
            ":u": timestamp,
            ":gsiPk": Prefix.PROFILE_INDEX,
            ":gsiSk": "ROLE#ORGANIZACION#STATUS#SUSPENDIDA",
          },
        }),
      );

      await hideCompanyJobs(companyId, timestamp);

      const notifId = newId();
      await docClient.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...Keys.user(companyId),
            ...Keys.notification(companyId, timestamp, notifId),
            id: notifId,
            type: "SUSPENSION_CONFIRMED",
            title: "Resolución Automática: Cuenta Suspendida",
            message:
              "El periodo de gracia para apelar ha concluido sin resolución favorable. Su cuenta ha sido suspendida definitivamente y sus vacantes han sido ocultadas.",
            url: "/notifications",
            createdAt: timestamp,
            read: false,
          },
        }),
      );

      pushBestEffort(companyId, {
        title: "Resolución Automática: Cuenta Suspendida 🚫",
        body: "El periodo de gracia para apelar ha concluido sin respuesta/resolución favorable. Su cuenta ha sido suspendida definitivamente.",
        url: "/notifications",
        data: { type: "SUSPENSION_CONFIRMED", companyId },
      });

      void sendEmailToCompany(
        companyId,
        "RESOLUCIÓN AUTOMÁTICA: Cuenta Suspendida por Expiración de Periodo de Gracia",
        "Le informamos que el periodo de gracia concedido para atender el proceso de revisión de su cuenta ha concluido sin una resolución favorable o sin justificación probatoria. En consecuencia, su cuenta ha sido suspendida definitivamente, su acceso ha sido bloqueado y sus ofertas han sido retiradas de la plataforma.",
      ).catch((err: unknown) => {
        log.error("Error sending SES email for TTL suspension", { error: errorMessage(err) });
      });

      await saveAuditLog({
        targetId: companyId,
        targetType: "ORGANIZACION",
        action: "SUSPENSION_AUTOMATICA_TTL_EXPIRADO",
        reason:
          "Periodo de gracia concluyó sin resolución/apelación favorable. Cuenta suspendida automáticamente.",
        executorId: "SISTEMA_DYNAMODB_TTL",
      });

      await syncCompanyIncidents(
        companyId,
        "BLOQUEADO",
        "Suspensión definitiva automática por expiración de periodo de gracia TTL.",
        "SISTEMA_DYNAMODB_TTL",
      );
    } else if (pk.startsWith(`${Prefix.VACANCY_SUSPENSION}#`) && sk === "GRACE_PERIOD") {
      const jobId = imageStr(oldImage, "jobId");
      const status = imageStr(oldImage, "status");
      if (status !== "EVALUACION" || !jobId) continue;
      log.info("TTL expired for vacancy suspension", { jobId });
      const timestamp = nowIso();

      await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: Keys.vacancy(jobId),
          UpdateExpression:
            "SET estado = :deletedState, suspendida = :s, isDeleted = :del, oculta = :o, deletedAt = :deleted",
          ExpressionAttributeValues: {
            ":deletedState": "Eliminada",
            ":s": true,
            ":del": true,
            ":o": true,
            ":deleted": timestamp,
          },
        }),
      );

      const vacRes = await docClient.send(
        new GetCommand({ TableName: tableName, Key: Keys.vacancy(jobId) }),
      );
      const vacancy = (vacRes.Item ?? null) as DynamoRecord | null;
      if (vacancy) {
        const targetCompanyId = str(vacancy.empresaUuid);
        if (targetCompanyId) {
          const notifId = newId();
          await docClient.send(
            new PutCommand({
              TableName: tableName,
              Item: {
                ...Keys.user(targetCompanyId),
                ...Keys.notification(targetCompanyId, timestamp, notifId),
                id: notifId,
                type: "SUSPENSION_CONFIRMED",
                title: "Resolución Desfavorable: Vacante Eliminada por Expiración",
                message:
                  "El periodo de apelación para su vacante ha expirado sin resolución favorable. La vacante ha sido eliminada definitivamente del Job Board por infracción de normas.",
                createdAt: timestamp,
                read: false,
              },
            }),
          );
        }
      }

      await saveAuditLog({
        targetId: jobId,
        targetType: "VACANTE",
        action: "ELIMINACION_AUTOMATICA_TTL_EXPIRADO",
        reason:
          "Periodo de gracia concluyó sin apelación favorable. Vacante eliminada automáticamente.",
        executorId: "SISTEMA_DYNAMODB_TTL",
      });
    }
  }
};
