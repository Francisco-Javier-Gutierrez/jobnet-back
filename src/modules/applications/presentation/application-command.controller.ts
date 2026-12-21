import type { APIGatewayProxyHandler } from "aws-lambda";
import { serverErrorResponse } from "../../../shared/http";
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { getSesClient } from "../../../infrastructure/aws/ses.client";
import { Keys } from "../../../shared/db/keys";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { newId } from "../../../shared/ids";
import { logger } from "../../../shared/logging";
import { safeIdSchema } from "../../../shared/validation";
import { extractAuthContext } from "../../../utils/authHelper";
import type { CandidateRankingInput } from "../../../utils/deepseekService";
import { rankCandidatesForVacancyWithDeepSeek } from "../../../utils/deepseekService";
import { sendStyledJobNetEmail } from "../../../utils/emailTemplate";
import { sendPushToUser } from "../../../utils/webPushService";
import {
  buildApplicationHiredEmail,
  buildApplicationInContactEmail,
  buildApplicationRejectedEmail,
  buildApplicationSelectedEmail,
} from "../../communication/templates/application-status.templates";
import { APPLICATION_STATUSES } from "../domain/application";
import { assertVacancyManager } from "../application/vacancy-authz";
import { CooldownRepository } from "../infrastructure/cooldown.repository";

type DynamoRecord = Record<string, unknown>;

interface StatusBody {
  status?: string;
  motivoRechazo?: string;
  detallesEntrevista?: string;
}

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const sesClient = getSesClient();
const cooldowns = new CooldownRepository();
const log = logger.child({ module: "applications.command" });

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Internal Server Error";

