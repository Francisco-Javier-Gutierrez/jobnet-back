import type { APIGatewayProxyHandler } from "aws-lambda";
import {
  ScanCommand,
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
  QueryCommand,
} from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { extractIdFromPk, Keys, Prefix } from "../../../shared/db/keys";
import type { LambdaHttpResponse } from "../../../shared/http";
import { parseJsonBody } from "../../../shared/http";
import { newId } from "../../../shared/ids";
import { logger } from "../../../shared/logging";
import { sendPushToUser } from "../../../utils/webPushService";
import { sendStyledJobNetEmail } from "../../../utils/emailTemplate";
import {
  extractAuthContext,
  isLegacyHeaderlessTestEvent,
  isPrivilegedAuth,
} from "../../../utils/authHelper";
import { notifyAllModerators } from "../../../utils/moderatorNotifier";
import {
  sesClient,
  headers,
  saveAuditLog,
  blockCorporateDomain,
  getOrgAppealMessageCount,
  executeOrgSuspensionInitiation,
  resolveChatIncidentParties,
  syncCompanyIncidents,
} from "../../../handlers/moderator/common";

type DynamoRecord = Record<string, unknown>;
type ResolveAction = "approve" | "block" | "evaluate";

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const log = logger.child({ module: "moderation.incidents" });

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
const optionalRecord = (value: unknown): DynamoRecord | null => {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as DynamoRecord;
  }
  return null;
};
const isResolveAction = (value: string): value is ResolveAction =>
  value === "approve" || value === "block" || value === "evaluate";
const respond = (statusCode: number, payload: unknown): LambdaHttpResponse => ({
  statusCode,
  headers,
  body: JSON.stringify(payload),
});

export const getIncidents: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!isPrivilegedAuth(auth) && !isLegacyHeaderlessTestEvent(event)) {
      return respond(auth.isAuthenticated ? 403 : 401, {
        error: "Acceso denegado: listado de incidencias exclusivo para moderación.",
      });
    }

    const result = await docClient.send(
      new ScanCommand({
        TableName: tableName,
        FilterExpression:
          "SK = :sk AND begins_with(PK, :prefix) AND (estatus = :statusPendiente OR estatus = :statusEvaluacion OR estatus = :statusAuditoria)",
        ExpressionAttributeValues: {
          ":sk": "METADATA",
          ":prefix": `${Prefix.INCIDENT}#`,
          ":statusPendiente": "PENDIENTE",
          ":statusEvaluacion": "EVALUACION",
          ":statusAuditoria": "AUDITORIA",
        },
      }),
    );

    const incidents = ((result.Items ?? []) as DynamoRecord[])
      .map((item) => {
        const jobId = str(item.jobId);
        const postId = str(item.postId);
        const companyId = str(item.companyId);
        return {
          id: extractIdFromPk(str(item.PK), Prefix.INCIDENT),
          targetType:
            str(item.targetType) ||
            (jobId ? "VACANTE" : postId ? "POST" : companyId ? "ORGANIZACION" : "GENERAL"),
          targetId: str(item.targetId) || jobId || postId || companyId || "",
          targetTitle:
            str(item.targetTitle) ||
            str(item.jobTitle) ||
            str(item.postTitle) ||
            str(item.companyName) ||
            "Contenido sin título",
          jobId,
          jobTitle: str(item.jobTitle),
          postId,
          postTitle: str(item.postTitle),
          companyId,
          companyName: str(item.companyName),
          candidateId: str(item.candidateId),
          candidateName: str(item.candidateName),
          reporterId: str(item.reporterId),
          reporter: str(item.reporter) || "Anónimo",
          reason: str(item.reason),
          severity: str(item.severity) || "media",
          infraccion: str(item.infraccion) || "otro",
          estatus: str(item.estatus) || "PENDIENTE",
          auditState: item.auditState || undefined,
          auditOpenedAt: item.auditOpenedAt || undefined,
          auditOpenedBy: item.auditOpenedBy || undefined,
          fechaCreacion: str(item.fechaCreacion),
        };
      })
      .sort((a, b) => b.fechaCreacion.localeCompare(a.fechaCreacion));

    return respond(200, incidents);
  } catch (error: unknown) {
    log.error("Unhandled incidents handler error", { error: errorMessage(error) });
    return respond(500, { error: "Error interno del servidor" });
  }
};

