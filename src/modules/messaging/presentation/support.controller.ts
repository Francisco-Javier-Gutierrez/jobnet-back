import type { APIGatewayProxyHandler } from "aws-lambda";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { logger } from "../../../shared/logging";
import { extractAuthContext, isPrivilegedAuth } from "../../../utils/authHelper";
import { supportTicketService } from "../application/support-ticket.service";
import type { WsEventContext } from "../application/ws-broadcaster";

type DynamoRecord = Record<string, unknown>;

interface SupportBody {
  subject?: unknown;
  category?: unknown;
  description?: unknown;
  attachments?: unknown;
  userName?: unknown;
  name?: unknown;
  text?: unknown;
  message?: unknown;
  content?: unknown;
  senderName?: unknown;
  action?: unknown;
  blocked?: unknown;
  reason?: unknown;
  moderatorName?: unknown;
  resolutionNotes?: unknown;
  notes?: unknown;
}

const log = logger.child({ module: "messaging.support-controller" });
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const readHeader = (
  event: Parameters<APIGatewayProxyHandler>[0],
  lowerKey: string,
  upperKey: string,
): string => {
  const headers = event.headers as Record<string, string | undefined> | undefined;
  return str(headers?.[lowerKey]) || str(headers?.[upperKey]);
};

const callerNameFromEvent = (
  event: Parameters<APIGatewayProxyHandler>[0],
  body: SupportBody,
  fallback: string,
): string => {
  const explicit =
    str(body.senderName) ||
    str(body.userName) ||
    str(body.name) ||
    readHeader(event, "x-user-name", "X-User-Name");
  if (explicit) return explicit;
  const authEmail = readHeader(event, "x-user-email", "X-User-Email");
  if (authEmail && authEmail.includes("@")) return authEmail.split("@")[0];
  return fallback;
};

