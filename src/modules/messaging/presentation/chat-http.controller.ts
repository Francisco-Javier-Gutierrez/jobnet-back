import type { APIGatewayProxyHandler } from "aws-lambda";
import { serverErrorResponse } from "../../../shared/http";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { getFreshEnv, isOfflineLocalRuntime, isTestRuntime } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { logger } from "../../../shared/logging";
import { extractAuthContext } from "../../../utils/authHelper";
import { chatService } from "../application/chat.service";

type DynamoRecord = Record<string, unknown>;

interface SendChatBody {
  senderId?: string;
  text?: string;
  attachmentUrl?: string;
  attachmentType?: string;
  attachmentName?: string;
  attachmentKey?: string;
  messageId?: string;
}

const env = getFreshEnv();
const docClient = getDocumentClient();
const log = logger.child({ module: "messaging.chat-http" });
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const getChatMessages: APIGatewayProxyHandler = async (event) => {
  const jobId = event.pathParameters?.jobId;
  const candidateId = event.pathParameters?.candidateId;

  if (!jobId || !candidateId) {
    return jsonResponse(400, { error: "Missing parameters 'jobId' or 'candidateId'" });
  }

  const auth = await extractAuthContext(event);
  const isTestMode = isTestRuntime();

  if (!auth.isAuthenticated && !isTestMode) {
    return jsonResponse(401, {
      error: "Unauthorized: Token de autenticación requerido",
    });
  }

  const callerId = auth.userId || (isTestMode ? candidateId : "");
  const isPrivileged = auth.isModerator || isTestMode;

  if (callerId !== candidateId && !isPrivileged) {
    try {
      const jobResult = await docClient.send(
        new GetCommand({
          TableName: env.dynamodbTable,
          Key: Keys.vacancy(jobId),
        }),
      );
      const job = (jobResult.Item ?? null) as DynamoRecord | null;
      if (!job || job.empresaUuid !== callerId) {
        return jsonResponse(403, {
          error: "Forbidden: No tienes permiso para ver los mensajes de esta conversación.",
        });
      }
    } catch {
      return jsonResponse(403, {
        error: "Forbidden: Error validando permisos de acceso.",
      });
    }
  }

  try {
    const messages = await chatService.listApplicationMessages(jobId, candidateId);
    return jsonResponse(200, messages);
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const sendChatMessageHttp: APIGatewayProxyHandler = async (event) => {
  const jobId = event.pathParameters?.jobId;
  const candidateId = event.pathParameters?.candidateId;

  if (!jobId || !candidateId) {
    return jsonResponse(400, { error: "Missing path parameters 'jobId' or 'candidateId'" });
  }

  const parseRes = parseJsonBody<SendChatBody>(event.body);
  if (!parseRes.success) return jsonResponse(400, { error: "Invalid JSON body" });
  const body = parseRes.data;

  const auth = await extractAuthContext(event);
  const legacyTestFallback = isTestRuntime() || isOfflineLocalRuntime();

  if ((!auth.isAuthenticated || !auth.userId) && !legacyTestFallback) {
    return jsonResponse(401, { error: "Unauthorized: Token requerido" });
  }

  const senderId =
    auth.isAuthenticated && auth.userId
      ? auth.userId
      : legacyTestFallback
        ? str(body.senderId)
        : "";

  if (!senderId) {
    return jsonResponse(400, { error: "Missing 'senderId' in request body" });
  }

  const text = str(body.text);
  const attachmentUrl = str(body.attachmentUrl);
  if (!text && !attachmentUrl) {
    return jsonResponse(400, { error: "Missing 'text' or 'attachmentUrl' in request body" });
  }

  try {
    const result = await chatService.sendApplicationMessage({
      jobId,
      candidateId,
      senderId,
      text,
      attachmentUrl: attachmentUrl || undefined,
      attachmentType: body.attachmentType,
      attachmentName: body.attachmentName,
      attachmentKey: body.attachmentKey,
      clientMessageId: body.messageId,
      transport: "http",
      skipPrechecks: legacyTestFallback,
      requireVacancy: true,
      allowModerator: true,
      isModerator: auth.isModerator,
    });

    if (result.outcome === "forbidden" || result.outcome === "application_closed") {
      return jsonResponse(403, { error: result.error });
    }
    if (result.outcome === "duplicate") {
      return jsonResponse(200, {
        success: true,
        duplicate: true,
        messageId: str(result.item.messageId),
        message: {
          messageId: str(result.item.messageId),
          senderId: str(result.item.senderId),
          text: str(result.item.text),
          attachmentUrl: str(result.item.attachmentUrl) || null,
          attachmentType: str(result.item.attachmentType) || null,
          attachmentName: str(result.item.attachmentName) || null,
          createdAt: str(result.item.createdAt),
        },
      });
    }
    if (result.outcome === "vacancy_not_found") {
      return jsonResponse(404, { error: "Vacancy not found" });
    }
    return jsonResponse(200, {
      success: true,
      messageId: result.messageId,
      message: result.message,
    });
  } catch (error: unknown) {
    log.error("Error sending chat message via HTTP", { error: errorMessage(error) });
    return jsonResponse(500, { error: "Error interno del servidor" });
  }
};
