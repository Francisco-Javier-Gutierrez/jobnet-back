import type { APIGatewayProxyHandler } from "aws-lambda";
import { serverErrorResponse } from "../../../shared/http";
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { buildUpdateExpression } from "../../../shared/db/updates";
import { jsonResponse, parseJsonBody, validateSchema } from "../../../shared/http";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import { safeIdSchema } from "../../../shared/validation";
import type { AuthContext } from "../../../utils/authHelper";
import { extractAuthContext, isLegacyHeaderlessTestEvent } from "../../../utils/authHelper";
import { enrichProfileItem } from "../application/profile-presenter";
import { updateProfileSchema } from "../application/profile.schemas";
import { notifyAllModerators } from "../../../utils/moderatorNotifier";

type DynamoRecord = Record<string, unknown>;

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const log = logger.child({ module: "identity.profile" });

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
  const usuarioUuid = str(profileItem?.usuarioUuid);
  const profileId = str(profileItem?.id);
  const linkedGoogleSub = str(profileItem?.linkedGoogleSub);

  // Authorization is based strictly on immutable identifiers; matching emails are
  // not proof of ownership (e.g. a federated identity with the same verified email).
  return (
    callerLower === targetLower ||
    (Boolean(usuarioUuid) && callerLower === usuarioUuid.toLowerCase()) ||
    (Boolean(profileId) && callerLower === profileId.toLowerCase()) ||
    (Boolean(linkedGoogleSub) && callerLower === linkedGoogleSub.toLowerCase())
  );
};

const PUBLIC_PROFILE_EXCLUDED_FIELDS = [
  "PK",
  "SK",
  "GSI1PK",
  "GSI1SK",
  "email",
  "correo",
  "telefono",
  "phone",
  "taxId",
  "rfc",
  "documentosAdicionales",
  "documentosProfesionales",
  "documentosCorporativos",
  "documentoVerificacion",
  "linkedGoogleSub",
  "isFederated",
  "origenRegistro",
  "fechaVinculacion",
  "suspensionStatus",
  "suspensionReason",
  "suspensionGracePeriodEnd",
  "apelacionIniciada",
  "bloqueada",
  "fechaFinSuspension",
  "revokedByRole",
  "revokedByUserId",
  "suspendedByRole",
  "suspendedByUserId",
  "dictamenByRole",
  "dictamenByUserId",
  "mfaConfigured",
  "mfaEnabled",
] as const;

const PROFILE_LIST_EXCLUDED_FIELDS = [
  "SK",
  "GSI1PK",
  "GSI1SK",
  "cvUrl",
  "cvPdfUrl",
  "telefono",
  "phone",
  "taxId",
  "rfc",
  "documentosAdicionales",
  "documentosProfesionales",
  "documentosCorporativos",
  "documentoVerificacion",
  "suspensionStatus",
  "suspensionReason",
  "suspensionGracePeriodEnd",
  "apelacionIniciada",
  "bloqueada",
  "fechaFinSuspension",
  "revokedByRole",
  "revokedByUserId",
  "suspendedByRole",
  "suspendedByUserId",
  "dictamenByRole",
  "dictamenByUserId",
  "mfaConfigured",
  "mfaEnabled",
] as const;

