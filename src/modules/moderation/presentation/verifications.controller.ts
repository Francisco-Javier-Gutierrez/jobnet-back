import type { APIGatewayProxyHandler } from "aws-lambda";
import { GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { nowIso } from "../../../shared/time";
import { safeIdSchema } from "../../../shared/validation";
import {
  extractAuthContext,
  isLegacyHeaderlessTestEvent,
  isPrivilegedAuth,
} from "../../../utils/authHelper";
import { notificationService } from "../../notifications/application/notification.service";
import { saveAuditLog } from "../../../handlers/moderator/common";

type DynamoRecord = Record<string, unknown>;

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const authorizeModerator = async (
  event: Parameters<APIGatewayProxyHandler>[0],
  deniedMessage: string,
): Promise<
  | { ok: false; response: ReturnType<typeof jsonResponse> }
  | { ok: true; callerId: string }
> => {
  const auth = await extractAuthContext(event);
  const legacy = isLegacyHeaderlessTestEvent(event);
  if (!auth.isAuthenticated && !legacy) {
    return { ok: false, response: jsonResponse(401, { error: "No autorizado" }) };
  }
  if (!isPrivilegedAuth(auth) && !legacy) {
    return { ok: false, response: jsonResponse(403, { error: deniedMessage }) };
  }
  return { ok: true, callerId: auth.userId || (auth.isAdmin ? "ADMIN" : "MODERATOR") };
};

export const getVerificationRequests: APIGatewayProxyHandler = async (event) => {
  try {
    const authorized = await authorizeModerator(
      event,
      "Acceso denegado: Solicitudes de verificación exclusivas para Moderadores y Administradores.",
    );
    if (!authorized.ok) return authorized.response;

    const result = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :gsiPk",
        FilterExpression: "estatusVerificacion = :status",
        ExpressionAttributeValues: {
          ":gsiPk": Prefix.PROFILE_INDEX,
          ":status": "En revisión",
        },
      }),
    );

    const requests = ((result.Items ?? []) as DynamoRecord[]).map((item) => ({
      companyId: str(item.PK).replace(/^USER#/, ""),
      companyName: str(item.nombre) || "Sin Nombre",
      taxId: str(item.taxId),
      email: str(item.email),
      docUrl: str(item.documentoVerificacion),
      estatusVerificacion: str(item.estatusVerificacion),
    }));

    return jsonResponse(200, requests);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const resolveVerification: APIGatewayProxyHandler = async (event) => {
  try {
    const companyId = event.pathParameters?.companyId;
    if (!companyId || companyId === "undefined" || !safeIdSchema.safeParse(companyId).success) {
      return jsonResponse(400, { error: "Missing or invalid path parameter 'companyId'" });
    }

    const authorized = await authorizeModerator(
      event,
      "Acceso denegado: Resolución de verificación exclusiva para Moderadores y Administradores.",
    );
    if (!authorized.ok) return authorized.response;

    const parseResult = parseJsonBody<{ approve?: unknown }>(event.body);
    if (!parseResult.success) return parseResult.response;
    const approve = parseResult.data.approve;
    if (approve === undefined || typeof approve !== "boolean") {
      return jsonResponse(400, { error: "Missing or invalid boolean parameter 'approve'" });
    }

    const existing = await docClient.send(
      new GetCommand({ TableName: tableName, Key: Keys.profile(companyId) }),
    );
    const existingItem = (existing.Item ?? null) as DynamoRecord | null;
    if (!existingItem) {
      return jsonResponse(404, { error: "Company profile not found" });
    }
    const targetRole = str(existingItem.tipoUsuario).toUpperCase();
    if (targetRole && targetRole !== "ORGANIZACION" && targetRole !== "EMPRESA") {
      return jsonResponse(400, { error: "El perfil objetivo no es una organización" });
    }

    if (
      approve &&
      existingItem.estadoCuenta &&
      existingItem.estadoCuenta !== "ACTIVO" &&
      existingItem.estadoCuenta !== "Activa"
    ) {
      return jsonResponse(400, {
        error: "Solo se puede verificar organizaciones con estatus Activa",
      });
    }

    const timestamp = nowIso();
    const estatusVerificacion = approve ? "Verificada" : "Rechazada";
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.profile(companyId),
        UpdateExpression:
          "SET organizacionVerificada = :v, estatusVerificacion = :s, fechaActualizacion = :u",
        ExpressionAttributeValues: {
          ":v": approve,
          ":s": estatusVerificacion,
          ":u": timestamp,
        },
      }),
    );

    await saveAuditLog({
      targetId: companyId,
      targetType: "ORGANIZACION",
      action: approve ? "VERIFICACION_APROBADA" : "VERIFICACION_RECHAZADA",
      reason: approve
        ? "Solicitud de verificación corporativa aprobada"
        : "Solicitud de verificación corporativa rechazada",
      executorId: authorized.callerId,
    });

    void notificationService.create({
      userId: companyId,
      title: approve ? "¡Empresa Verificada! 🛡️" : "Verificación no aprobada",
      message: approve
        ? "Tu organización ha sido verificada exitosamente en JobNet. Tu insignia de verificación ya está activa."
        : "Tu solicitud de verificación corporativa no fue aprobada. Por favor revisa los documentos fiscales en tu perfil.",
      type: "system",
      url: "/company/verification",
    });

    return jsonResponse(200, {
      success: true,
      companyId,
      organizacionVerificada: approve,
      estatusVerificacion,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
