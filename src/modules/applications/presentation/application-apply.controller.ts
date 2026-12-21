import type { APIGatewayProxyHandler } from "aws-lambda";
import {
  QueryCommand,
  GetCommand,
  UpdateCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { isConditionalCheckFailedError } from "../../../shared/db/errors";
import { Keys, Prefix } from "../../../shared/db/keys";
import { jsonResponse, parseJsonBody, serverErrorResponse } from "../../../shared/http";
import { newId } from "../../../shared/ids";
import { logger } from "../../../shared/logging";
import { safeIdSchema } from "../../../shared/validation";
import { extractAuthContext, isLegacyHeaderlessTestEvent } from "../../../utils/authHelper";
import type { JobNetEmailOptions } from "../../../utils/emailTemplate";
import { sendStyledJobNetEmail } from "../../../utils/emailTemplate";
import { notificationService } from "../../notifications/application/notification.service";
import {
  buildBatchedApplicantsEmail,
  buildHighDemandEmail,
  buildNewApplicantEmail,
} from "../../communication/templates/application-status.templates";
import { hasCompleteScreeningAnswers } from "../application/application-screening";
import { resolveEmployerApplicationMilestone } from "../domain/application-milestones";

type DynamoRecord = Record<string, unknown>;

interface ApplyBody {
  candidateId?: string;
  coverLetter?: string;
  cvUrl?: string;
  cvFileName?: string;
  respuestasFiltro?: unknown;
}

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const log = logger.child({ module: "applications.apply" });

const str = (value: unknown): string => (typeof value === "string" ? value : "");
/**
 * POST /jobs/{id}/apply
 * Creates employer view (JOB#/APP#) and candidate view (USER#/APP#) plus initial chat message.
 */
export const applyToJob: APIGatewayProxyHandler = async (event) => {
  try {
    const jobId = event.pathParameters?.id;
    if (!jobId || !safeIdSchema.safeParse(jobId).success) {
      return jsonResponse(400, { error: "Missing or invalid path parameter 'id'" });
    }

    const parseResult = parseJsonBody<ApplyBody>(event.body);
    if (!parseResult.success) return parseResult.response;
    const body = parseResult.data;
    const auth = await extractAuthContext(event);
    const legacyTestBypass = isLegacyHeaderlessTestEvent(event);

    if (!auth.isAuthenticated || !auth.userId) {
      if (!legacyTestBypass) {
        return jsonResponse(401, { error: "No autorizado. Inicie sesión para postularte." });
      }
    }

    const candidateId = auth.isAuthenticated && auth.userId ? auth.userId : body.candidateId;
    const { coverLetter } = body;

    if (!candidateId || !safeIdSchema.safeParse(candidateId).success) {
      return jsonResponse(400, { error: "Missing required field 'candidateId'" });
    }

    if (coverLetter !== undefined) {
      if (typeof coverLetter !== "string") {
        return jsonResponse(400, {
          error: "La carta de presentación debe ser texto.",
        });
      }
      if (coverLetter.length > 5000) {
        return jsonResponse(400, {
          error: "La carta de presentación no debe exceder los 5000 caracteres.",
        });
      }
    }
    if (body.cvUrl !== undefined && (typeof body.cvUrl !== "string" || body.cvUrl.length > 2048)) {
      return jsonResponse(400, { error: "La URL del CV no es válida." });
    }
    if (
      body.cvFileName !== undefined &&
      (typeof body.cvFileName !== "string" || body.cvFileName.length > 255)
    ) {
      return jsonResponse(400, { error: "El nombre del CV no es válido." });
    }

    const stripEntityPrefix = (value: string, prefix: string): string =>
      value.toUpperCase().startsWith(`${prefix.toUpperCase()}#`)
        ? value.slice(prefix.length + 1)
        : value;
    const cleanJobId = stripEntityPrefix(stripEntityPrefix(jobId, Prefix.VACANCY), Prefix.JOB);
    const targetJobId = stripEntityPrefix(jobId, Prefix.VACANCY);

    // Verify vacancy maxPostulantes / status / screening questions
    let jobStorageKey = Keys.vacancy(cleanJobId);
    let jobResult = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: jobStorageKey,
      }),
    );
    if (!jobResult.Item) {
      jobStorageKey = Keys.legacyJobMetadata(cleanJobId);
      jobResult = await docClient.send(
        new GetCommand({
          TableName: tableName,
          Key: jobStorageKey,
        }),
      );
    }

    if (!jobResult.Item) {
      return jsonResponse(404, { error: "Vacante no encontrada" });
    }
    const jobItem = jobResult.Item as DynamoRecord;
    let maxPostulantesLimit = 0;
    let expectedApplicantsCount = 0;
    {
      const estado = (str(jobItem.estado) || str(jobItem.status) || "ACTIVA").toUpperCase();
      if (estado === "CERRADA" || estado === "ELIMINADA") {
        return jsonResponse(400, {
          error: "Esta vacante se encuentra cerrada a nuevas postulaciones.",
        });
      }
      if (estado === "PAUSADA") {
        return jsonResponse(400, {
          error: "Esta vacante se encuentra pausada temporalmente por la organización.",
        });
      }
      if (
        estado === "SUSPENDIDA" ||
        estado === "EVALUACION" ||
        jobItem.isDeleted === true ||
        jobItem.oculta === true ||
        jobItem.suspendida === true ||
        jobItem.banderaRevisionObligatoria === true
      ) {
        return jsonResponse(400, {
          error: "Esta vacante no está disponible para recibir postulaciones.",
        });
      }
      const closingDate = str(jobItem.fechaCierre) || str(jobItem.fechaVigencia);
      if (closingDate) {
        const closingMs = new Date(closingDate).getTime();
        if (Number.isFinite(closingMs) && closingMs < Date.now()) {
          return jsonResponse(400, {
            error: "Esta vacante ha expirado y no acepta nuevas postulaciones.",
          });
        }
      }

      const maxPostulantes = jobItem.maxPostulantes;
      if (maxPostulantes && Number(maxPostulantes) > 0) {
        maxPostulantesLimit = Number(maxPostulantes);
        let currentCount = 0;
        let lastKey: Record<string, unknown> | undefined;
        do {
          const applicantsResult = await docClient.send(
            new QueryCommand({
              TableName: tableName,
              KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
              ExpressionAttributeValues: {
                ":pk": Keys.legacyJobMetadata(jobId).PK,
                ":skPrefix": "APP#",
              },
              ...(lastKey ? { ExclusiveStartKey: lastKey } : {}),
            }),
          );
          currentCount += (applicantsResult.Items || []).length;
          lastKey = applicantsResult.LastEvaluatedKey as Record<string, unknown> | undefined;
        } while (lastKey);
        expectedApplicantsCount = currentCount;
        if (currentCount >= maxPostulantesLimit) {
          return jsonResponse(400, {
            error: "Se ha alcanzado el límite máximo de postulantes para esta vacante.",
          });
        }
      }

      // Validate required screening questions (preguntas filtro)
      const rawQuestions = jobItem.preguntasFiltro || jobItem.screeningQuestions;
      const screeningQuestions: string[] = Array.isArray(rawQuestions)
        ? rawQuestions.map(String)
        : [];
      if (!hasCompleteScreeningAnswers(screeningQuestions, body.respuestasFiltro)) {
        return jsonResponse(400, {
          error:
            "Debes responder obligatoriamente a todas las preguntas filtro de precalificación requeridas por la empresa.",
        });
      }
    }

    const appliedAt = new Date().toISOString();
    const applicationData: DynamoRecord = {
      jobId,
      candidateId,
      status: "PENDIENTE",
      appliedAt,
    };
    if (coverLetter) applicationData.coverLetter = coverLetter;
    if (body.cvUrl) applicationData.cvUrl = body.cvUrl;
    if (body.cvFileName) applicationData.cvFileName = body.cvFileName;
    if (body.respuestasFiltro) applicationData.respuestasFiltro = body.respuestasFiltro;

    // Atomically create employer view (duplicate protection), candidate view, initial
    // chat message and, when configured, reserve a slot against maxPostulantes.
    const chatMessageId = newId();
    const chatTimestamp = appliedAt;
    const transactItems: Array<Record<string, unknown>> = [
      {
        Put: {
          TableName: tableName,
          Item: { ...Keys.legacyApplicationByJob(jobId, candidateId), ...applicationData },
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
      {
        Put: {
          TableName: tableName,
          Item: { ...Keys.applicationByCandidate(candidateId, jobId), ...applicationData },
        },
      },
      {
        Put: {
          TableName: tableName,
          Item: {
            PK: Keys.chatRoomPk(jobId, candidateId),
            SK: `MSG#${chatTimestamp}#${chatMessageId}`,
            messageId: chatMessageId,
            senderId: candidateId,
            text: coverLetter || "Me he postulado a esta vacante.",
            createdAt: chatTimestamp,
          },
        },
      },
    ];
    if (maxPostulantesLimit > 0) {
      transactItems.push({
        Update: {
          TableName: tableName,
          Key: jobStorageKey,
          UpdateExpression: "SET applicantsCount = :next",
          ConditionExpression:
            "attribute_not_exists(applicantsCount) OR applicantsCount = :expected",
          ExpressionAttributeValues: {
            ":next": expectedApplicantsCount + 1,
            ":expected": expectedApplicantsCount,
          },
        },
      });
    }
    await docClient.send(
      new TransactWriteCommand({
        TransactItems: transactItems,
      }),
    );

    const rawCompanyId =
      jobItem.empresaUuid ||
      jobItem.companyId ||
      jobItem.empresaId ||
      jobItem.userId ||
      jobItem.usuarioUuid ||
      jobItem.createdBy;
    const targetCompanyId = rawCompanyId ? String(rawCompanyId).replace(/^USER#/i, "") : "";
    const jobTitle = str(jobItem.titulo) || str(jobItem.title) || "tu vacante";

    // Candidate confirmation notification
    await notificationService
      .create({
        userId: candidateId,
        title: "¡Postulación enviada! 🎯",
        message: `Te has postulado con éxito a "${jobTitle}". Te avisaremos de cualquier actualización.`,
        type: "application",
        url: "/candidate/my-applications",
        extra: { jobId: targetJobId },
      })
      .catch((err) => log.error("Error creating candidate notification", { error: String(err) }));

    // Applicant count notifications / milestone emails
    try {
      const countRes = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
          ExpressionAttributeValues: {
            ":pk": Keys.legacyJobMetadata(jobId).PK,
            ":skPrefix": "APP#",
          },
          Select: "COUNT",
        }),
      );
      const queryCount = countRes.Count ?? (countRes.Items ? countRes.Items.length : undefined);
      const totalApplicants = queryCount !== undefined ? queryCount : 1;

      const sendCompanyEmailNotification = async (
        subject: string,
        templateOptions: JobNetEmailOptions,
      ) => {
        try {
          let companyEmail =
            str(jobItem.emailContacto) || str(jobItem.contactEmail) || str(jobItem.email);
          if (!companyEmail && targetCompanyId) {
            try {
              const compProfile = await docClient.send(
                new GetCommand({
                  TableName: tableName,
                  Key: Keys.profile(targetCompanyId),
                }),
              );
              const comp = (compProfile.Item ?? {}) as DynamoRecord;
              companyEmail = str(comp.email) || str(comp.correoElectronico);
            } catch (profileErr) {
              log.error("Error fetching company profile for notification email", {
                error: String(profileErr),
              });
            }
          }
          if (companyEmail) {
            await sendStyledJobNetEmail({ to: companyEmail, subject, templateOptions }).catch(
              (sesErr) =>
                log.error("Error sending styled company email notification", {
                  error: String(sesErr),
                }),
            );
          }
        } catch (err) {
          log.error("Error in sendCompanyEmailNotification", { error: String(err) });
        }
      };

      const employerName =
        str(jobItem.empresaNombre) ||
        str(jobItem.company) ||
        str(jobItem.nombreComercial) ||
        "Equipo de Selección";

      const milestone = targetCompanyId
        ? resolveEmployerApplicationMilestone({
            totalApplicants,
            highDemandAlertSent: Boolean(jobItem.alertaAltaDemandaEnviada),
          })
        : "NONE";

      if (milestone === "FIRST" && targetCompanyId) {
        await notificationService
          .create({
            userId: targetCompanyId,
            title: "Nueva postulación recibida 📄",
            message: `Un candidato se ha postulado a tu vacante "${jobTitle}".`,
            type: "application",
            url: `/applicants?jobId=${targetJobId}`,
            extra: { jobId: targetJobId, candidateId, totalApplicants: 1 },
          })
          .catch((err) =>
            log.error("Error creating employer notification", { error: String(err) }),
          );

        const email = buildNewApplicantEmail({
          jobTitle,
          employerName,
          modality: str(jobItem.modalidad),
          location: str(jobItem.location) || str(jobItem.municipio),
          jobId: targetJobId,
          appBaseUrl: env.appBaseUrl,
        });
        await sendCompanyEmailNotification(email.subject, email.options);
      } else if (milestone === "BATCH" && targetCompanyId) {
        await notificationService
          .create({
            userId: targetCompanyId,
            title: "Nuevas postulaciones recibidas 📄",
            message: `Tu vacante "${jobTitle}" ha alcanzado ${totalApplicants} postulaciones acumuladas.`,
            type: "application",
            url: `/applicants?jobId=${targetJobId}`,
            extra: { jobId: targetJobId, totalApplicants },
          })
          .catch((err) =>
            log.error("Error creating batched employer notification", { error: String(err) }),
          );

        const email = buildBatchedApplicantsEmail({
          jobTitle,
          employerName,
          totalApplicants,
          jobId: targetJobId,
          appBaseUrl: env.appBaseUrl,
        });
        await sendCompanyEmailNotification(email.subject, email.options);
      }

      if (milestone === "HIGH_DEMAND" && targetCompanyId) {
        await notificationService
          .create({
            userId: targetCompanyId,
            title: "Alta demanda de postulaciones 🔥",
            message: `Tu vacante "${jobTitle}" ha alcanzado exactamente 50 candidatos postulados.`,
            type: "high_demand",
            url: `/applicants?jobId=${jobId}`,
            extra: { jobId, totalApplicants: 50 },
          })
          .catch((pushErr) =>
            log.error("Error sending high demand push notification", { error: String(pushErr) }),
          );

        const email = buildHighDemandEmail({
          jobTitle,
          employerName,
          jobId,
          appBaseUrl: env.appBaseUrl,
        });
        await sendCompanyEmailNotification(email.subject, email.options);

        // Mark high-demand flag (best effort)
        await docClient
          .send(
            new UpdateCommand({
              TableName: tableName,
              Key: Keys.vacancy(jobId),
              UpdateExpression:
                "SET alertaAltaDemandaEnviada = :flag, fechaAlertaAltaDemanda = :fecha",
              ExpressionAttributeValues: {
                ":flag": true,
                ":fecha": new Date().toISOString(),
              },
            }),
          )
          .catch((updateErr) =>
            log.error("Error updating high demand alert flag", { error: String(updateErr) }),
          );
      }
    } catch (countError) {
      log.warn("Could not check applicants count for high demand alert", {
        error: String(countError),
      });
    }

    return jsonResponse(201, applicationData);
  } catch (error: unknown) {
    if (isConditionalCheckFailedError(error)) {
      return jsonResponse(409, { error: "Ya postulaste a esta vacante" });
    }
    if (
      error instanceof Error &&
      (error.name === "TransactionCanceledException" || error.name === "TransactionConflictException")
    ) {
      const reasons = (error as Error & { CancellationReasons?: Array<{ Code?: string }> })
        .CancellationReasons;
      const duplicate = reasons?.[0]?.Code === "ConditionalCheckFailed";
      return jsonResponse(409, {
        error: duplicate
          ? "Ya postulaste a esta vacante"
          : "No se pudo completar la postulación (límite de postulantes o conflicto concurrente). Inténtalo de nuevo.",
      });
    }
    return serverErrorResponse(error);
  }
};