const stripFields = (
  item: DynamoRecord,
  fields: readonly string[],
): DynamoRecord => {
  const clone: DynamoRecord = { ...item };
  for (const field of fields) {
    delete clone[field];
  }
  return clone;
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
    const auth = await extractAuthContext(event);
    const canSeePrivate =
      auth.isAdmin || auth.isModerator || isProfileOwner(auth, id, result.Item);
    const enriched = enrichProfileItem(result.Item) as DynamoRecord;
    return jsonResponse(
      200,
      canSeePrivate ? enriched : stripFields(enriched, PUBLIC_PROFILE_EXCLUDED_FIELDS),
    );
  } catch (error: unknown) {
    log.error("Error fetching profile", { error: errorMessage(error) });
    return jsonResponse(500, { error: "Error interno del servidor" });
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
  "role",
  "estadoCuenta",
  "accountStatus",
  "estatus",
  "estatusVerificacion",
  "organizacionVerificada",
  "organizationVerified",
  "verificationStatus",
  "bloqueada",
  "fechaFinSuspension",
  "suspensionStatus",
  "suspensionReason",
  "suspensionGracePeriodEnd",
  "apelacionIniciada",
  "revokedByRole",
  "revokedByUserId",
  "suspendedByRole",
  "suspendedByUserId",
  "dictamenByRole",
  "dictamenByUserId",
  "linkedGoogleSub",
  "isFederated",
  "origenRegistro",
  "fechaVinculacion",
  "solicitudRol",
  "metodoVerificacion",
  "dominioCorporativo",
  "email",
  "correo",
  "isAdmin",
  "isModerator",
  "sub",
  "cognitoSub",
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
    if (!isOwner && !isAdmin) {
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
      for (const key of Object.keys(safeBody)) {
        if (key === "PK" || key === "SK" || key.startsWith("GSI")) {
          delete safeBody[key];
        }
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

    const now = nowIso();
    const roleForIndex =
      str(updatedItemField(safeBody, baseItem, "tipoUsuario")) || "UNKNOWN";
    const statusForIndex =
      str(updatedItemField(safeBody, baseItem, "estadoCuenta")) || "ACTIVO";
    const indexFields = {
      GSI1PK: Prefix.PROFILE_INDEX,
      GSI1SK: `ROLE#${roleForIndex}#STATUS#${statusForIndex}`,
    };

    let updatedItem: DynamoRecord;
    if (existingItem) {
      // Partial update: never overwrite moderation/verification attributes with a
      // stale snapshot read before the write.
      const updateFields: DynamoRecord = {
        ...safeBody,
        ...indexFields,
        fechaActualizacion: now,
      };
      const updateParts = buildUpdateExpression(updateFields);
      await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: profileKey,
          UpdateExpression: updateParts.UpdateExpression,
          ExpressionAttributeNames: updateParts.ExpressionAttributeNames,
          ExpressionAttributeValues: updateParts.ExpressionAttributeValues,
        }),
      );
      updatedItem = { ...existingItem, ...updateFields };
    } else {
      updatedItem = {
        ...baseItem,
        ...safeBody,
        ...indexFields,
        PK: profileKey.PK,
        SK: profileKey.SK,
        fechaActualizacion: now,
      };
      await docClient.send(
        new PutCommand({
          TableName: tableName,
          Item: updatedItem,
        }),
      );
    }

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
    return serverErrorResponse(error);
  }
};

function updatedItemField(safeBody: DynamoRecord, baseItem: DynamoRecord, field: string): unknown {
  return safeBody[field] !== undefined ? safeBody[field] : baseItem[field];
}