/** PUT /applications/{jobId}/{candidateId}/status */
export const updateApplicationStatus: APIGatewayProxyHandler = async (event) => {
  try {
    const jobId = event.pathParameters?.jobId;
    const candidateId = event.pathParameters?.candidateId;

    if (
      !jobId ||
      !candidateId ||
      !safeIdSchema.safeParse(jobId).success ||
      !safeIdSchema.safeParse(candidateId).success
    ) {
      return jsonResponse(400, {
        error: "Missing or invalid path parameters 'jobId' and/or 'candidateId'",
      });
    }

    const denied = await assertVacancyManager(event, jobId);
    if (denied) return denied;

    const parseResult = parseJsonBody<StatusBody>(event.body);
    if (!parseResult.success) return parseResult.response;
    const { status, motivoRechazo, detallesEntrevista } = parseResult.data;

    if (!status || !APPLICATION_STATUSES.includes(status)) {
      return jsonResponse(400, {
        error: `Invalid status. Allowed values: ${APPLICATION_STATUSES.join(", ")}`,
      });
    }
    if (motivoRechazo !== undefined) {
      if (typeof motivoRechazo !== "string" || motivoRechazo.length > 1000) {
        return jsonResponse(400, { error: "El motivo de rechazo no es válido." });
      }
    }
    if (detallesEntrevista !== undefined) {
      if (typeof detallesEntrevista !== "string" || detallesEntrevista.length > 2000) {
        return jsonResponse(400, { error: "Los detalles de entrevista no son válidos." });
      }
    }

    const primaryKey = Keys.legacyApplicationByJob(jobId, candidateId);
    const existing = await docClient.send(
      new GetCommand({ TableName: tableName, Key: primaryKey }),
    );
    if (!existing.Item) {
      return jsonResponse(404, { error: "Application not found" });
    }
    const existingItem = existing.Item as DynamoRecord;

    if (
      (existingItem.status === "SELECCIONADO" || existingItem.status === "CONTRATADO") &&
      status === "RECHAZADO"
    ) {
      return jsonResponse(400, {
        error: "No se puede descartar a un candidato que ya ha sido seleccionado o contratado.",
      });
    }

    const updatedAt = new Date().toISOString();

    let updateExp = "SET #status = :status, updatedAt = :updatedAt";
    const expValues: Record<string, unknown> = {
      ":status": status,
      ":updatedAt": updatedAt,
    };
    if (motivoRechazo) {
      updateExp += ", motivoRechazo = :motivo";
      expValues[":motivo"] = motivoRechazo;
    }
    if (detallesEntrevista) {
      updateExp += ", detallesEntrevista = :detalles";
      expValues[":detalles"] = detallesEntrevista;
    }

    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: primaryKey,
        UpdateExpression: updateExp,
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: expValues,
      }),
    );
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.applicationByCandidate(candidateId, jobId),
        UpdateExpression: updateExp,
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: expValues,
      }),
    );

    const candidateProfile = await docClient.send(
      new GetCommand({ TableName: tableName, Key: Keys.profile(candidateId) }),
    );
    const jobDetail = await docClient.send(
      new GetCommand({ TableName: tableName, Key: Keys.vacancy(jobId) }),
    );

    const profile = (candidateProfile.Item ?? {}) as DynamoRecord;
    const job = (jobDetail.Item ?? {}) as DynamoRecord;
    const candidateEmail = str(profile.email);
    const jobTitle = str(job.titulo) || str(job.title) || "Vacante";
    const companyName = str(job.company) || "Empresa";
    const recipientName = str(profile.nombre) || str(profile.fullName) || "Candidato";

    let notifTitle = "";
    let notifMessage = "";

    if (status === "RECHAZADO") {
      const reasonStr = motivoRechazo || "No se especificó un motivo particular.";
      notifTitle = `Actualización de Postulación: ${jobTitle}`;
      notifMessage = `Tu postulación para la vacante "${jobTitle}" en "${companyName}" ha sido descartada. Motivo: ${reasonStr}`;

      if (candidateEmail) {
        const templateOptions = buildApplicationRejectedEmail({
          jobTitle,
          companyName,
          recipientName,
          reasonStr,
          appBaseUrl: env.appBaseUrl,
        });
        await sendStyledJobNetEmail({
          to: candidateEmail,
          subject: notifTitle,
          client: sesClient,
          templateOptions,
        }).catch((err) => log.error("Error sending rejection email", { error: String(err) }));
      }
    } else if (status === "EN_CONTACTO") {
      const detailsStr =
        detallesEntrevista || "El equipo de reclutamiento se pondrá en contacto pronto.";
      notifTitle = `Avance en Proceso de Selección: ${jobTitle}`;
      notifMessage = `Tu postulación para "${jobTitle}" avanza a la etapa de contacto. Detalles: ${detailsStr}`;

      try {
        const chatMsgId = newId();
        const companyId = str(job.empresaUuid) || str(job.companyId) || "ORGANIZACION";
        const initialChatText =
          detallesEntrevista && detallesEntrevista.trim()
            ? detallesEntrevista.trim()
            : `¡Hola! Hemos avanzado tu postulación para la vacante "${jobTitle}" a la etapa de contacto directo. Nos pondremos en contacto contigo pronto por este medio para coordinar los siguientes pasos.`;

        await docClient.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              PK: Keys.chatRoomPk(jobId, candidateId),
              SK: `MSG#${updatedAt}#${chatMsgId}`,
              messageId: chatMsgId,
              senderId: companyId,
              senderName: companyName,
              text: initialChatText,
              createdAt: updatedAt,
            },
          }),
        );
      } catch (chatErr) {
        log.warn("Could not insert initial chat message for EN_CONTACTO", {
          error: String(chatErr),
        });
      }

      if (candidateEmail) {
        const templateOptions = buildApplicationInContactEmail({
          jobTitle,
          companyName,
          recipientName,
          detailsStr,
          appBaseUrl: env.appBaseUrl,
        });
        await sendStyledJobNetEmail({
          to: candidateEmail,
          subject: notifTitle,
          client: sesClient,
          templateOptions,
        }).catch((err) => log.error("Error sending contact email", { error: String(err) }));
      }
    } else if (status === "SELECCIONADO") {
      notifTitle = `¡Fuiste seleccionado! Vacante: ${jobTitle}`;
      notifMessage = `¡Felicidades! Has sido seleccionado para la vacante "${jobTitle}" en "${companyName}".`;

      if (candidateEmail) {
        const templateOptions = buildApplicationSelectedEmail({
          jobTitle,
          companyName,
          recipientName,
          appBaseUrl: env.appBaseUrl,
        });
        await sendStyledJobNetEmail({
          to: candidateEmail,
          subject: notifTitle,
          client: sesClient,
          templateOptions,
        }).catch((err) => log.error("Error sending selection email", { error: String(err) }));
      }
    } else if (status === "CONTRATADO") {
      notifTitle = `¡Felicidades! Fuiste contratado para: ${jobTitle}`;
      notifMessage = `¡Enhorabuena! Oficialmente has sido contratado para la vacante "${jobTitle}" en "${companyName}".`;

      if (candidateEmail) {
        const templateOptions = buildApplicationHiredEmail({
          jobTitle,
          companyName,
          recipientName,
          appBaseUrl: env.appBaseUrl,
        });
        await sendStyledJobNetEmail({
          to: candidateEmail,
          subject: notifTitle,
          client: sesClient,
          templateOptions,
        }).catch((err) => log.error("Error sending hired email", { error: String(err) }));
      }
    }

    if (notifTitle && notifMessage) {
      const notifId = newId();
      await docClient.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...Keys.notification(candidateId, updatedAt, notifId),
            id: notifId,
            type: "APPLICATION_UPDATE",
            title: notifTitle,
            message: notifMessage,
            jobId,
            url: "/candidate/my-applications",
            createdAt: updatedAt,
            read: false,
          },
        }),
      );

      try {
        await sendPushToUser(candidateId, {
          title: notifTitle,
          body: notifMessage,
          url: "/candidate/my-applications",
          data: { jobId, type: "APPLICATION_UPDATE" },
        });
      } catch (err) {
        log.error("Error sending application update push", { error: String(err) });
      }
    }

    return jsonResponse(200, { jobId, candidateId, status, updatedAt });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

