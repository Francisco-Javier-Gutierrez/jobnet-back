import type { APIGatewayProxyHandler } from "aws-lambda";
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { jsonResponse, parseJsonBody, validateSchema } from "../../../shared/http";
import { nowIso } from "../../../shared/time";
import { safeIdSchema } from "../../../shared/validation";
import type { AuthContext } from "../../../utils/authHelper";
import { extractAuthContext } from "../../../utils/authHelper";
import { enrichProfileItem } from "../application/profile-presenter";
import { updateProfileSchema } from "../application/profile.schemas";
import { notifyAllModerators } from "../../../utils/moderatorNotifier";

type DynamoRecord = Record<string, unknown>;

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Internal Server Error";

export const isProfileOwner = (
  auth: AuthContext,
  targetId: string,
  profileItem?: DynamoRecord | null,
): boolean => {
  const callerId = auth.userId;
  if (!callerId) return false;

  const callerLower = callerId.toLowerCase();
  const targetLower = targetId.toLowerCase();
  const emailLower = auth.email?.toLowerCase();
  const usuarioUuid = str(profileItem?.usuarioUuid);
  const profileId = str(profileItem?.id);
  const linkedGoogleSub = str(profileItem?.linkedGoogleSub);
  const profileEmail = str(profileItem?.email);
  const profileCorreo = str(profileItem?.correo);

  return (
    callerLower === targetLower ||
    (Boolean(usuarioUuid) && callerLower === usuarioUuid.toLowerCase()) ||
    (Boolean(profileId) && callerLower === profileId.toLowerCase()) ||
    (Boolean(linkedGoogleSub) && callerLower === linkedGoogleSub.toLowerCase()) ||
    (Boolean(emailLower) && Boolean(profileEmail) && emailLower === profileEmail.toLowerCase()) ||
    (Boolean(emailLower) && Boolean(profileCorreo) && emailLower === profileCorreo.toLowerCase()) ||
    (Boolean(emailLower) && emailLower === targetLower)
  );
};

export const getProfile: APIGatewayProxyHandler = async (event) => {
  try {
    const id = event.pathParameters?.id;
    if (!id || !safeIdSchema.safeParse(id).success) {
      return jsonResponse(400, { error: "Missing or invalid path parameter 'id'" });
    }

    const result = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: Keys.profile(id),
      }),
    );

    if (!result.Item) {
      return jsonResponse(404, { error: "Profile not found" });
    }
    return jsonResponse(200, enrichProfileItem(result.Item));
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

const SYSTEM_PROFILE_FIELDS = [
  "PK",
  "SK",
  "GSI1PK",
  "GSI1SK",
  "id",
  "usuarioUuid",
  "userId",
] as const;

const NON_ADMIN_PROFILE_FIELDS = [
  ...SYSTEM_PROFILE_FIELDS,
  "tipoUsuario",
  "estadoCuenta",
  "organizacionVerificada",
  "bloqueada",
  "fechaFinSuspension",
  "suspensionStatus",
  "suspensionReason",
  "suspensionGracePeriodEnd",
  "apelacionIniciada",
  "linkedGoogleSub",
  "isFederated",
  "origenRegistro",
  "fechaVinculacion",
  "solicitudRol",
  "metodoVerificacion",
  "dominioCorporativo",
  "email",
  "correo",
] as const;

