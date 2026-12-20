import type { APIGatewayProxyHandler } from "aws-lambda";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { z } from "zod";
import { getEnv } from "../../../config/env";
import { getS3Client } from "../../../infrastructure/aws/s3.client";
import { getSesClient } from "../../../infrastructure/aws/ses.client";
import { fail, jsonResponse, ok, parseJsonBody } from "../../../shared/http";
import { extractAuthContext } from "../../../utils/authHelper";
import { sendStyledJobNetEmail } from "../../../utils/emailTemplate";
import {
  buildUploadObjectKey,
  canReadStoredUpload,
  extractUploadKeyFromUrl,
  validateStoredUploadKey,
  validateUploadRequest,
} from "../application/upload-policy";

const env = getEnv();

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Internal Server Error";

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
    return jsonResponse(500, { error: errorMessage(error) });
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
    return jsonResponse(500, { error: errorMessage(error) });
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
    const allowed = canReadStoredUpload(keyValidation.folder, keyValidation.ownerId, {
      userId: auth.userId,
      role: auth.role,
      isAdmin: auth.isAdmin,
      isModerator: auth.isModerator,
    });
    if (!allowed) {
      return fail(403, "FORBIDDEN", "Acceso no autorizado a la clave solicitada.");
    }

    const command = new GetObjectCommand({ Bucket: env.s3UploadBucket, Key: key });
    const url = await getSignedUrl(getS3Client(), command, { expiresIn: 3600 });
    return ok({ url, key, expiresIn: 3600 });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