/** POST /jobs/{id}/ai-ranking */
export const rankJobApplicantsWithAi: APIGatewayProxyHandler = async (event) => {
  try {
    const jobId = event.pathParameters?.id;
    if (!jobId || !safeIdSchema.safeParse(jobId).success) {
      return jsonResponse(400, { error: "Missing or invalid path parameter 'id'" });
    }

    const auth = await extractAuthContext(event);
    if (!auth.isAuthenticated && !auth.userId) {
      return jsonResponse(401, {
        error: "No autorizado. Inicie sesión para utilizar el ATS con IA.",
      });
    }

    const jobRes = await docClient.send(
      new GetCommand({ TableName: tableName, Key: Keys.vacancy(jobId) }),
    );
    if (!jobRes.Item) {
      return jsonResponse(404, { error: "Vacante no encontrada" });
    }
    const job = jobRes.Item as DynamoRecord;

    const userId = auth.userId || "";
    const jobOwner = str(job.empresaUuid);
    const jobCompany = str(job.companyId);
    const isOwner =
      Boolean(userId) &&
      (userId === jobOwner ||
        userId === jobCompany ||
        (Boolean(jobOwner) && userId.toLowerCase() === jobOwner.toLowerCase()));
    const isPrivileged = auth.isAdmin || auth.isModerator;

    if (!isOwner && !isPrivileged) {
      return jsonResponse(403, {
        error: "Solo la organización titular de la vacante puede generar la comparativa con IA.",
      });
    }

    if (!isPrivileged) {
      const cooldownCheck = await cooldowns.checkJobCooldown(jobId);
      if (cooldownCheck.isBlocked) {
        const totalMinutes = Math.ceil(cooldownCheck.remainingSeconds / 60);
        const remainingHours = Math.floor(totalMinutes / 60);
        const remainingMinutes = totalMinutes % 60;

        return jsonResponse(429, {
          error: `Esta vacante ya fue evaluada recientemente. Podrás volver a generar la comparativa con IA en ${remainingHours > 0 ? `${remainingHours}h ` : ""}${remainingMinutes}m.`,
          cooldown: true,
          remainingSeconds: cooldownCheck.remainingSeconds,
          remainingMs: cooldownCheck.remainingMs,
          expiresAt: cooldownCheck.expiresAt,
          jobId,
        });
      }
    }

    const appsRes = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
        ExpressionAttributeValues: {
          ":pk": Keys.legacyJobMetadata(jobId).PK,
          ":skPrefix": "APP#",
        },
      }),
    );
    const applicants = (appsRes.Items ?? []) as DynamoRecord[];

    const candidatesInput: CandidateRankingInput[] = await Promise.all(
      applicants.map(async (app) => {
        const candidateId = str(app.candidateId);
        let profile: DynamoRecord = {};
        try {
          const profileRes = await docClient.send(
            new GetCommand({
              TableName: tableName,
              Key: Keys.profile(candidateId),
            }),
          );
          profile = (profileRes.Item ?? {}) as DynamoRecord;
        } catch {
          // Fallback to fields stored on the application
        }

        const name =
          str(profile.nombre) ||
          str(profile.name) ||
          str(profile.nombreComercial) ||
          str(app.candidateName) ||
          `Candidato (${candidateId.substring(0, 8)})`;
        return {
          candidateId,
          name,
          titularProfesional:
            str(profile.titularProfesional) || str(profile.titular) || "Candidato",
          bio: str(profile.bio) || str(profile.biografia) || str(profile.descripcion),
          skills: Array.isArray(profile.habilidades)
            ? profile.habilidades.map(String)
            : Array.isArray(profile.skills)
              ? profile.skills.map(String)
              : [],
          experience: arr(profile.experiencia ?? profile.experience),
          education: arr(profile.educacion ?? profile.education),
          coverLetter: str(app.coverLetter),
        };
      }),
    );

    const rankingResult = await rankCandidatesForVacancyWithDeepSeek(
      {
        id: jobId,
        title: str(job.title) || str(job.titulo) || "Vacante",
        description: str(job.description) || str(job.descripcion) || "",
        requirements: (job.requirements ?? job.requisitos ?? []) as string | string[],
        skills: (job.skills ?? job.habilidades ?? []) as string[],
        modality: str(job.modality) || str(job.modalidad) || "",
        salary: (job.salary ?? job.salario ?? "") as string,
      },
      candidatesInput,
    );

    const timestamp = new Date().toISOString();
    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          PK: Keys.legacyJobMetadata(jobId).PK,
          SK: "AI_RANKING",
          ...rankingResult,
          updatedAt: timestamp,
        },
      }),
    );

    if (!isPrivileged) {
      await cooldowns.setJobCooldown(jobId, {
        userId,
        companyId: str(job.empresaUuid),
        action: "ATS_CANDIDATE_RANKING",
      });
    }

    return jsonResponse(200, rankingResult);
  } catch (error: unknown) {
    log.error("Error generating ATS candidate ranking with IA", {
      error: errorMessage(error),
    });
    return jsonResponse(500, {
      error: errorMessage(error) || "Error al generar ranking con IA",
    });
  }
};
