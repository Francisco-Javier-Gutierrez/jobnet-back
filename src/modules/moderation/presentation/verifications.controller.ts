import type { APIGatewayProxyHandler } from "aws-lambda";
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { nowIso } from "../../../shared/time";
import { safeIdSchema } from "../../../shared/validation";
import { extractAuthContext, isLegacyHeaderlessTestEvent } from "../../../utils/authHelper";
import { notificationService } from "../../notifications/application/notification.service";

type DynamoRecord = Record<string, unknown>;

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isAuthorized = async (event: Parameters<APIGatewayProxyHandler>[0]): Promise<boolean> => {
  const auth = await extractAuthContext(event);
  return auth.isAdmin || auth.isModerator || isLegacyHeaderlessTestEvent(event);
};

export const getVerificationRequests: APIGatewayProxyHandler = async (event) => {
  try {
    if (!(await isAuthorized(event))) {
      return jsonResponse(403, {
        error:
          "Acceso denegado: Solicitudes de verificación exclusivas para Moderadores y Administradores.",
      });
    }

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

    if (!(await isAuthorized(event))) {
      return jsonResponse(403, {
        error:
          "Acceso denegado: Resolución de verificación exclusiva para Moderadores y Administradores.",
      });
    }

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

    const updatedItem: DynamoRecord = {
      ...existingItem,
      organizacionVerificada: approve,
      estatusVerificacion: approve ? "Verificada" : "Rechazada",
      fechaActualizacion: nowIso(),
    };

    await docClient.send(new PutCommand({ TableName: tableName, Item: updatedItem }));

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
      estatusVerificacion: updatedItem.estatusVerificacion,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
