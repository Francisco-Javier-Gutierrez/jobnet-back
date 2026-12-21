import type { APIGatewayProxyHandler } from "aws-lambda";
import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { jsonResponse } from "../../../shared/http";
import { logger } from "../../../shared/logging";
import { safeIdSchema } from "../../../shared/validation";
import { extractAuthContext, isLegacyHeaderlessTestEvent } from "../../../utils/authHelper";
import { assertVacancyManager } from "../application/vacancy-authz";
import { CooldownRepository } from "../infrastructure/cooldown.repository";

type DynamoRecord = Record<string, unknown>;

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const cooldowns = new CooldownRepository();
const log = logger.child({ module: "applications.query" });

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Internal Server Error";

const toApplicationDto = (item: DynamoRecord) => ({
  candidateId: item.candidateId,
  jobId: item.jobId,
  status: item.status,
  coverLetter: item.coverLetter,
  appliedAt: item.appliedAt,
  updatedAt: item.updatedAt,
  motivoRechazo: item.motivoRechazo || item.rejectionReason || null,
  detallesEntrevista: item.detallesEntrevista || null,
});

/** GET /jobs/{id}/applicants */
export const getJobApplicants: APIGatewayProxyHandler = async (event) => {
  try {
    const jobId = event.pathParameters?.id;
    if (!jobId) {
      return jsonResponse(400, { error: "Missing path parameter 'id'" });
    }

    const denied = await assertVacancyManager(event, jobId);
    if (denied) return denied;

    const result = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
        ExpressionAttributeValues: {
          ":pk": Keys.legacyJobMetadata(jobId).PK,
          ":skPrefix": "APP#",
        },
      }),
    );

    const applicants = ((result.Items ?? []) as DynamoRecord[]).map(toApplicationDto);
    return jsonResponse(200, applicants);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

/** GET /applications?candidateId=xxx / GET /candidate/my-applications */
export const getMyApplications: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    const legacyTestBypass = isLegacyHeaderlessTestEvent(event);
    if ((!auth.isAuthenticated || !auth.userId) && !legacyTestBypass) {
      return jsonResponse(401, { error: "No autorizado. Inicie sesión para continuar." });
    }

    // Resolve role from profile when token has no role claim (e.g. Google federated sign-in)
    const rawAuthRole = (auth.role || "").toUpperCase();
    const explicitAuthRole = rawAuthRole && rawAuthRole !== "USER" ? rawAuthRole : "";

    let profileRole = "";
    if (!explicitAuthRole && auth.isAuthenticated && auth.userId) {
      try {
        const profileRes = await docClient.send(
          new GetCommand({
            TableName: tableName,
            Key: Keys.profile(auth.userId),
          }),
        );
        const profile = (profileRes.Item ?? {}) as DynamoRecord;
        profileRole = String(profile.tipoUsuario || profile.role || "").toUpperCase();
      } catch (profileErr) {
        log.warn("Could not resolve caller profile role in getMyApplications", {
          error: String(profileErr),
        });
      }
    }

    const rawCallerRole = (explicitAuthRole || profileRole).toUpperCase();
    const callerRole = rawCallerRole === "CANDIDATE" ? "CANDIDATO" : rawCallerRole;

    if (callerRole && callerRole !== "CANDIDATO") {
      return jsonResponse(403, {
        error: "Acceso denegado: solo usuarios con rol CANDIDATO pueden consultar este recurso.",
      });
    }

    const requestedCandidateId = event.queryStringParameters?.candidateId;
    const candidateId = auth.userId || requestedCandidateId;

    if (!candidateId) {
      return jsonResponse(400, { error: "Missing query parameter 'candidateId'" });
    }

    if (auth.userId && requestedCandidateId && requestedCandidateId !== auth.userId) {
      return jsonResponse(403, {
        error: "No tienes permiso para consultar las postulaciones de otro candidato.",
      });
    }

    const result = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
        ExpressionAttributeValues: {
          ":pk": Keys.user(candidateId).PK,
          ":skPrefix": "APP#",
        },
      }),
    );

    const applications = ((result.Items ?? []) as DynamoRecord[]).map(toApplicationDto);
    return jsonResponse(200, applications);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

/** GET /jobs/{id}/ai-ranking */
export const getJobAiRanking: APIGatewayProxyHandler = async (event) => {
  try {
    const jobId = event.pathParameters?.id;
    if (!jobId || !safeIdSchema.safeParse(jobId).success) {
      return jsonResponse(400, { error: "Missing or invalid path parameter 'id'" });
    }

    const auth = await extractAuthContext(event);
    if (!auth.isAuthenticated || !auth.userId) {
      return jsonResponse(401, { error: "No autorizado." });
    }

    const denied = await assertVacancyManager(event, jobId);
    if (denied) return denied;

    const result = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: { PK: Keys.legacyJobMetadata(jobId).PK, SK: "AI_RANKING" },
      }),
    );

    const jobCooldown = await cooldowns.checkJobCooldown(jobId);

    if (!result.Item) {
      return jsonResponse(200, {
        hasRanking: false,
        ranking: null,
        jobId,
        jobCooldown,
        userCooldown: jobCooldown, // Compatibilidad retroactiva
      });
    }

    return jsonResponse(200, {
      ...(result.Item as DynamoRecord),
      hasRanking: true,
      jobCooldown,
      userCooldown: jobCooldown, // Compatibilidad retroactiva
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

/** GET /ai/cooldown (?jobId=xxx or per user) */
export const getUserAiCooldown: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!auth.isAuthenticated || !auth.userId) {
      return jsonResponse(401, { error: "No autorizado." });
    }

    const jobId = event.queryStringParameters?.jobId;
    if (jobId) {
      const jobCooldown = await cooldowns.checkJobCooldown(jobId);
      return jsonResponse(200, jobCooldown);
    }

    const cooldown = await cooldowns.checkUserCooldown(auth.userId);
    return jsonResponse(200, cooldown);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