export const createIncident: APIGatewayProxyHandler = async (event) => {
  try {
    const parseResult = parseJsonBody<DynamoRecord>(event.body, headers);
    if (!parseResult.success) {
      return parseResult.response;
    }
    const auth = await extractAuthContext(event);
    if (!auth.isAuthenticated && !isLegacyHeaderlessTestEvent(event)) {
      return respond(401, {
        error: "No autorizado. Inicia sesión para enviar un reporte.",
      });
    }
    const body = parseResult.data;
    const jobId = str(body.jobId);
    const jobTitle = str(body.jobTitle);
    const postId = str(body.postId);
    const postTitle = str(body.postTitle);
    const companyId = str(body.companyId);
    const companyName = str(body.companyName);
    const candidateId = str(body.candidateId);
    const candidateName = str(body.candidateName);
    const targetType = str(body.targetType);
    const targetId = str(body.targetId);
    const targetTitle = str(body.targetTitle);
    const reporter = str(body.reporter);
    const severity = str(body.severity);
    const infraccion = str(body.infraccion);
    const rawReason = body.reason;

    if (!rawReason || typeof rawReason !== "string" || !rawReason.trim()) {
      return respond(400, { error: "Missing body parameter 'reason'" });
    }
    const reason = rawReason;

    if (reason.length > 2000) {
      return respond(400, {
        error: "El motivo del reporte excede el límite máximo de 2000 caracteres.",
      });
    }

    const uuid = newId();
    const createdAt = new Date().toISOString();

    const isCandidate =
      (auth.role || "").toUpperCase() === "CANDIDATO" ||
      (auth.role || "").toUpperCase() === "CANDIDATE";

    let resolvedJobId = jobId;
    let resolvedCandidateId = candidateId;
    let resolvedCompanyId = companyId;
    let resolvedJobTitle = jobTitle;
    let resolvedCompanyName = companyName;
    const resolvedCandidateName = candidateName;

    if (targetType === "CHAT" || (targetId && targetId.includes("#"))) {
      if (targetId && targetId.includes("#")) {
        const parts = targetId.split("#");
        if (!resolvedJobId && parts[0]) resolvedJobId = parts[0];
        if (!resolvedCandidateId && parts[1]) resolvedCandidateId = parts[1];
      }
      if (resolvedJobId && (!resolvedCompanyId || !resolvedJobTitle || !resolvedCompanyName)) {
        try {
          const vacRes = await docClient.send(
            new GetCommand({
              TableName: tableName,
              Key: Keys.vacancy(resolvedJobId),
            }),
          );
          const vacancy = optionalRecord(vacRes.Item);
          if (vacancy) {
            if (!resolvedCompanyId) {
              resolvedCompanyId = str(vacancy.empresaUuid) || str(vacancy.companyId);
            }
            if (!resolvedJobTitle) {
              resolvedJobTitle = str(vacancy.titulo) || str(vacancy.title);
            }
            if (!resolvedCompanyName) {
              resolvedCompanyName =
                str(vacancy.company) || str(vacancy.empresaNombre) || str(vacancy.nombreEmpresa);
            }
          }
        } catch (e) {
          log.warn("Could not query vacancy for chat incident", { error: errorMessage(e) });
        }
      }
      if (isCandidate && !resolvedCandidateId) {
        resolvedCandidateId = auth.userId || "";
      }
      if (!isCandidate && !resolvedCompanyId) {
        resolvedCompanyId = auth.userId || "";
      }
    }

    const incidentItem = {
      ...Keys.incident(uuid),
      targetType:
        targetType ||
        (jobId ? "VACANTE" : postId ? "POST" : companyId ? "ORGANIZACION" : "GENERAL"),
      targetId: targetId || jobId || postId || companyId || "",
      targetTitle:
        targetTitle ||
        resolvedJobTitle ||
        jobTitle ||
        postTitle ||
        resolvedCompanyName ||
        companyName ||
        "",
      jobId: resolvedJobId || jobId || (targetType === "VACANTE" ? targetId : ""),
      jobTitle: resolvedJobTitle || jobTitle || (targetType === "VACANTE" ? targetTitle : ""),
      postId: postId || (targetType === "POST" ? targetId : ""),
      companyId:
        resolvedCompanyId ||
        companyId ||
        (targetType === "ORGANIZACION" || targetType === "EMPRESA" ? targetId : ""),
      companyName:
        resolvedCompanyName ||
        companyName ||
        (targetType === "ORGANIZACION" || targetType === "EMPRESA" ? targetTitle : ""),
      candidateId: resolvedCandidateId || candidateId || (isCandidate ? auth.userId : ""),
      candidateName: resolvedCandidateName || candidateName || "",
      // Authenticated identity always wins over client-supplied reporter fields (prevents impersonation).
      reporterId: auth.userId || "",
      reporter: auth.email || reporter || "Anónimo",
      reason,
      severity: severity || "media",
      infraccion: infraccion || "otro",
      estatus: "PENDIENTE",
      fechaCreacion: createdAt,
    };

    // Remove empty attributes
    const cleanItem = Object.fromEntries(Object.entries(incidentItem).filter(([, v]) => v !== ""));

    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: cleanItem,
      }),
    );

    // Notificación en bandeja al denunciante confirmando que la incidencia será revisada por moderación
    if (targetType === "CHAT" && auth.userId) {
      const notifRepId = newId();
      const repJobId = resolvedJobId || jobId || "";
      const repCandId = resolvedCandidateId || candidateId || "";
      const repChatUrl =
        repJobId && repCandId
          ? `/messages?jobId=${repJobId}&candidateId=${repCandId}`
          : "/messages";

      await docClient.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...Keys.notification(auth.userId, createdAt, notifRepId),
            id: notifRepId,
            type: "INCIDENT_REPORTED",
            title: "Reporte Registrado: Incidencia en Revisión 📋",
            message: `Hemos recibido tu reporte sobre la conversación asociada a "${resolvedJobTitle || jobTitle || targetTitle || "la vacante"}". La incidencia será revisada por el equipo de moderación.`,
            incidentId: uuid,
            jobId: repJobId,
            companyId: resolvedCompanyId || companyId || "",
            candidateId: repCandId,
            url: repChatUrl,
            createdAt,
            read: false,
          },
        }),
      );

      void sendPushToUser(auth.userId, {
        title: "Reporte Registrado: Incidencia en Revisión 📋",
        body: `Tu reporte sobre la conversación será revisado por Moderación.`,
        url: repChatUrl,
        data: { type: "INCIDENT_REPORTED", incidentId: uuid },
      }).catch((err: unknown) => {
        log.warn("Could not send push notification to reporter", { error: errorMessage(err) });
      });
    }

    // RF-72: Flag de Suspensión por Denuncias
    // Si una vacante acumula 5 o más reportes independientes en menos de 12 horas,
    // se activa automáticamente la bandera de "Revisión Obligatoria" y estado "EVALUACION".
    let autoSuspended = false;
    let incidentCount = 0;
    const reportTargetJobId = resolvedJobId || jobId;

    if (reportTargetJobId) {
      const twelveHoursAgo = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();

      const existingReportsResult = await docClient.send(
        new ScanCommand({
          TableName: tableName,
          FilterExpression:
            "SK = :sk AND begins_with(PK, :prefix) AND jobId = :jobId AND fechaCreacion >= :twelveHoursAgo AND (estatus = :stPendiente OR estatus = :stEvaluacion OR estatus = :stAuditoria)",
          ExpressionAttributeValues: {
            ":sk": "METADATA",
            ":prefix": `${Prefix.INCIDENT}#`,
            ":jobId": reportTargetJobId,
            ":twelveHoursAgo": twelveHoursAgo,
            ":stPendiente": "PENDIENTE",
            ":stEvaluacion": "EVALUACION",
            ":stAuditoria": "AUDITORIA",
          },
        }),
      );

      const reporterIds = new Set<string>();
      for (const item of (existingReportsResult.Items || []) as DynamoRecord[]) {
        const reporterId = str(item.reporterId);
        if (reporterId) reporterIds.add(reporterId);
      }
      if (auth.userId) reporterIds.add(auth.userId);
      incidentCount = reporterIds.size;

      if (incidentCount >= 5) {
        const targetVacancyRes = await docClient.send(
          new GetCommand({ TableName: tableName, Key: Keys.vacancy(reportTargetJobId) }),
        );
        const targetVacancy = optionalRecord(targetVacancyRes.Item);
        if (targetVacancy) {
          const alreadyUnderReview =
            targetVacancy.banderaRevisionObligatoria === true ||
            str(targetVacancy.estado).toUpperCase() === "EVALUACION";
          autoSuspended = true;
          if (!alreadyUnderReview) {
            const graceLimit = new Date();
            graceLimit.setDate(graceLimit.getDate() + 15);

            await docClient.send(
              new UpdateCommand({
                TableName: tableName,
                Key: Keys.vacancy(reportTargetJobId),
                UpdateExpression:
                  "SET estado = :evalState, banderaRevisionObligatoria = :flag, fechaLimiteApelacion = :grace, motivoSuspensionAutomatica = :reason",
                ExpressionAttributeValues: {
                  ":evalState": "EVALUACION",
                  ":flag": true,
                  ":grace": graceLimit.toISOString(),
                  ":reason":
                    "Suspensión automática por acumulación de 5 o más denuncias en menos de 12 horas (RF-72)",
                },
              }),
            );

            // RF-73: Registra auditoría automática
            await saveAuditLog({
              targetId: reportTargetJobId,
              targetType: "VACANTE",
              action: "SUSPENSION_AUTOMATICA_RF72",
              reason: "Acumulación de 5 o más denuncias en menos de 12 horas (RF-72)",
              executorId: "SISTEMA_AUTOGUARDIA",
            });
          }
        }
      }
    }

    // Disparar notificación a todos los moderadores sobre la nueva incidencia
    void notifyAllModerators({
      title: "Nueva Incidencia Reportada ⚠️",
      message: `${auth.email || "Usuario"} reportó una infracción de tipo ${infraccion || "controversia"}: "${reason.substring(0, 100)}".`,
      type: "NEW_INCIDENT_REPORT",
      url: "/mod/incidents",
      data: { incidentId: uuid, targetType, infraccion },
    }).catch((err: unknown) => {
      log.warn("Could not notify moderators of incident", { error: errorMessage(err) });
    });

    return respond(201, {
      success: true,
      id: uuid,
      autoSuspended,
      incidentCount,
      ...cleanItem,
    });
  } catch (error: unknown) {
    log.error("Unhandled incidents handler error", { error: errorMessage(error) });
    return respond(500, { error: "Error interno del servidor" });
  }
};