export const listProfiles: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    const privileged = auth.isAdmin || auth.isModerator || isLegacyHeaderlessTestEvent(event);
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

    const profiles: DynamoRecord[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;
    let pages = 0;
    do {
      if (pages >= 20) break;
      pages += 1;
      const result = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: keyConditionExpression,
          ExpressionAttributeValues: expressionValues,
          ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
        }),
      );
      for (const item of (result.Items ?? []) as DynamoRecord[]) {
        const enriched = enrichProfileItem(item) as DynamoRecord;
        if (privileged) {
          profiles.push(stripFields(enriched, PROFILE_LIST_EXCLUDED_FIELDS));
        } else {
          const userId = extractProfileId(item);
          profiles.push({
            id: userId,
            PK: Keys.user(userId).PK,
            tipoUsuario: str(item.tipoUsuario),
            nombre: str(item.nombre) || str(item.name),
            nombreComercial: str(item.nombreComercial),
            razonSocial: str(item.razonSocial),
            sector: str(item.sector),
            biografia: str(item.biografia) || str(item.bio),
            about: str(item.about),
            fotoPerfil: str(item.fotoPerfil) || str(item.avatarUrl),
            logo: str(item.logo),
            ubicacion: item.ubicacion ?? "",
            organizacionVerificada: item.organizacionVerificada === true,
            verified: item.verified === true,
          });
        }
      }
      exclusiveStartKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);

    let filteredProfiles = profiles;
    if (queryParam) {
      const q = queryParam.toLowerCase();
      filteredProfiles = profiles.filter((profile) => {
        const fields = [
          "nombre",
          "nombreComercial",
          "razonSocial",
          "titular",
          "tituloProfesional",
          "titularProfesional",
          "sector",
          ...(privileged ? ["email"] : []),
        ];
        return fields.some((field) => str(profile[field]).toLowerCase().includes(q));
      });
    }

    return jsonResponse(200, filteredProfiles);
  } catch (error: unknown) {
    log.error("Error listing profiles", { error: errorMessage(error) });
    return jsonResponse(500, { error: "Error interno del servidor" });
  }
};

const extractProfileId = (item: DynamoRecord): string =>
  str(item.id) ||
  (str(item.PK).startsWith(`${Prefix.USER}#`) ? str(item.PK).slice(`${Prefix.USER}#`.length) : "");

const lookupSchema = z
  .object({
    email: z.string().trim().email("Correo inválido").max(254).optional(),
    googleSub: z.string().trim().min(1).max(200).optional(),
  })
  .refine((data) => Boolean(data.email || data.googleSub), {
    message: "Debes proporcionar 'email' o 'googleSub'",
  });

/**
 * Minimal profile lookup used by the authentication flows (Google account
 * linking / federated detection). Returns only the fields needed by the login
 * UI instead of dumping every profile in the directory.
 */
export const lookupProfilesByEmail: APIGatewayProxyHandler = async (event) => {
  try {
    const parseResult = parseJsonBody<Record<string, unknown>>(event.body);
    if (!parseResult.success) return parseResult.response;
    const validation = lookupSchema.safeParse(parseResult.data);
    if (!validation.success) {
      return jsonResponse(400, {
        error: validation.error.issues[0]?.message || "Parámetros de búsqueda inválidos",
      });
    }
    const email = validation.data.email?.toLowerCase();
    const googleSub = validation.data.googleSub;

    const matches: DynamoRecord[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;
    let pages = 0;
    do {
      if (pages >= 20) break;
      pages += 1;
      const result = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :gsiPk",
          ExpressionAttributeValues: { ":gsiPk": Prefix.PROFILE_INDEX },
          ProjectionExpression:
            "PK, id, nombre, tipoUsuario, email, correo, origenRegistro, linkedGoogleSub",
          ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
        }),
      );
      for (const item of (result.Items ?? []) as DynamoRecord[]) {
        const itemEmail = (str(item.email) || str(item.correo)).toLowerCase();
        const itemGoogleSub = str(item.linkedGoogleSub);
        const emailMatch = Boolean(email) && itemEmail === email;
        const googleMatch = Boolean(googleSub) && itemGoogleSub === googleSub;
        if (!emailMatch && !googleMatch) continue;
        const userId = extractProfileId(item);
        if (!userId) continue;
        matches.push({
          id: userId,
          PK: Keys.user(userId).PK,
          nombre: str(item.nombre),
          tipoUsuario: str(item.tipoUsuario),
          email: str(item.email) || str(item.correo),
          origenRegistro: str(item.origenRegistro),
          linkedGoogleSub: itemGoogleSub,
        });
      }
      exclusiveStartKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);

    return jsonResponse(200, matches);
  } catch (error: unknown) {
    log.error("Error looking up profiles for auth flow", { error: errorMessage(error) });
    return jsonResponse(500, { error: "Error interno del servidor" });
  }
};
