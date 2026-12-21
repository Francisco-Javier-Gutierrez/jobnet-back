import type { APIGatewayProxyHandler } from "aws-lambda";
import { serverErrorResponse } from "../../../shared/http";
import { GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { extractIdFromPk, Keys, Prefix } from "../../../shared/db/keys";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import { safeIdSchema } from "../../../shared/validation";
import { detectAnomalousConcurrency } from "../../../utils/anomalyDetector";
import {
  extractAuthContext,
  isLegacyHeaderlessTestEvent,
  isPrivilegedAuth,
} from "../../../utils/authHelper";
import { saveAuditLog } from "../../../handlers/moderator/common";

type DynamoRecord = Record<string, unknown>;

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const log = logger.child({ module: "moderation.governance" });
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const guardModeration = async (
  event: Parameters<APIGatewayProxyHandler>[0],
  deniedMessage: string,
): Promise<ReturnType<typeof jsonResponse> | null> => {
  const auth = await extractAuthContext(event);
  if (!isPrivilegedAuth(auth) && !isLegacyHeaderlessTestEvent(event)) {
    return jsonResponse(auth.isAuthenticated ? 403 : 401, { error: deniedMessage });
  }
  return null;
};

export const getAuditLogs: APIGatewayProxyHandler = async (event) => {
  try {
    const denied = await guardModeration(
      event,
      "Acceso denegado: historial de auditoría exclusivo para moderación.",
    );
    if (denied) return denied;

    const items: DynamoRecord[] = [];
    let lastKey: Record<string, unknown> | undefined;
    let pages = 0;
    do {
      if (pages >= 10) break;
      pages += 1;
      const result = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :gsiPk",
          ExpressionAttributeValues: { ":gsiPk": Prefix.AUDIT_LOGS_INDEX },
          ...(lastKey ? { ExclusiveStartKey: lastKey } : {}),
        }),
      );
      if (result.Items?.length) items.push(...(result.Items as DynamoRecord[]));
      lastKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (lastKey);

    const logs = items
      .map((item) => ({
        id: str(item.auditId) || extractIdFromPk(str(item.PK), Prefix.AUDIT),
        targetId: str(item.targetId),
        targetType: str(item.targetType) || "VACANTE",
        action: str(item.action),
        reason: str(item.reason),
        executorId: str(item.executorId) || "SISTEMA",
        timestamp: str(item.timestamp),
        fecha: str(item.fecha),
        hora: str(item.hora),
      }))
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp));

    return jsonResponse(200, logs);
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const getBlockedDomains: APIGatewayProxyHandler = async (event) => {
  try {
    const denied = await guardModeration(
      event,
      "Acceso denegado: dominios bloqueados exclusivo para moderación.",
    );
    if (denied) return denied;

    const domainItems: DynamoRecord[] = [];
    let lastKey: Record<string, unknown> | undefined;
    let pages = 0;
    do {
      if (pages >= 10) break;
      pages += 1;
      const result = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :gsiPk",
          ExpressionAttributeValues: { ":gsiPk": Prefix.BLOCKED_DOMAINS_INDEX },
          ...(lastKey ? { ExclusiveStartKey: lastKey } : {}),
        }),
      );
      if (result.Items?.length) domainItems.push(...(result.Items as DynamoRecord[]));
      lastKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (lastKey);

    const domains = domainItems.map((item) => ({
      domain: str(item.domain) || extractIdFromPk(str(item.PK), Prefix.BLOCKED_DOMAIN),
      blockedAt: str(item.blockedAt),
      reason: str(item.reason),
      companyId: str(item.companyId),
    }));

    return jsonResponse(200, domains);
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const toggleUserBlock: APIGatewayProxyHandler = async (event) => {
  try {
    const userId = event.pathParameters?.id;
    if (!userId || !safeIdSchema.safeParse(userId).success) {
      return jsonResponse(400, { error: "Missing or invalid userId" });
    }
    const auth = await extractAuthContext(event);
    const legacyBypass = isLegacyHeaderlessTestEvent(event);
    if (!isPrivilegedAuth(auth) && !legacyBypass) {
      return jsonResponse(auth.isAuthenticated ? 403 : 401, {
        error: "Acceso denegado: Bloqueo de usuarios exclusivo para Moderadores y Administradores.",
      });
    }
    const callerIsAdmin = legacyBypass || auth.isAdmin;
    const callerRole = callerIsAdmin ? "ADMIN" : "MODERATOR";
    const callerId = auth.userId || callerRole;

    const parseResult = parseJsonBody<DynamoRecord>(event.body);
    if (!parseResult.success) return parseResult.response;
    const blocked = parseResult.data.blocked === true;
    const reason = str(parseResult.data.reason);
    const timestamp = nowIso();

    const existing = await docClient.send(
      new GetCommand({ TableName: tableName, Key: Keys.profile(userId) }),
    );
    const existingItem = (existing.Item ?? null) as DynamoRecord | null;
    if (!existingItem) {
      return jsonResponse(404, { error: "User not found" });
    }
    const tipoUsuario = str(existingItem.tipoUsuario) || "CANDIDATO";
    const normalizedTargetRole = tipoUsuario.toUpperCase();
    const isStaffTarget =
      normalizedTargetRole === "ADMIN" ||
      normalizedTargetRole === "MODERADOR" ||
      normalizedTargetRole === "MODERATOR";
    if (!callerIsAdmin && isStaffTarget) {
      return jsonResponse(403, {
        error: "Acceso denegado: un Moderador no puede bloquear o desbloquear cuentas de staff.",
      });
    }
    const adminProtected =
      existingItem.revokedByRole === "ADMIN" ||
      existingItem.suspendedByRole === "ADMIN" ||
      existingItem.dictamenByRole === "ADMIN";
    if (!callerIsAdmin && adminProtected) {
      return jsonResponse(403, {
        error:
          "Acceso denegado: esta cuenta tiene una resolución vigente de un Administrador Central.",
      });
    }
    const formalSuspension =
      Boolean(existingItem.dictamenByRole) ||
      existingItem.suspensionStatus === "IN_REVIEW" ||
      existingItem.suspensionStatus === "SUSPENDED_BY_TTL";
    if (!blocked && formalSuspension) {
      return jsonResponse(409, {
        error:
          "Esta cuenta está en un proceso formal de suspensión; usa el flujo de suspensión/apelación para restablecerla.",
      });
    }

    const updateExp = blocked
      ? "SET bloqueada = :b, estatus = :st, estadoCuenta = :ec, suspensionStatus = :ss, suspendedByRole = :sbr, suspendedByUserId = :sbu, suspensionReason = :sr, updatedAt = :u, GSI1PK = :gsiPk, GSI1SK = :gsiSk"
      : "SET bloqueada = :b, estatus = :st, estadoCuenta = :ec, suspensionStatus = :ss, updatedAt = :u, GSI1PK = :gsiPk, GSI1SK = :gsiSk REMOVE suspensionReason, suspendedByRole, suspendedByUserId, dictamenByRole, dictamenByUserId";

    const attrs: Record<string, unknown> = {
      ":b": blocked,
      ":st": blocked ? "Suspendida" : "Activa",
      ":ec": blocked ? "SUSPENDIDA" : "ACTIVO",
      ":ss": blocked ? "SUSPENDED" : "CANCELLED",
      ":u": timestamp,
      ":gsiPk": Prefix.PROFILE_INDEX,
      ":gsiSk": `ROLE#${tipoUsuario}#STATUS#${blocked ? "SUSPENDIDA" : "ACTIVO"}`,
    };
    if (blocked) {
      attrs[":sr"] = reason || "Bloqueo manual por moderador";
      attrs[":sbr"] = callerRole;
      attrs[":sbu"] = callerId;
    }

    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.profile(userId),
        UpdateExpression: updateExp,
        ExpressionAttributeValues: attrs,
      }),
    );

    const auditTargetType =
      tipoUsuario === "ORGANIZACION" || tipoUsuario === "EMPRESA"
        ? "ORGANIZACION"
        : tipoUsuario === "VACANTE"
          ? "VACANTE"
          : tipoUsuario === "INCIDENTE"
            ? "INCIDENTE"
            : tipoUsuario === "POST"
              ? "POST"
              : "CANDIDATO";
    await saveAuditLog({
      targetId: userId,
      targetType: auditTargetType,
      action: blocked ? "BLOQUEO_MANUAL" : "DESBLOQUEO_MANUAL",
      reason: reason || (blocked ? "Bloqueo por moderador" : "Desbloqueo por moderador"),
      executorId: callerId,
    });

    return jsonResponse(200, { success: true, userId, blocked });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const getModeratorConcurrencyAlerts: APIGatewayProxyHandler = async (event) => {
  try {
    const denied = await guardModeration(
      event,
      "Acceso denegado: Panel de alertas de concurrencia exclusivo para Moderadores de Comunidad.",
    );
    if (denied) return denied;

    let vacanciesItems: DynamoRecord[] = [];
    try {
      const vacRes = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :gsiPk",
          ExpressionAttributeValues: { ":gsiPk": Prefix.VACANCIES_INDEX },
        }),
      );
      vacanciesItems = (vacRes.Items ?? []) as DynamoRecord[];
    } catch (err: unknown) {
      log.warn("Could not query vacancies for concurrency alerts", {
        error: errorMessage(err),
      });
    }

    let incidentItems: DynamoRecord[] = [];
    try {
      const incRes = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :gsiPk",
          ExpressionAttributeValues: { ":gsiPk": Prefix.INCIDENTS_INDEX },
        }),
      );
      incidentItems = (incRes.Items ?? []) as DynamoRecord[];
    } catch (err: unknown) {
      log.warn("Could not query incidents for concurrency alerts", {
        error: errorMessage(err),
      });
    }

    const anomalies = detectAnomalousConcurrency(vacanciesItems, incidentItems);
    return jsonResponse(200, {
      success: true,
      timestamp: nowIso(),
      anomalies,
    });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};
