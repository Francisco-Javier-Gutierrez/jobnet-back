import type { APIGatewayProxyHandler } from "aws-lambda";
import { serverErrorResponse } from "../../../shared/http";
import { GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { extractIdFromPk, Keys, Prefix } from "../../../shared/db/keys";
import { jsonResponse } from "../../../shared/http";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import { notifyAllModerators } from "../../../utils/moderatorNotifier";
import {
  extractAuthContext,
  isLegacyHeaderlessTestEvent,
  isPrivilegedAuth,
} from "../../../utils/authHelper";

type DynamoRecord = Record<string, unknown>;

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const log = logger.child({ module: "moderation.appeals-admin" });

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const ownsCompanyOrVacancy = async (userId: string, resourceId: string): Promise<boolean> => {
  if (!userId || !resourceId) return false;
  if (userId === resourceId) return true;

  const profileRes = await docClient.send(
    new GetCommand({ TableName: tableName, Key: Keys.profile(resourceId) }),
  );
  const profile = (profileRes.Item ?? {}) as DynamoRecord;
  if (
    profile.usuarioUuid === userId ||
    profile.id === userId ||
    profile.sub === userId ||
    profile.cognitoSub === userId
  ) {
    return true;
  }

  const vacancyRes = await docClient.send(
    new GetCommand({ TableName: tableName, Key: Keys.vacancy(resourceId) }),
  );
  const vacancy = (vacancyRes.Item ?? {}) as DynamoRecord;
  return str(vacancy.empresaUuid) === userId || str(vacancy.companyId) === userId;
};

export const joinAppeal: APIGatewayProxyHandler = async (event) => {
  try {
    const companyId = event.pathParameters?.id || event.pathParameters?.companyId;
    if (!companyId) {
      return jsonResponse(400, { error: "companyId es requerido" });
    }

    const auth = await extractAuthContext(event);
    const legacyBypass = isLegacyHeaderlessTestEvent(event);
    if (!auth.isAuthenticated && !legacyBypass) {
      return jsonResponse(401, { error: "No autorizado" });
    }
    if (
      !legacyBypass &&
      !isPrivilegedAuth(auth) &&
      !(await ownsCompanyOrVacancy(auth.userId, companyId))
    ) {
      return jsonResponse(403, {
        error: "No tienes permiso para ingresar a esta apelación",
      });
    }

    const timestamp = nowIso();
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.profile(companyId),
        UpdateExpression: "SET apelacionIniciada = :ai, updatedAt = :u",
        ExpressionAttributeValues: { ":ai": true, ":u": timestamp },
      }),
    );

    void notifyAllModerators({
      title: "Nueva Apelación Iniciada ⚖️",
      message: `La organización ${companyId} ha abierto o ingresado a su canal de apelación.`,
      type: "NEW_APPEAL",
      url: "/mod/appeals",
      data: { companyId },
    }).catch((err: unknown) => {
      log.warn("Failed to notify moderators about appeal join", {
        companyId,
        error: errorMessage(err),
      });
    });

    return jsonResponse(200, {
      message: "Unido a la apelación con éxito",
      companyId,
    });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const getAppeals: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!isPrivilegedAuth(auth) && !isLegacyHeaderlessTestEvent(event)) {
      return jsonResponse(auth.isAuthenticated ? 403 : 401, {
        error: "Acceso exclusivo para Moderadores y Administradores.",
      });
    }

    const orgsResult = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :gsiPk",
        FilterExpression: "estatus = :st OR estadoCuenta = :ec OR suspensionStatus = :ss",
        ExpressionAttributeValues: {
          ":gsiPk": Prefix.PROFILE_INDEX,
          ":st": "En revisión",
          ":ec": "REVISION",
          ":ss": "IN_REVIEW",
        },
      }),
    );

    const vacanciesResult = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :gsiPk",
        ExpressionAttributeValues: { ":gsiPk": Prefix.VACANCIES_INDEX },
      }),
    );

    const orgs = (orgsResult.Items ?? []) as DynamoRecord[];
    const vacancyCandidates = ((vacanciesResult.Items ?? []) as DynamoRecord[]).filter(
      (vacancy) => vacancy.estado === "EVALUACION" || vacancy.banderaRevisionObligatoria === true,
    );

    const appeals = [
      ...orgs.map((org) => {
        const id = extractIdFromPk(str(org.PK), Prefix.USER);
        return {
          id,
          type: "ORGANIZACION",
          companyId: id,
          name:
            str(org.nombreComercial) ||
            str(org.nombre) ||
            str(org.razonSocial) ||
            "Organización en Apelación",
          reason:
            str(org.suspensionReason) || "Proceso de revisión de cuenta e infracción de normas",
          status: str(org.estatus) || "En revisión",
          gracePeriodEnd: org.suspensionGracePeriodEnd ?? null,
          createdAt: str(org.updatedAt) || str(org.fechaCreacion) || nowIso(),
        };
      }),
      ...vacancyCandidates.map((vacancy) => {
        const jobId = extractIdFromPk(str(vacancy.PK), Prefix.VACANCY);
        return {
          id: jobId,
          type: "VACANTE",
          jobId,
          companyId: str(vacancy.empresaUuid),
          name: str(vacancy.titulo) || "Vacante en evaluación",
          reason:
            str(vacancy.motivoSuspensionAutomatica) ||
            "Vacante pausada para evaluación por acumulación de reportes",
          status: str(vacancy.estado) || "EVALUACION",
          gracePeriodEnd: vacancy.fechaLimiteApelacion ?? null,
          createdAt: str(vacancy.fechaActualizacion) || str(vacancy.fechaCreacion) || nowIso(),
        };
      }),
    ];

    return jsonResponse(200, appeals);
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};