export const resolveIncident: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    const legacyTestBypass = isLegacyHeaderlessTestEvent(event);

    if (!isPrivilegedAuth(auth) && !legacyTestBypass) {
      return respond(auth.isAuthenticated ? 403 : 401, {
        error:
          "Acceso denegado: Resolución de incidencias exclusiva para Administradores y Moderadores.",
      });
    }

    const operatorRole = auth.isAdmin ? "ADMIN" : "MODERATOR";
    const operatorId = auth.userId || operatorRole;

    const incidentId = event.pathParameters?.incidentId;
    if (!incidentId) {
      return respond(400, { error: "Missing path parameter 'incidentId'" });
    }

    const parseBody = parseJsonBody<DynamoRecord>(event.body, headers);
    if (!parseBody.success) {
      return parseBody.response;
    }
    const body = parseBody.data;
    const action = str(body.action);

    if (!isResolveAction(action)) {
      return respond(400, {
        error:
          "Invalid or missing body parameter 'action'. Must be 'approve', 'block' or 'evaluate'",
      });
    }

    // Fetch existing incident
    const existing = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: Keys.incident(incidentId),
      }),
    );

    let incident = optionalRecord(existing.Item);
    if (!incident) {
      // Fallback: Si no existe la incidencia, puede que se haya llamado desde la pantalla de Apelaciones
      // pasando directamente el ID de la vacante. Verificamos si existe la vacante.
      const vacancyRes = await docClient.send(
        new GetCommand({
          TableName: tableName,
          Key: Keys.vacancy(incidentId),
        }),
      );
      const vacancy = optionalRecord(vacancyRes.Item);

      if (vacancy) {
        // Creamos una incidencia "ficticia" o de sistema vinculada a esta vacante para que el flujo pueda continuar
        incident = {
          PK: Keys.incident(incidentId).PK,
          SK: "METADATA",
          jobId: incidentId,
          jobTitle: str(vacancy.titulo) || "Vacante Sancionada",
          estatus: "EVALUACION",
          companyId: str(vacancy.empresaUuid) || str(vacancy.companyId),
          targetType: "VACANTE",
          targetId: incidentId,
          reason: "Resolución/Apelación directa iniciada por moderador",
          fechaCreacion: new Date().toISOString(),
        };

        // Guardamos esta incidencia para que el UpdateCommand posterior no deje un registro huérfano y malformado
        await docClient.send(
          new PutCommand({
            TableName: tableName,
            Item: incident,
          }),
        );
      } else {
        return respond(404, { error: "Incident not found" });
      }
    }

    const currentStatus = str(incident.estatus).toUpperCase();
    if (["RESUELTO", "BLOQUEADO", "APROBADO", "RECHAZADO", "CERRADO"].includes(currentStatus)) {
      return respond(409, { error: "La incidencia ya fue resuelta." });
    }

    const jobId = str(incident.jobId);
    const postId = str(incident.postId);
    const incidentTargetType = str(incident.targetType);
    const incidentReason = str(incident.reason);
    const incidentJobTitle = str(incident.jobTitle);

    // Concurrency lock: If incident is already assigned to a different moderator
    if (
      str(incident.assignedModeratorId) &&
      str(incident.assignedModeratorId) !== operatorId &&
      operatorRole !== "ADMIN"
    ) {
      return respond(403, {
        error: `Esta incidencia ya está siendo atendida por el moderador ${
          str(incident.assignedModeratorName) || "asignado"
        }.`,
        assignedModeratorId: incident.assignedModeratorId,
        assignedModeratorName: incident.assignedModeratorName,
      });
    }

    // Retrieve target company ID
    let targetCompanyId = str(incident.companyId);
    if (!targetCompanyId && jobId) {
      const vacancyRes = await docClient.send(
        new GetCommand({
          TableName: tableName,
          Key: Keys.vacancy(jobId),
        }),
      );
      const vacancy = optionalRecord(vacancyRes.Item);
      if (vacancy) {
        targetCompanyId = str(vacancy.empresaUuid) || str(vacancy.companyId);
      }
    }

    // Require at least 3 messages from the organization if resolving an evaluated incident/appeal
    if (
      (str(incident.estatus) === "EVALUACION" || action === "approve" || action === "block") &&
      jobId &&
      incidentTargetType !== "CHAT"
    ) {
      if (targetCompanyId) {
        const orgMsgCount = await getOrgAppealMessageCount(targetCompanyId);
        if (orgMsgCount < 3) {
          return respond(400, {
            error: `Se requieren al menos 3 mensajes de evidencia o justificación por parte de la organización en el chat de apelación para emitir dictamen final. (Mensajes actuales de la empresa: ${orgMsgCount}/3)`,
          });
        }
      }
    }

    // Update incident status
    const newStatus =
      action === "block" ? "BLOQUEADO" : action === "evaluate" ? "EVALUACION" : "RESUELTO";
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.incident(incidentId),
        UpdateExpression:
          "SET estatus = :status, resolvedByRole = :oprRole, resolvedByUserId = :oprId, fechaActualizacion = :updated",
        ExpressionAttributeValues: {
          ":status": newStatus,
          ":oprRole": operatorRole,
          ":oprId": operatorId,
          ":updated": new Date().toISOString(),
        },
      }),
    );

    if (incidentTargetType === "CHAT") {
      let parties;
      try {
        parties = await resolveChatIncidentParties(incident);
      } catch (err: unknown) {
        return respond(400, { error: errorMessage(err) });
      }
      const timestamp = new Date().toISOString();
      const chatCompanyId = parties.companyId;
      const targetCandidateId = parties.candidateId;
      const jobTitle = parties.jobTitle;
      const auditChatUrl =
        parties.jobId && targetCandidateId
          ? `/messages?jobId=${parties.jobId}&candidateId=${targetCandidateId}`
          : "/messages";

      if (action === "evaluate") {
        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: Keys.incident(incidentId),
            UpdateExpression: "SET auditState = :as, supervisionStatus = :ss",
            ExpressionAttributeValues: { ":as": "AUDIT_ACTIVE", ":ss": "UNDER_AUDIT" },
          }),
        );

        // Notificación formal al Candidato (In-app + Push)
        const notifCandId = newId();
        await docClient.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...Keys.notification(targetCandidateId, timestamp, notifCandId),
              id: notifCandId,
              type: "AUDIT_CHANNEL_SUPERVISED",
              title: "Aviso de Auditoría de Mensajería: Canal Supervisado 🛡️",
              message: `La conversación asociada a la vacante "${jobTitle}" será revisada por el equipo de moderación tras admitirse la incidencia.`,
              incidentId,
              jobId: parties.jobId,
              url: auditChatUrl,
              createdAt: timestamp,
              read: false,
              actionType: "AUDIT_OPENED",
            },
          }),
        );

        // Notificación formal a la Empresa (In-app + Push)
        const notifOrgId = newId();
        await docClient.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...Keys.notification(chatCompanyId, timestamp, notifOrgId),
              id: notifOrgId,
              type: "AUDIT_CHANNEL_SUPERVISED",
              title: "Notificación Oficial: Conversación en Revisión ⚠️",
              message: `El canal de mensajería asociado a la vacante "${jobTitle}" será revisado por el equipo de moderación debido a un reporte de presunta infracción.`,
              incidentId,
              jobId: parties.jobId,
              url: auditChatUrl,
              createdAt: timestamp,
              read: false,
              actionType: "AUDIT_OPENED",
            },
          }),
        );

        void sendPushToUser(targetCandidateId, {
          title: "Auditoría de Mensajería: Canal Supervisado 🛡️",
          body: `El canal de mensajería para la vacante "${jobTitle}" entra en revisión supervisada por Moderación.`,
          url: auditChatUrl,
          data: { type: "AUDIT_CHANNEL_SUPERVISED", incidentId },
        }).catch(() => {});

        void sendPushToUser(chatCompanyId, {
          title: "Apertura de Auditoría de Mensajería Directa ⚠️",
          body: `Su canal de mensajería para "${jobTitle}" entra en revisión supervisada.`,
          url: auditChatUrl,
          data: { type: "AUDIT_CHANNEL_SUPERVISED", incidentId },
        }).catch(() => {});
      } else if (action === "approve") {
        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: Keys.incident(incidentId),
            UpdateExpression: "SET auditState = :as, auditDictum = :ad, supervisionStatus = :ss",
            ExpressionAttributeValues: {
              ":as": "AUDIT_CONCLUDED",
              ":ad": "DESESTIMADA",
              ":ss": "CONCLUDED",
            },
          }),
        );

        const notifCandId = newId();
        await docClient.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...Keys.notification(targetCandidateId, timestamp, notifCandId),
              id: notifCandId,
              type: "AUDIT_RESOLVED",
              title: "Resolución de Incidencia: Caso Concluido ⚖️",
              message: `La evaluación de la conversación asociada a la vacante "${jobTitle}" ha concluido. La incidencia ha sido desestimada sin sanción.`,
              incidentId,
              dictum: "DESESTIMADA",
              jobId: parties.jobId,
              url: auditChatUrl,
              createdAt: timestamp,
              read: false,
            },
          }),
        );

        const notifOrgId = newId();
        await docClient.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...Keys.notification(chatCompanyId, timestamp, notifOrgId),
              id: notifOrgId,
              type: "AUDIT_RESOLVED",
              title: "Resolución Favorable: Incidencia Desestimada ✅",
              message: `La evaluación de la conversación asociada a la vacante "${jobTitle}" ha concluido favorablemente sin sanción.`,
              incidentId,
              dictum: "DESESTIMADA",
              jobId: parties.jobId,
              url: auditChatUrl,
              createdAt: timestamp,
              read: false,
            },
          }),
        );

        void sendPushToUser(targetCandidateId, {
          title: "Resolución de Incidencia: Caso Concluido ⚖️",
          body: `La incidencia de chat para "${jobTitle}" ha sido desestimada sin sanción.`,
          url: auditChatUrl,
          data: { type: "AUDIT_RESOLVED", incidentId },
        }).catch(() => {});

        void sendPushToUser(chatCompanyId, {
          title: "Resolución Favorable: Incidencia Desestimada ✅",
          body: `La incidencia de chat para "${jobTitle}" fue desestimada favorablemente.`,
          url: auditChatUrl,
          data: { type: "AUDIT_RESOLVED", incidentId },
        }).catch(() => {});
      } else if (action === "block") {
        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: Keys.incident(incidentId),
            UpdateExpression: "SET auditState = :as, auditDictum = :ad, supervisionStatus = :ss",
            ExpressionAttributeValues: {
              ":as": "AUDIT_CONCLUDED",
              ":ad": "SANCION_EMPRESA",
              ":ss": "CONCLUDED",
            },
          }),
        );

        await executeOrgSuspensionInitiation(
          chatCompanyId,
          `Dictamen de Incidencia de Chat: Infracción confirmada en mensajería de vacante "${jobTitle}".`,
          4,
          operatorRole,
          operatorId,
        );

        const notifCandId = newId();
        await docClient.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...Keys.notification(targetCandidateId, timestamp, notifCandId),
              id: notifCandId,
              type: "AUDIT_RESOLVED",
              title: "Resolución de Incidencia: Sanción Aplicada ⚖️",
              message: `La evaluación de la conversación asociada a la vacante "${jobTitle}" ha concluido. Se ha sancionado a la organización infractora.`,
              incidentId,
              dictum: "SANCION_EMPRESA",
              jobId: parties.jobId,
              url: auditChatUrl,
              createdAt: timestamp,
              read: false,
            },
          }),
        );

        void sendPushToUser(targetCandidateId, {
          title: "Resolución de Incidencia: Sanción Aplicada ⚖️",
          body: `La incidencia de chat para "${jobTitle}" concluyó con sanción aplicada a la empresa.`,
          url: auditChatUrl,
          data: { type: "AUDIT_RESOLVED", incidentId },
        }).catch(() => {});
      }

      await saveAuditLog({
        targetId: incidentId,
        targetType: "INCIDENTE",
        action: `RESOLUCION_CHAT_${action.toUpperCase()}`,
        reason: `Resolución de incidencia de chat (${action}) ejecutada por ${operatorRole}. Ambas partes notificadas.`,
        executorId: operatorId,
      });
    } else if (jobId) {
      if (action === "block") {
        // Borrado Lógico de la vacante fraudulenta
        const timestamp = new Date().toISOString();

        await docClient.send(
          new DeleteCommand({
            TableName: tableName,
            Key: Keys.vacancySuspension(jobId),
          }),
        );

        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: Keys.vacancy(jobId),
            UpdateExpression:
              "SET estado = :deletedState, suspendida = :s, isDeleted = :del, oculta = :o, deletedByRole = :delRole, deletedByUserId = :delId, deletedAt = :deleted",
            ExpressionAttributeValues: {
              ":deletedState": "Eliminada",
              ":s": true,
              ":del": true,
              ":o": true,
              ":delRole": operatorRole,
              ":delId": operatorId,
              ":deleted": timestamp,
            },
          }),
        );

        await saveAuditLog({
          targetId: jobId,
          targetType: "VACANTE",
          action: "ELIMINACION_FRAUDE_INCIDENTE",
          reason: `Borrado lógico de vacante fraudulenta ejecutado por ${operatorRole}: ${incidentReason || "Infracción confirmada"}`,
          executorId: operatorId,
        });

        // RF-24 Fase 1 — Notificación de Resolución Desfavorable
        if (targetCompanyId) {
          const notifId = newId();
          await docClient.send(
            new PutCommand({
              TableName: tableName,
              Item: {
                ...Keys.notification(targetCompanyId, timestamp, notifId),
                id: notifId,
                type: "SUSPENSION_CONFIRMED",
                title: "Resolución Desfavorable: Vacante Eliminada",
                message: `Tras la evaluación de la apelación, la resolución ha sido en su contra y la vacante ha sido eliminada definitivamente del Job Board por infracción de normas.`,
                url: "/notifications",
                createdAt: timestamp,
                read: false,
              },
            }),
          );

          void sendPushToUser(targetCompanyId, {
            title: "Resolución Desfavorable: Vacante Eliminada 🚫",
            body: "Tras la evaluación de la apelación, la vacante ha sido eliminada definitivamente por infracción de normas.",
            url: "/notifications",
            data: { type: "SUSPENSION_CONFIRMED" },
          }).catch((err: unknown) => {
            log.error("Error sending push for incident unfavorable resolution", {
              error: errorMessage(err),
            });
          });
        }

        // RF-74: Extraer correo de la empresa y bloquear dominio corporativo si aplica
        try {
          const vacancyRes = await docClient.send(
            new GetCommand({
              TableName: tableName,
              Key: Keys.vacancy(jobId),
            }),
          );
          const vacancy = optionalRecord(vacancyRes.Item);

          if (vacancy && str(vacancy.empresaUuid)) {
            const companyIdForDomain = str(vacancy.empresaUuid);
            const compProfileRes = await docClient.send(
              new GetCommand({
                TableName: tableName,
                Key: Keys.profile(companyIdForDomain),
              }),
            );
            const companyProfile = optionalRecord(compProfileRes.Item);

            if (
              companyProfile &&
              str(companyProfile.email) &&
              str(companyProfile.email).includes("@")
            ) {
              const companyEmail = str(companyProfile.email);

              // Send SES Email for Blocked Vacancy
              await sendStyledJobNetEmail({
                to: companyEmail,
                subject: "Resolución Desfavorable: Vacante Eliminada",
                client: sesClient,
                templateOptions: {
                  title: "Resolución de Apelación: Sanción Ratificada",
                  badgeText: "Vacante Eliminada",
                  badgeType: "danger",
                  recipientName: str(companyProfile.nombreComercial) || "Reclutador",
                  paragraphs: [
                    `Te informamos que tras una exhaustiva auditoría del equipo de moderación sobre la apelación presentada para la vacante <strong>"${incidentJobTitle || "Sancionada"}"</strong>, la resolución final ha determinado ratificar la sanción.`,
                    `Por infringir las políticas de publicación y seguridad de JobNet, la vacante ha sido eliminada de manera definitiva del Job Board.`,
                  ],
                  highlightBox: {
                    title: "Dictamen de Moderación",
                    text: "La vacante no cumple con los estándares comunitarios y de veracidad requeridos.",
                    type: "danger",
                  },
                  details: [
                    { label: "Vacante", value: incidentJobTitle || "Sancionada" },
                    { label: "Resolución", value: "Apelación Desestimada / Vacante Eliminada" },
                  ],
                  cta: {
                    text: "Revisar Términos y Condiciones",
                    url: "https://dsty3j5u0b31g.cloudfront.net/terms",
                  },
                  secondaryNotice:
                    "Publicaciones sucesivas que violen las normas pueden derivar en la suspensión definitiva del perfil corporativo.",
                },
              }).catch((err: unknown) => {
                log.error("Error sending SES block email", { error: errorMessage(err) });
              });

              const compDomain = companyEmail.split("@")[1] || "";
              await blockCorporateDomain(
                compDomain,
                incidentReason || "Suspensión por vacante fraudulenta",
                companyIdForDomain,
              );
            }
          }
        } catch (e) {
          log.error("Error auto-blocking corporate domain on incident resolve", {
            error: errorMessage(e),
          });
        }

        // Close the appeal chat for the organization
        if (targetCompanyId) {
          await docClient.send(
            new UpdateCommand({
              TableName: tableName,
              Key: Keys.profile(targetCompanyId),
              UpdateExpression: "SET apelacionIniciada = :ai",
              ExpressionAttributeValues: { ":ai": false },
            }),
          );
        }
      } else if (action === "evaluate") {
        // RF-23 Fase 1 — Pausar vacante para evaluación y notificar oficialmente
        const graceLimit = new Date();
        graceLimit.setDate(graceLimit.getDate() + 15);
        const timestamp = new Date().toISOString();
        const ttlSeconds = Math.floor(graceLimit.getTime() / 1000);

        await docClient.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...Keys.vacancySuspension(jobId),
              jobId,
              status: "EVALUACION",
              ttl: ttlSeconds,
            },
          }),
        );

        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: Keys.vacancy(jobId),
            UpdateExpression:
              "SET estado = :evaluation, evaluatedByRole = :oprRole, evaluatedByUserId = :oprId, fechaLimiteApelacion = :grace",
            ExpressionAttributeValues: {
              ":evaluation": "EVALUACION",
              ":oprRole": operatorRole,
              ":oprId": operatorId,
              ":grace": graceLimit.toISOString(),
            },
          }),
        );

        await saveAuditLog({
          targetId: jobId,
          targetType: "VACANTE",
          action: "PAUSA_PREVENTIVA_INCIDENTE",
          reason: `Pausa preventiva de vacante para evaluación ejecutada por ${operatorRole}`,
          executorId: operatorId,
        });

        // Fetch company profile to retrieve email and push in-app notification
        const vacancy = await docClient.send(
          new GetCommand({
            TableName: tableName,
            Key: Keys.vacancy(jobId),
          }),
        );
        const vacancyItem = optionalRecord(vacancy.Item);

        if (vacancyItem && str(vacancyItem.empresaUuid)) {
          const empresaUuid = str(vacancyItem.empresaUuid);
          const companyProfile = await docClient.send(
            new GetCommand({
              TableName: tableName,
              Key: Keys.profile(empresaUuid),
            }),
          );
          const companyProfileItem = optionalRecord(companyProfile.Item);

          const companyEmail = str(companyProfileItem?.email) || "empresa@jobnet.com";
          const jobTitle = str(vacancyItem.titulo) || "Vacante";

          // RF-23 Fase 1: Notificación in-app persistente
          const notifId = newId();
          await docClient.send(
            new PutCommand({
              TableName: tableName,
              Item: {
                ...Keys.notification(empresaUuid, timestamp, notifId),
                id: notifId,
                type: "SUSPENSION_NOTICE",
                title: "Notificación Oficial: Vacante Pausada para Evaluación",
                message: `Su publicación de empleo "${jobTitle}" ha sido pausada preventivamente por denuncias de infracción. Dispone de un periodo de gracia hasta el ${graceLimit.toLocaleDateString()} para presentar su apelación a través del soporte.`,
                reason: incidentReason || "Evaluación preventiva por reportes acumulados",
                gracePeriodEnd: graceLimit.toISOString(),
                createdAt: timestamp,
                read: false,
                actionRequired: true,
                actionType: "APPEAL_SUSPENSION",
                companyId: empresaUuid,
                url: "/notifications",
              },
            }),
          );

          void sendPushToUser(empresaUuid, {
            title: "Aviso Oficial: Vacante Pausada ⚠️",
            body: `Su vacante "${jobTitle}" ha sido pausada preventivamente por reportes. Ingrese a apelar.`,
            url: "/notifications",
            data: {
              type: "SUSPENSION_NOTICE",
              companyId: empresaUuid,
            },
          }).catch((err: unknown) => {
            log.error("Error sending push for paused vacancy", { error: errorMessage(err) });
          });

          // Send warning email via SES
          await sendStyledJobNetEmail({
            to: companyEmail,
            subject: `ALERTA: Vacante "${jobTitle}" Pausada para Evaluación`,
            client: sesClient,
            templateOptions: {
              title: "Vacante Pausada Preventivamente",
              badgeText: "Revisión Requerida ⚠️",
              badgeType: "warning",
              recipientName: str(vacancyItem.company) || "Reclutador",
              paragraphs: [
                `Te notificamos que la publicación de empleo <strong>"${jobTitle}"</strong> ha sido pausada de manera preventiva por el equipo de moderación tras recibir reportes de presunta infracción.`,
                `La vacante permanecerá oculta en el Job Board mientras se resuelve el proceso de evaluación.`,
              ],
              highlightBox: {
                title: "Motivo del reporte / sanción",
                text: incidentReason || "Reporte de posible infracción a políticas comunitarias",
                type: "warning",
              },
              details: [
                { label: "Vacante", value: jobTitle },
                { label: "Límite para Apelar", value: graceLimit.toLocaleDateString() },
                { label: "Periodo de Gracia", value: "15 días naturales" },
              ],
              cta: {
                text: "Ir a Mis Vacantes y Apelar",
                url: "https://dsty3j5u0b31g.cloudfront.net/my-vacancies",
              },
              secondaryNotice: `Dispones hasta el ${graceLimit.toLocaleDateString()} para presentar aclaraciones en la sección "Mis Vacantes" seleccionando "Apelar".`,
            },
          }).catch((err: unknown) => {
            log.error("Error sending SES email for vacancy evaluation", {
              error: errorMessage(err),
            });
          });
        }
      } else if (action === "approve") {
        // Fase 3 — Reactivar vacante (apelación favorable)
        await docClient.send(
          new DeleteCommand({
            TableName: tableName,
            Key: Keys.vacancySuspension(jobId),
          }),
        );

        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: Keys.vacancy(jobId),
            UpdateExpression:
              "SET estado = :active, suspendida = :notSuspended, oculta = :notHidden, isDeleted = :notDeleted, banderaRevisionObligatoria = :noFlag, motivoSuspensionAutomatica = :nullVal, fechaLimiteApelacion = :nullVal",
            ExpressionAttributeValues: {
              ":active": "Activa",
              ":notSuspended": false,
              ":notHidden": false,
              ":notDeleted": false,
              ":noFlag": false,
              ":nullVal": null,
            },
          }),
        );

        // RF-24 Fase 1 — Notificación de Resolución Favorable (Approve)
        if (targetCompanyId) {
          const timestamp = new Date().toISOString();
          const notifId = newId();
          await docClient.send(
            new PutCommand({
              TableName: tableName,
              Item: {
                ...Keys.notification(targetCompanyId, timestamp, notifId),
                id: notifId,
                type: "SUSPENSION_CANCELED",
                title: "Resolución Favorable: Vacante Reactivada",
                message: `La evaluación de su apelación ha concluido de manera favorable. Su vacante ha sido reactivada y ya se encuentra visible nuevamente en el Job Board.`,
                url: "/notifications",
                createdAt: timestamp,
                read: false,
              },
            }),
          );

          void sendPushToUser(targetCompanyId, {
            title: "Resolución Favorable: Vacante Reactivada ✅",
            body: "La evaluación de su apelación ha concluido favorablemente. Su vacante ha sido reactivada.",
            url: "/notifications",
            data: { type: "SUSPENSION_CANCELED" },
          }).catch((err: unknown) => {
            log.error("Error sending push for incident favorable resolution", {
              error: errorMessage(err),
            });
          });

          try {
            const compProfileRes = await docClient.send(
              new GetCommand({
                TableName: tableName,
                Key: Keys.profile(targetCompanyId),
              }),
            );
            const companyProfile = optionalRecord(compProfileRes.Item);

            if (
              companyProfile &&
              str(companyProfile.email) &&
              str(companyProfile.email).includes("@")
            ) {
              const companyEmail = str(companyProfile.email);

              // Send SES Email for Approved Vacancy
              await sendStyledJobNetEmail({
                to: companyEmail,
                subject: "Resolución Favorable: Vacante Reactivada",
                client: sesClient,
                templateOptions: {
                  title: "¡Apelación Favorable! Tu vacante ha sido reactivada",
                  badgeText: "Vacante Reactivada 🎉",
                  badgeType: "success",
                  recipientName: str(companyProfile.nombreComercial) || "Reclutador",
                  paragraphs: [
                    `Nos complace informarte que la evaluación de la apelación referente a la vacante <strong>"${incidentJobTitle || "Pausada"}"</strong> ha concluido de manera satisfactoria y favorable.`,
                    `Las aclaraciones presentadas han sido validadas por el equipo de moderación y tu publicación se encuentra nuevamente visible y activa en el Job Board.`,
                  ],
                  details: [
                    { label: "Vacante", value: incidentJobTitle || "Reactivada" },
                    { label: "Estado", value: "Pública y Recibiendo Candidaturas" },
                  ],
                  cta: {
                    text: "Ver Vacante en JobNet",
                    url: "https://dsty3j5u0b31g.cloudfront.net/vacancies",
                  },
                  secondaryNotice:
                    "Gracias por colaborar con el equipo de moderación para asegurar la calidad y transparencia en nuestra plataforma.",
                },
              }).catch((err: unknown) => {
                log.error("Error sending SES approve email", { error: errorMessage(err) });
              });
            }
          } catch (e) {
            log.error("Error sending approve email", { error: errorMessage(e) });
          }
        }

        // Close the appeal chat for the organization
        if (targetCompanyId) {
          await docClient.send(
            new UpdateCommand({
              TableName: tableName,
              Key: Keys.profile(targetCompanyId),
              UpdateExpression: "SET apelacionIniciada = :ai",
              ExpressionAttributeValues: { ":ai": false },
            }),
          );
        }
      }
    } else if (targetCompanyId) {
      // Organization Incident Handling (RF-26)
      if (action === "evaluate") {
        await executeOrgSuspensionInitiation(
          targetCompanyId,
          incidentReason || "Revisión por reportes e incidencias de organización",
          4,
        );
      } else if (action === "block") {
        const targetProfileRes = await docClient.send(
          new GetCommand({ TableName: tableName, Key: Keys.profile(targetCompanyId) }),
        );
        const targetProfile = optionalRecord(targetProfileRes.Item);
        if (
          targetProfile &&
          operatorRole !== "ADMIN" &&
          (targetProfile.revokedByRole === "ADMIN" ||
            targetProfile.dictamenByRole === "ADMIN" ||
            targetProfile.suspendedByRole === "ADMIN")
        ) {
          return respond(403, {
            error:
              "Acceso denegado: la organización tiene una resolución de un Administrador Central.",
          });
        }
        const timestamp = new Date().toISOString();
        const suspendedIndex = Keys.profileRoleIndex("ORGANIZACION", "SUSPENDIDA");
        await docClient.send(
          new DeleteCommand({
            TableName: tableName,
            Key: Keys.suspension(targetCompanyId),
          }),
        );

        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: Keys.profile(targetCompanyId),
            UpdateExpression:
              "SET estatus = :st, estadoCuenta = :ec, bloqueada = :b, suspensionStatus = :ss, suspensionReason = :sr, suspendedByRole = :sbr, suspendedByUserId = :sbu, dictamenByRole = :dbr, dictamenByUserId = :dbu, updatedAt = :u, GSI1PK = :gsiPk, GSI1SK = :gsiSk",
            ExpressionAttributeValues: {
              ":st": "Suspendida",
              ":ec": "SUSPENDIDA",
              ":b": true,
              ":ss": "SUSPENDED",
              ":sr": incidentReason || "Dictamen desfavorable",
              ":sbr": operatorRole,
              ":sbu": operatorId,
              ":dbr": operatorRole,
              ":dbu": operatorId,
              ":u": timestamp,
              ":gsiPk": suspendedIndex.GSI1PK,
              ":gsiSk": suspendedIndex.GSI1SK,
            },
          }),
        );

        const notifId = newId();
        await docClient.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...Keys.notification(targetCompanyId, timestamp, notifId),
              id: notifId,
              type: "SUSPENSION_CONFIRMED",
              title: "Resolución Final: Cuenta Suspendida",
              message: `Su cuenta de organización ha sido suspendida definitivamente debido a infracciones.`,
              url: "/notifications",
              createdAt: timestamp,
              read: false,
            },
          }),
        );

        await syncCompanyIncidents(
          targetCompanyId,
          "BLOQUEADO",
          incidentReason || "Dictamen desfavorable",
          operatorRole,
          operatorId,
        );
      } else if (action === "approve") {
        const targetProfileRes = await docClient.send(
          new GetCommand({ TableName: tableName, Key: Keys.profile(targetCompanyId) }),
        );
        const targetProfile = optionalRecord(targetProfileRes.Item);
        if (
          targetProfile &&
          operatorRole !== "ADMIN" &&
          (targetProfile.dictamenByRole === "ADMIN" ||
            targetProfile.suspendedByRole === "ADMIN" ||
            targetProfile.revokedByRole === "ADMIN")
        ) {
          return respond(403, {
            error:
              "Acceso denegado: la organización tiene una resolución de un Administrador Central.",
          });
        }
        const timestamp = new Date().toISOString();
        const activeIndex = Keys.profileRoleIndex("ORGANIZACION", "ACTIVO");
        await docClient.send(
          new DeleteCommand({
            TableName: tableName,
            Key: Keys.suspension(targetCompanyId),
          }),
        );

        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: Keys.profile(targetCompanyId),
            UpdateExpression:
              "SET estatus = :st, estadoCuenta = :ec, bloqueada = :b, suspensionStatus = :ss, apelacionIniciada = :ai, revokedByRole = :rbr, revokedByUserId = :rbu, updatedAt = :u, GSI1PK = :gsiPk, GSI1SK = :gsiSk REMOVE suspensionReason, suspensionGracePeriodEnd",
            ExpressionAttributeValues: {
              ":st": "Activa",
              ":ec": "ACTIVO",
              ":b": false,
              ":ss": "CANCELLED",
              ":ai": false,
              ":rbr": operatorRole,
              ":rbu": operatorId,
              ":u": timestamp,
              ":gsiPk": activeIndex.GSI1PK,
              ":gsiSk": activeIndex.GSI1SK,
            },
          }),
        );

        const notifId = newId();
        await docClient.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...Keys.notification(targetCompanyId, timestamp, notifId),
              id: notifId,
              type: "SUSPENSION_CANCELLED",
              title: "Apelación Favorable: Suspensión Revocada",
              message: `El reporte en contra de su organización ha sido desestimado y su cuenta se encuentra activa.`,
              url: "/notifications",
              createdAt: timestamp,
              read: false,
            },
          }),
        );

        await syncCompanyIncidents(
          targetCompanyId,
          "RESUELTO",
          "Apelación aprobada / reporte desestimado",
          operatorRole,
          operatorId,
        );
      }
    } else if (postId) {
      if (action === "block") {
        const postItemsResult = await docClient.send(
          new QueryCommand({
            TableName: tableName,
            KeyConditionExpression: "PK = :pk",
            ExpressionAttributeValues: {
              ":pk": Keys.post(postId).PK,
            },
          }),
        );

        const items = (postItemsResult.Items || []) as DynamoRecord[];

        for (const item of items) {
          await docClient.send(
            new DeleteCommand({
              TableName: tableName,
              Key: {
                PK: str(item.PK),
                SK: str(item.SK),
              },
            }),
          );
        }
      }
    } else if (str(incident.candidateId) || str(incident.targetCandidateId)) {
      const targetCandidateId = str(incident.candidateId) || str(incident.targetCandidateId);
      if (action === "block") {
        const timestamp = new Date().toISOString();
        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: Keys.profile(targetCandidateId),
            UpdateExpression:
              "SET estatus = :st, estadoCuenta = :ec, bloqueada = :b, suspensionReason = :sr, updatedAt = :u, GSI1PK = :gsiPk, GSI1SK = :gsiSk",
            ExpressionAttributeValues: {
              ":st": "Suspendida",
              ":ec": "SUSPENDIDA",
              ":b": true,
              ":sr": incidentReason || "Infracción de términos",
              ":u": timestamp,
              ":gsiPk": Prefix.PROFILE_INDEX,
              ":gsiSk": "ROLE#CANDIDATO#STATUS#SUSPENDIDA",
            },
          }),
        );

        const notifId = newId();
        await docClient.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...Keys.notification(targetCandidateId, timestamp, notifId),
              id: notifId,
              type: "SUSPENSION_CONFIRMED",
              title: "Cuenta Suspendida",
              message: `Tu cuenta de candidato ha sido suspendida debido a infracciones.`,
              url: "/notifications",
              createdAt: timestamp,
              read: false,
            },
          }),
        );
      }
    }

    return respond(200, {
      success: true,
      incidentId,
      estatus: newStatus,
      action,
    });
  } catch (error: unknown) {
    log.error("Unhandled incidents handler error", { error: errorMessage(error) });
    return respond(500, { error: "Error interno del servidor" });
  }
};