export const createSupportTicket: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!auth.isAuthenticated || !auth.userId) {
      return jsonResponse(401, {
        error: "No autorizado. Inicie sesión para reportar un problema.",
      });
    }

    const parseResult = parseJsonBody<SupportBody>(event.body);
    if (!parseResult.success) return parseResult.response;
    const body = parseResult.data;
    const subject = str(body.subject);
    const description = str(body.description);

    if (subject.trim().length < 3 || subject.trim().length > 200) {
      return jsonResponse(400, {
        error: "El asunto es requerido (entre 3 y 200 caracteres).",
      });
    }
    if (description.trim().length < 5 || description.trim().length > 5000) {
      return jsonResponse(400, {
        error: "La descripción es requerida (entre 5 y 5000 caracteres).",
      });
    }

    const callerRole = (str(auth.role) || "CANDIDATO").toUpperCase();
    const callerEmail = str(auth.email) || "usuario@jobnet.com";
    const callerName = callerNameFromEvent(event, body, "Usuario");
    const rawCategory = str(body.category);
    const validCategory = ["FALLO_TECNICO", "DUDA_GENERAL", "PROBLEMA_CUENTA", "OTRO"].includes(
      rawCategory,
    )
      ? rawCategory
      : "FALLO_TECNICO";
    const cleanAttachments = Array.isArray(body.attachments)
      ? body.attachments.filter(
          (entry): entry is DynamoRecord =>
            typeof entry === "object" &&
            entry !== null &&
            typeof (entry as DynamoRecord).url === "string",
        )
      : [];

    const result = await supportTicketService.createTicket({
      userId: auth.userId,
      userEmail: callerEmail,
      userName: callerName,
      userRole: callerRole,
      subject: subject.trim(),
      category: validCategory,
      description: description.trim(),
      attachments: cleanAttachments,
      event: event as unknown as WsEventContext,
    });

    return jsonResponse(201, {
      message: "Ticket de soporte creado exitosamente",
      ticket: result.ticket,
    });
  } catch (error: unknown) {
    log.error("Error creating support ticket", { error: errorMessage(error) });
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const getMySupportTickets: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!auth.isAuthenticated || !auth.userId) {
      return jsonResponse(401, { error: "No autorizado" });
    }

    const userEmail = str(auth.email) || readHeader(event, "x-user-email", "X-User-Email");
    const tickets = await supportTicketService.listMine(auth.userId, userEmail);
    return jsonResponse(200, tickets);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const getAllSupportTickets: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!auth.isAuthenticated) {
      return jsonResponse(401, { error: "No autorizado" });
    }
    if (!isPrivilegedAuth(auth)) {
      return jsonResponse(403, {
        error: "Acceso denegado: Consulta de soporte exclusiva para Moderadores y Administradores.",
      });
    }
    const tickets = await supportTicketService.listAll();
    return jsonResponse(200, tickets);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const getSupportTicketMessages: APIGatewayProxyHandler = async (event) => {
  try {
    const ticketId = event.pathParameters?.ticketId;
    if (!ticketId) {
      return jsonResponse(400, { error: "Parámetro ticketId es requerido" });
    }

    const auth = await extractAuthContext(event);
    const isPrivileged = isPrivilegedAuth(auth);
    const ticket = await supportTicketService.getTicket(ticketId);
    if (!ticket) {
      return jsonResponse(404, { error: "Ticket de soporte no encontrado" });
    }

    const isOwner =
      auth.userId === ticket.userId ||
      (Boolean(auth.email) && auth.email === str(ticket.userEmail));
    if (!isPrivileged && !isOwner) {
      return jsonResponse(403, {
        error: "No tienes permiso para ver los mensajes de este ticket.",
      });
    }

    const messages = await supportTicketService.listMessages(ticketId);
    return jsonResponse(200, { ticket, messages });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const sendSupportTicketMessage: APIGatewayProxyHandler = async (event) => {
  try {
    const ticketId = event.pathParameters?.ticketId;
    if (!ticketId) {
      return jsonResponse(400, { error: "Parámetro ticketId es requerido" });
    }

    const auth = await extractAuthContext(event);
    if (!auth.isAuthenticated || !auth.userId) {
      return jsonResponse(401, { error: "No autorizado" });
    }

    const parseResult = parseJsonBody<SupportBody>(event.body);
    if (!parseResult.success) return parseResult.response;
    const body = parseResult.data;
    const text = (str(body.text) || str(body.message) || str(body.content)).trim();
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    if (!text && attachments.length === 0) {
      return jsonResponse(400, { error: "El mensaje no puede estar vacío" });
    }
    if (text.length > 5000) {
      return jsonResponse(400, { error: "El mensaje excede el límite de 5000 caracteres." });
    }

    const callerName = callerNameFromEvent(event, body, "Moderador");
    const senderRole = auth.isAdmin ? "ADMIN" : auth.isModerator ? "MODERATOR" : "USER";

    const result = await supportTicketService.sendMessage({
      ticketId,
      senderId: auth.userId,
      senderRole,
      senderName: callerName,
      text,
      attachments,
      event: event as unknown as WsEventContext,
    });

    if (result.outcome === "not_found") {
      return jsonResponse(404, { error: "Ticket de soporte no encontrado" });
    }
    if (result.outcome === "forbidden") {
      return jsonResponse(403, { error: result.error, ...(result.details ?? {}) });
    }

    return jsonResponse(201, {
      status: "ok",
      message: result.item,
      msg: result.item,
      assignedModeratorId: result.ticket.assignedModeratorId ?? null,
      assignedModeratorName: result.ticket.assignedModeratorName ?? null,
    });
  } catch (error: unknown) {
    log.error("Error sending support ticket message", { error: errorMessage(error) });
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const claimSupportTicket: APIGatewayProxyHandler = async (event) => {
  try {
    const ticketId = event.pathParameters?.ticketId;
    if (!ticketId) {
      return jsonResponse(400, { error: "Parámetro ticketId es requerido" });
    }

    const auth = await extractAuthContext(event);
    if (!isPrivilegedAuth(auth) || !auth.userId) {
      return jsonResponse(403, {
        error: "Acceso exclusivo para Moderadores y Administradores.",
      });
    }

    const parseResult = parseJsonBody<SupportBody>(event.body);
    const body = parseResult.success ? parseResult.data : {};
    const action = body.action === "release" ? "release" : "claim";
    const callerName = callerNameFromEvent(event, body, "Moderador");

    const result = await supportTicketService.claimTicket({
      ticketId,
      action,
      callerId: auth.userId,
      callerName,
      isAdmin: auth.isAdmin,
      event: event as unknown as WsEventContext,
    });

    if (result.outcome === "not_found") {
      return jsonResponse(404, { error: "Ticket de soporte no encontrado" });
    }
    if (result.outcome === "conflict") {
      return jsonResponse(409, { error: result.error, ...(result.details ?? {}) });
    }
    if (result.outcome === "forbidden") {
      return jsonResponse(403, { error: result.error });
    }
    if (result.action === "claim") {
      return jsonResponse(200, {
        message: "Ticket asignado exitosamente",
        assignedModeratorId: result.assignedModeratorId,
        assignedModeratorName: result.assignedModeratorName,
        status: result.status,
      });
    }
    return jsonResponse(200, {
      message: "Ticket liberado para que otro moderador lo atienda",
      status: result.status,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const blockSupportTicket: APIGatewayProxyHandler = async (event) => {
  try {
    const ticketId = event.pathParameters?.ticketId;
    if (!ticketId) {
      return jsonResponse(400, { error: "Parámetro ticketId es requerido" });
    }

    const auth = await extractAuthContext(event);
    if (!isPrivilegedAuth(auth) || !auth.userId) {
      return jsonResponse(403, {
        error: "Acceso exclusivo para Moderadores y Administradores.",
      });
    }

    const parseResult = parseJsonBody<SupportBody>(event.body);
    const body = parseResult.success ? parseResult.data : {};
    const blocked = body.blocked !== false;
    const reason = str(body.reason).trim();
    const explicitName =
      str(body.moderatorName) ||
      str(body.senderName) ||
      readHeader(event, "x-user-name", "X-User-Name");

    const result = await supportTicketService.blockTicket({
      ticketId,
      callerId: auth.userId,
      isAdmin: auth.isAdmin,
      blocked,
      reason,
      callerName: explicitName,
      event: event as unknown as WsEventContext,
    });

    if (result.outcome === "not_found") {
      return jsonResponse(404, { error: "Ticket de soporte no encontrado" });
    }
    if (result.outcome === "conflict") {
      return jsonResponse(409, { error: result.error });
    }
    if (result.outcome === "forbidden") {
      return jsonResponse(403, { error: result.error });
    }

    return jsonResponse(200, {
      message: result.blocked
        ? "Conversación bloqueada (solo lectura) exitosamente."
        : "Conversación desbloqueada exitosamente.",
      ticketId: result.ticketId,
      chatBlocked: result.blocked,
      blockedReason: result.blockedReason,
      systemMessage: result.systemMessage,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const resolveSupportTicket: APIGatewayProxyHandler = async (event) => {
  try {
    const ticketId = event.pathParameters?.ticketId;
    if (!ticketId) {
      return jsonResponse(400, { error: "Parámetro ticketId es requerido" });
    }

    const auth = await extractAuthContext(event);
    if (!isPrivilegedAuth(auth) || !auth.userId) {
      return jsonResponse(403, {
        error: "Acceso exclusivo para Moderadores y Administradores.",
      });
    }

    const parseResult = parseJsonBody<SupportBody>(event.body);
    const body = parseResult.success ? parseResult.data : {};
    const notes =
      str(body.resolutionNotes) ||
      str(body.notes) ||
      str(body.message) ||
      "Problema resuelto satisfactoriamente por soporte.";

    const result = await supportTicketService.resolveTicket({
      ticketId,
      callerId: auth.userId,
      isAdmin: auth.isAdmin,
      notes,
      event: event as unknown as WsEventContext,
    });

    if (result.outcome === "not_found") {
      return jsonResponse(404, { error: "Ticket de soporte no encontrado" });
    }
    if (result.outcome === "conflict") {
      return jsonResponse(409, { error: result.error });
    }
    if (result.outcome === "forbidden") {
      return jsonResponse(403, { error: result.error });
    }

    return jsonResponse(200, {
      message: "Ticket de soporte resuelto exitosamente",
      status: "RESUELTO",
      resolutionNotes: result.notes,
      resolutionMessage: result.resolutionMessage,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