export const updateProfile: APIGatewayProxyHandler = async (event) => {
  try {
    const id = event.pathParameters?.id;
    if (!id || !safeIdSchema.safeParse(id).success) {
      return jsonResponse(400, { error: "Missing or invalid path parameter 'id'" });
    }

    const parseResult = parseJsonBody<DynamoRecord>(event.body);
    if (!parseResult.success) return parseResult.response;
    const validation = validateSchema(parseResult.data, updateProfileSchema);
    if (!validation.success) return validation.response;
    const body = { ...(validation.data as DynamoRecord) };

    const existing = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: Keys.profile(id),
      }),
    );
    const existingItem = (existing.Item ?? null) as DynamoRecord | null;
    const profileKey = Keys.profile(id);
    const baseItem: DynamoRecord = existingItem ?? {
      PK: profileKey.PK,
      SK: profileKey.SK,
      fechaCreacion: nowIso(),
      estadoCuenta: "ACTIVO",
    };

    const auth = await extractAuthContext(event);
    const isAdmin = auth.isAdmin;
    const isOwner = isProfileOwner(auth, id, existingItem);
    if (!isOwner && !isAdmin && !auth.isModerator) {
      return jsonResponse(403, { error: "Not authorized to update this profile" });
    }

    if (
      body.estatusVerificacion === "En revisión" &&
      baseItem.estatusVerificacion === "En revisión"
    ) {
      return jsonResponse(400, {
        error: "Ya existe una solicitud de verificación en curso.",
      });
    }

    const safeBody: DynamoRecord = { ...body };
    if (!isAdmin) {
      for (const field of NON_ADMIN_PROFILE_FIELDS) {
        delete safeBody[field];
      }
      // Owners may request verification, but can never self-verify or set the
      // resulting moderation status directly.
      if (safeBody.estatusVerificacion === "En revisión") {
        safeBody.estatusVerificacion = "En revisión";
      } else {
        delete safeBody.estatusVerificacion;
      }
      if (!existingItem) {
        safeBody.tipoUsuario = "CANDIDATO";
        safeBody.estadoCuenta = "ACTIVO";
        if (!str(baseItem.email) && auth.email) {
          safeBody.email = auth.email;
        }
      }
    }

    const updatedItem: DynamoRecord = {
      ...baseItem,
      ...safeBody,
      PK: profileKey.PK,
      SK: profileKey.SK,
      fechaActualizacion: nowIso(),
      GSI1PK: Prefix.PROFILE_INDEX,
      GSI1SK: `ROLE#${str(updatedItemField(safeBody, baseItem, "tipoUsuario")) || "UNKNOWN"}#STATUS#${
        str(updatedItemField(safeBody, baseItem, "estadoCuenta")) || "ACTIVO"
      }`,
    };

    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: updatedItem,
      }),
    );

    if (
      body.estatusVerificacion === "En revisión" &&
      baseItem.estatusVerificacion !== "En revisión"
    ) {
      const companyName =
        str(updatedItem.nombreComercial) || str(updatedItem.nombre) || "Una organización";
      void notifyAllModerators({
        title: "Nueva Solicitud de Verificación 🛡️",
        message: `${companyName} ha solicitado verificación corporativa.`,
        type: "NEW_VERIFICATION_REQUEST",
        url: "/mod/verifications",
        data: { companyId: id },
      }).catch(() => undefined);
    }

    return jsonResponse(200, updatedItem);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

function updatedItemField(safeBody: DynamoRecord, baseItem: DynamoRecord, field: string): unknown {
  return safeBody[field] !== undefined ? safeBody[field] : baseItem[field];
}

export const listProfiles: APIGatewayProxyHandler = async (event) => {
  try {
    const roleParam = event.queryStringParameters?.tipoUsuario || event.queryStringParameters?.role;
    const queryParam = event.queryStringParameters?.q || event.queryStringParameters?.query;

    let keyConditionExpression = "GSI1PK = :gsiPk";
    const expressionValues: Record<string, string> = {
      ":gsiPk": Prefix.PROFILE_INDEX,
    };

    if (roleParam) {
      keyConditionExpression += " AND begins_with(GSI1SK, :gsiSk)";
      expressionValues[":gsiSk"] = `ROLE#${roleParam.toUpperCase()}#`;
    }

    const result = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: "GSI1",
        KeyConditionExpression: keyConditionExpression,
        ExpressionAttributeValues: expressionValues,
      }),
    );

    const profiles: DynamoRecord[] = ((result.Items ?? []) as DynamoRecord[]).map((item) => {
      const enriched = enrichProfileItem(item) as DynamoRecord;
      return enriched;
    });

    let filteredProfiles = profiles;
    if (queryParam) {
      const q = queryParam.toLowerCase();
      filteredProfiles = profiles.filter((profile) => {
        const fields = [
          "nombre",
          "email",
          "titular",
          "tituloProfesional",
          "titularProfesional",
          "sector",
        ];
        return fields.some((field) => str(profile[field]).toLowerCase().includes(q));
      });
    }

    return jsonResponse(200, filteredProfiles);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
