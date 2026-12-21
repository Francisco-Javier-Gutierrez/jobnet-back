import { parseJsonBody } from "../../../shared/http";
import { Keys } from "../../../shared/db/keys";
import { logger } from "../../../shared/logging";
import { chatService } from "../application/chat.service";
import { WsConnectionRepository } from "../infrastructure/ws-connection.repository";
import type { WsEvent, WsResponse } from "./ws-event";

interface WsMessageBody {
  jobId?: string;
  candidateId?: string;
  appealId?: string;
  appealCompanyId?: string;
  ticketId?: string;
  supportTicketId?: string;
  text?: string;
  senderId?: string;
  senderName?: string;
  attachmentUrl?: string;
  attachmentType?: string;
  attachmentName?: string;
  attachmentKey?: string;
  attachments?: unknown[];
  messageId?: string;
}

const log = logger.child({ module: "messaging.ws-controller" });
const connections = new WsConnectionRepository();
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const wsJson = (statusCode: number, payload: unknown): WsResponse => ({
  statusCode,
  body: JSON.stringify(payload),
});

/**
 * Resolves the sender identity for `sendMessage`.
 * API Gateway only invokes the REQUEST authorizer on `$connect`, so subsequent
 * route events do not carry `requestContext.authorizer` in production. In that
 * case we recover the identity persisted at `$connect` from the connection record.
 */
async function resolveSenderIdentity(
  event: WsEvent,
  connectionId: string | undefined,
): Promise<{ senderId: string; senderRole: string }> {
  const authorizer = event.requestContext?.authorizer;
  let senderId =
    authorizer?.principalId || authorizer?.lambda?.principalId || authorizer?.sub || "";
  let senderRole = str(authorizer?.role || authorizer?.lambda?.role).toUpperCase();

  if (!senderId) {
    if (!connectionId) return { senderId: "", senderRole: "" };
    const connection = await connections.get<Record<string, unknown>>(
      Keys.wsConnection(connectionId),
    );
    if (!connection) return { senderId: "", senderRole: "" };
    senderId = str(connection.userId);
    senderRole = (
      str(connection.role) || (connection.isModerator === true ? "MODERATOR" : "")
    ).toUpperCase();
  }
  return { senderId, senderRole };
}

export async function sendMessage(event: WsEvent): Promise<WsResponse> {
  const connectionId = event.requestContext?.connectionId;

  try {
    const { senderId, senderRole } = await resolveSenderIdentity(event, connectionId);
    if (!senderId) {
      return wsJson(401, { error: "Unauthorized: conexión WebSocket no autenticada" });
    }
    const parsed = parseJsonBody<WsMessageBody>(event.body);
    if (!parsed.success) return { statusCode: 400, body: "Invalid JSON body" };
    const body = parsed.data;
    const text = str(body.text);
    const attachmentUrl = str(body.attachmentUrl);

    if (body.appealId && body.appealCompanyId) {
      if (!text && !attachmentUrl) {
        return { statusCode: 400, body: "Missing text or attachment parameter for appeal message" };
      }
      const isModerator =
        senderRole === "ADMIN" || senderRole === "MODERATOR" || senderRole === "MODERADOR";
      const result = await chatService.sendAppealMessage({
        appealId: body.appealId,
        companyId: body.appealCompanyId,
        senderId,
        isModerator,
        text,
        attachmentUrl: attachmentUrl || undefined,
        attachmentType: body.attachmentType,
        attachmentName: body.attachmentName,
        attachmentKey: body.attachmentKey,
        clientMessageId: body.messageId,
        connectionId,
        transport: "ws",
        skipClosedCheck: false,
        event,
      });

      if (result.outcome === "closed" || result.outcome === "forbidden") {
        return { statusCode: 403, body: result.error };
      }
      if (result.outcome === "duplicate") {
        return wsJson(200, {
          message: "Duplicate message skipped",
          duplicate: true,
          item: result.item,
        });
      }
      return wsJson(200, { message: "Appeal message sent", item: result.item });
    }

    const activeTicketId = body.ticketId || body.supportTicketId;
    if (activeTicketId) {
      const hasAttachments = Array.isArray(body.attachments) && body.attachments.length > 0;
      if (!text && !attachmentUrl && !hasAttachments) {
        return {
          statusCode: 400,
          body: "Missing text or attachments parameter for support message",
        };
      }
      const result = await chatService.sendSupportMessage({
        ticketId: activeTicketId,
        senderId,
        senderRole,
        senderName: body.senderName,
        text,
        attachmentUrl: attachmentUrl || undefined,
        attachmentName: body.attachmentName,
        attachments: body.attachments,
        clientMessageId: body.messageId,
        connectionId,
        event,
      });
      if (result.outcome === "not_found") {
        return { statusCode: 404, body: "Support ticket not found" };
      }
      if (result.outcome === "forbidden") {
        return wsJson(403, { error: result.error });
      }
      return wsJson(200, { message: "Support message sent", item: result.item });
    }

    if (!body.jobId || !body.candidateId || (!text && !attachmentUrl)) {
      return {
        statusCode: 400,
        body: "Missing jobId, candidateId, text or attachment parameters",
      };
    }

    const result = await chatService.sendApplicationMessage({
      jobId: body.jobId,
      candidateId: body.candidateId,
      senderId,
      text,
      attachmentUrl: attachmentUrl || undefined,
      attachmentType: body.attachmentType,
      attachmentName: body.attachmentName,
      attachmentKey: body.attachmentKey,
      clientMessageId: body.messageId,
      connectionId,
      transport: "ws",
      requireVacancy: true,
      skipPrechecks: false,
      allowModerator: false,
      event,
    });

    if (result.outcome === "vacancy_not_found") {
      return { statusCode: 404, body: "Vacancy not found" };
    }
    if (result.outcome === "forbidden" || result.outcome === "application_closed") {
      return { statusCode: 403, body: result.error };
    }
    if (result.outcome === "duplicate") {
      return wsJson(200, {
        message: "Duplicate message skipped",
        duplicate: true,
        item: result.item,
      });
    }
    return wsJson(200, { success: true, message: result.item });
  } catch (error: unknown) {
    log.error("Error sending WebSocket message", { error: errorMessage(error) });
    return { statusCode: 500, body: "Internal error" };
  }
}
