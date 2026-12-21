import type { APIGatewayProxyHandler } from "aws-lambda";
import { serverErrorResponse } from "../../../shared/http";
import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { z } from "zod";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { getS3Client } from "../../../infrastructure/aws/s3.client";
import { getSesClient } from "../../../infrastructure/aws/ses.client";
import { Keys } from "../../../shared/db/keys";
import { fail, jsonResponse, ok, parseJsonBody } from "../../../shared/http";
import { extractAuthContext } from "../../../utils/authHelper";
import { sendStyledJobNetEmail } from "../../../utils/emailTemplate";
import {
  buildUploadObjectKey,
  canReadStoredUpload,
  extractUploadKeyFromUrl,
  isParticipantUploadFolder,
  validateStoredUploadKey,
  validateUploadRequest,
} from "../application/upload-policy";
import { UploadAccessService } from "../application/upload-access.service";

const env = getEnv();
const docClient = getDocumentClient();
const uploadAccessService = new UploadAccessService({
  client: docClient,
  tableName: env.dynamodbTable,
});

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * An organization may only access a candidate's resume when the candidate has
 * applied to a vacancy owned by that organization.
 */
const organizationHasApplicantRelationship = async (
  organizationId: string,
  candidateId: string,
): Promise<boolean> => {
  try {
    const apps = await docClient.send(
      new QueryCommand({
        TableName: env.dynamodbTable,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
        ExpressionAttributeValues: {
          ":pk": Keys.user(candidateId).PK,
          ":prefix": "APP#",
        },
        Limit: 50,
      }),
    );
    for (const app of apps.Items ?? []) {
      const jobId = str(app.SK).slice("APP#".length);
      if (!jobId) continue;
      const vacancy = await docClient.send(
        new GetCommand({ TableName: env.dynamodbTable, Key: Keys.vacancy(jobId) }),
      );
      const ownerId = str(vacancy.Item?.empresaUuid) || str(vacancy.Item?.companyId);
      if (ownerId && ownerId === organizationId) return true;
    }
  } catch {
    // Fail closed on lookup errors.
  }
  return false;
};

const notificationEmailSchema = z.object({
  to: z.string().trim().email("Correo destinatario inválido."),
  subject: z.string().trim().max(200).optional(),
  message: z.string().trim().min(1, "El mensaje es requerido.").max(10000),
});

export const getUploadPresignedUrl: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!auth.isAuthenticated || !auth.userId) {
      return fail(401, "UNAUTHORIZED", "No autenticado. Token requerido para subir archivos.");
    }

    const query = event.queryStringParameters ?? {};
    const validation = validateUploadRequest({
      folder: query.folder || "general",
      filename: query.filename || "file",
      contentType: query.contentType,
      sizeParam: query.size,
    });
    if (!validation.ok) {
      return fail(400, "VALIDATION_ERROR", validation.error);
    }

    const key = buildUploadObjectKey(validation.folder, auth.userId, validation.filename);
    const command = new PutObjectCommand({
      Bucket: env.s3UploadBucket,
      Key: key,
      ContentType: validation.contentType,
      ContentLength: validation.size,
    });
    const url = await getSignedUrl(getS3Client(), command, { expiresIn: 3600 });
    const publicUrl = `https://${env.s3UploadBucket}.s3.${env.awsRegion}.amazonaws.com/${key}`;
    return ok({ url, key, publicUrl });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const sendNotificationEmail: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!auth.isAuthenticated || !auth.userId) {
      return fail(401, "UNAUTHORIZED", "No autenticado.");
    }
    if (!auth.isAdmin) {
      return fail(
        403,
        "FORBIDDEN",
        "Acceso denegado: envío de correos exclusivo para Administradores.",
      );
    }

    const parsed = parseJsonBody<Record<string, unknown>>(event.body);
    if (!parsed.success) return parsed.response;
    const validation = notificationEmailSchema.safeParse(parsed.data);
    if (!validation.success) {
      return jsonResponse(400, {
        error: "Datos de correo inválidos.",
        details: validation.error.issues.map((issue) => ({
          field: issue.path.join(".") || "root",
          message: issue.message,
        })),
      });
    }

    const { to, subject, message } = validation.data;
    await sendStyledJobNetEmail({
      to,
      subject: subject || "Notificación de JobNet",
      client: getSesClient(),
      templateOptions: {
        title: subject || "Notificación Oficial de JobNet",
        badgeText: "Aviso JobNet",
        badgeType: "info",
        paragraphs: [message],
        cta: {
          text: "Ingresar a JobNet",
          url: "https://dsty3j5u0b31g.cloudfront.net",
        },
      },
    });
    return ok({ success: true });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const getViewPresignedUrl: APIGatewayProxyHandler = async (event) => {
  try {
    const query = event.queryStringParameters ?? {};
    const key = query.key || extractUploadKeyFromUrl(query.url);

    const auth = await extractAuthContext(event);
    if (!auth.isAuthenticated || !auth.userId) {
      return fail(
        401,
        "UNAUTHORIZED",
        "No autenticado. Token requerido para ver o descargar archivos.",
      );
    }
    if (!key) {
      return fail(400, "VALIDATION_ERROR", "El parámetro 'key' o 'url' es requerido.");
    }

    const keyValidation = validateStoredUploadKey(key);
    if (!keyValidation.ok) {
      return fail(403, "FORBIDDEN", "Acceso no autorizado a la clave solicitada.");
    }
    const allowedByPolicy = canReadStoredUpload(keyValidation.folder, keyValidation.ownerId, {
      userId: auth.userId,
      role: auth.role,
      isAdmin: auth.isAdmin,
      isModerator: auth.isModerator,
    });
    let allowedByRelationship = false;
    if (!allowedByPolicy) {
      if (
        keyValidation.folder === "resumes" &&
        (auth.role || "").toUpperCase() === "ORGANIZACION"
      ) {
        allowedByRelationship = await organizationHasApplicantRelationship(
          auth.userId,
          keyValidation.ownerId,
        );
      } else if (isParticipantUploadFolder(keyValidation.folder)) {
        allowedByRelationship =
          (await uploadAccessService.hasAccess(key, auth.userId)) ||
          (await uploadAccessService.verifyLegacyAccess(key, keyValidation.folder, {
            userId: auth.userId,
            email: auth.email,
          }));
      }
    }
    if (!allowedByPolicy && !allowedByRelationship) {
      return fail(403, "FORBIDDEN", "Acceso no autorizado a la clave solicitada.");
    }

    const command = new GetObjectCommand({ Bucket: env.s3UploadBucket, Key: key });
    const url = await getSignedUrl(getS3Client(), command, { expiresIn: 3600 });
    return ok({ url, key, expiresIn: 3600 });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};
