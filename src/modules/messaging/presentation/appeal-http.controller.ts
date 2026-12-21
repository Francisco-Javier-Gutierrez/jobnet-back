import type { APIGatewayProxyHandler } from "aws-lambda";
import { serverErrorResponse } from "../../../shared/http";
import { getFreshEnv } from "../../../config/env";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { logger } from "../../../shared/logging";
import { extractAuthContext } from "../../../utils/authHelper";
import { chatService } from "../application/chat.service";
import type { WsEventContext } from "../application/ws-broadcaster";

interface AppealBody {
  companyId?: string;
  senderId?: string;
  text?: string;
  attachmentUrl?: string;
  attachmentType?: string;
  attachmentName?: string;
  messageId?: string;
}

const log = logger.child({ module: "messaging.appeal-http" });
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const getAppealMessages: APIGatewayProxyHandler = async (event) => {
  const appealId = event.pathParameters?.id || event.pathParameters?.appealId;
  if (!appealId) {
    return jsonResponse(400, { error: "Missing path parameter 'id'" });
  }

  const auth = await extractAuthContext(event);
  const isTestMode = getFreshEnv().isTest;
  if (!auth.isAuthenticated && !isTestMode) {
    return jsonResponse(401, {
      error: "Unauthorized: Token requerido para consultar apelación",
    });
  }
  if (!isTestMode && !auth.isAdmin && !auth.isModerator) {
    const canAccess = await chatService
      .canAccessAppealThread(appealId, auth.userId)
      .catch(() => false);
    if (!canAccess) {
      return jsonResponse(403, {
        error: "Forbidden: No autorizado para consultar este canal de apelación",
      });
    }
  }

  try {
    const messages = await chatService.listAppealMessages(appealId);
    return jsonResponse(200, messages);
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const sendAppealMessageHttp: APIGatewayProxyHandler = async (event) => {
  const appealId = event.pathParameters?.id || event.pathParameters?.appealId;
  if (!appealId) {
    return jsonResponse(400, { error: "Missing parameter 'id'" });
  }

  try {
    const auth = await extractAuthContext(event);
    const freshEnv = getFreshEnv();
    const isTestMode = freshEnv.isTest;
    const isOffline = freshEnv.isOffline;
    const legacyFallback = isTestMode || isOffline;

    const parseRes = parseJsonBody<AppealBody>(event.body);
    if (!parseRes.success) return jsonResponse(400, { error: "Invalid JSON body" });
    const body = parseRes.data;
    const companyId = str(body.companyId);
    const text = str(body.text);
    const attachmentUrl = str(body.attachmentUrl);

    if ((!auth.isAuthenticated || !auth.userId) && !legacyFallback) {
      return jsonResponse(401, { error: "Unauthorized: Token requerido" });
    }

    if (!companyId) {
      return jsonResponse(400, { error: "Missing parameter 'companyId' in body" });
    }

    const senderId =
      auth.userId ||
      (legacyFallback
        ? str(body.senderId) || event.requestContext?.authorizer?.principalId || "MODERATOR"
        : "");

    const isPrivileged = auth.isAdmin || auth.isModerator || legacyFallback;
    const isCompany = senderId === companyId;
    if (!isCompany && !isPrivileged) {
      return jsonResponse(403, {
        error: "Forbidden: No autorizado para enviar mensajes en este canal de apelación",
      });
    }

    if (!text && !attachmentUrl) {
      return jsonResponse(400, { error: "Missing text or attachment" });
    }

    const result = await chatService.sendAppealMessage({
      appealId,
      companyId,
      senderId,
      isModerator: isPrivileged,
      text,
      attachmentUrl: attachmentUrl || undefined,
      attachmentType: body.attachmentType,
      attachmentName: body.attachmentName,
      clientMessageId: body.messageId,
      transport: "http",
      skipClosedCheck: isTestMode,
      event: event as unknown as WsEventContext,
    });

    if (result.outcome === "closed") {
      return jsonResponse(403, { error: result.error });
    }
    if (result.outcome === "forbidden") {
      return jsonResponse(403, { error: result.error });
    }
    if (result.outcome === "duplicate") {
      return jsonResponse(200, {
        success: true,
        duplicate: true,
        message: result.item,
      });
    }
    return jsonResponse(200, { success: true, message: result.item });
  } catch (error: unknown) {
    log.error("Error sending appeal message via HTTP", { error: errorMessage(error) });
    return jsonResponse(500, { error: "Error interno del servidor" });
  }
};
