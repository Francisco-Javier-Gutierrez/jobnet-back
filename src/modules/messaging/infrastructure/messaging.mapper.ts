import { Keys } from "../../../shared/db/keys";
import type {
  AppealMessage,
  ChatMessage,
  SupportAttachment,
  SupportMessage,
  SupportTicket,
} from "../domain/messaging";

type DynamoItem = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const optStr = (value: unknown): string | undefined => (str(value) ? str(value) : undefined);

const idFromSk = (sk: string, fallback = ""): string => {
  const parts = sk.split("#");
  return parts.length >= 3 ? parts[parts.length - 1] : fallback;
};

const createdAtFromSk = (sk: string, fallback = ""): string => {
  const parts = sk.split("#");
  return parts.length >= 2 ? parts[1] : fallback;
};

export function fromChatMessageItem(
  item: DynamoItem,
  jobId: string,
  candidateId: string,
): ChatMessage {
  const sk = str(item.SK);
  return {
    jobId: optStr(item.jobId) || jobId,
    candidateId: optStr(item.candidateId) || candidateId,
    messageId: optStr(item.messageId) || idFromSk(sk),
    senderId: optStr(item.senderId) || "",
    text: optStr(item.text) || optStr(item.message) || "",
    ...(optStr(item.attachmentUrl) ? { attachmentUrl: optStr(item.attachmentUrl) } : {}),
    ...(optStr(item.attachmentType) ? { attachmentType: optStr(item.attachmentType) } : {}),
    ...(optStr(item.attachmentName) ? { attachmentName: optStr(item.attachmentName) } : {}),
    ...(optStr(item.attachmentKey) ? { attachmentKey: optStr(item.attachmentKey) } : {}),
    createdAt: optStr(item.createdAt) || createdAtFromSk(sk),
  };
}

export function toChatMessageItem(message: ChatMessage): DynamoItem {
  return {
    ...Keys.chatMessage(message.jobId, message.candidateId, message.createdAt, message.messageId),
    jobId: message.jobId,
    candidateId: message.candidateId,
    messageId: message.messageId,
    senderId: message.senderId,
    text: message.text,
    ...(message.attachmentUrl ? { attachmentUrl: message.attachmentUrl } : {}),
    ...(message.attachmentType ? { attachmentType: message.attachmentType } : {}),
    ...(message.attachmentName ? { attachmentName: message.attachmentName } : {}),
    ...(message.attachmentKey ? { attachmentKey: message.attachmentKey } : {}),
    createdAt: message.createdAt,
  };
}

export function fromAppealMessageItem(item: DynamoItem, appealId: string): AppealMessage {
  const sk = str(item.SK);
  return {
    appealId: optStr(item.appealId) || appealId,
    messageId: optStr(item.messageId) || idFromSk(sk),
    companyId: optStr(item.companyId) || "",
    senderId: optStr(item.senderId) || "",
    text: optStr(item.text) || optStr(item.message) || "",
    ...(optStr(item.attachmentUrl) ? { attachmentUrl: optStr(item.attachmentUrl) } : {}),
    ...(optStr(item.attachmentType) ? { attachmentType: optStr(item.attachmentType) } : {}),
    ...(optStr(item.attachmentName) ? { attachmentName: optStr(item.attachmentName) } : {}),
    ...(optStr(item.attachmentKey) ? { attachmentKey: optStr(item.attachmentKey) } : {}),
    createdAt: optStr(item.createdAt) || createdAtFromSk(sk),
    ...(item.isSystemNotice === true ? { isSystemNotice: true } : {}),
  };
}

export function toAppealMessageItem(message: AppealMessage): DynamoItem {
  return {
    ...Keys.appealMessage(message.appealId, message.createdAt, message.messageId),
    appealId: message.appealId,
    messageId: message.messageId,
    companyId: message.companyId,
    senderId: message.senderId,
    text: message.text,
    ...(message.attachmentUrl ? { attachmentUrl: message.attachmentUrl } : {}),
    ...(message.attachmentType ? { attachmentType: message.attachmentType } : {}),
    ...(message.attachmentName ? { attachmentName: message.attachmentName } : {}),
    ...(message.attachmentKey ? { attachmentKey: message.attachmentKey } : {}),
    createdAt: message.createdAt,
    ...(message.isSystemNotice ? { isSystemNotice: true } : {}),
  };
}

export function fromSupportTicketItem(item: DynamoItem): SupportTicket {
  return {
    id: optStr(item.id) || optStr(item.ticketId) || "",
    userId: optStr(item.userId) || "",
    userEmail: optStr(item.userEmail) || "",
    userName: optStr(item.userName) || "",
    userRole: optStr(item.userRole) || "CANDIDATO",
    subject: optStr(item.subject) || "",
    category: optStr(item.category) || "FALLO_TECNICO",
    description: optStr(item.description) || "",
    status: optStr(item.status) || "ABIERTO",
    ...(optStr(item.assignedModeratorId)
      ? { assignedModeratorId: optStr(item.assignedModeratorId) }
      : {}),
    ...(optStr(item.assignedModeratorName)
      ? { assignedModeratorName: optStr(item.assignedModeratorName) }
      : {}),
    ...(optStr(item.assignedAt) ? { assignedAt: optStr(item.assignedAt) } : {}),
    createdAt: optStr(item.createdAt) || "",
    updatedAt: optStr(item.updatedAt) || optStr(item.createdAt) || "",
    ...(optStr(item.lastMessage) ? { lastMessage: optStr(item.lastMessage) } : {}),
    ...(optStr(item.lastMessageAt) ? { lastMessageAt: optStr(item.lastMessageAt) } : {}),
    ...(optStr(item.lastSenderRole) ? { lastSenderRole: optStr(item.lastSenderRole) } : {}),
    ...(optStr(item.lastSenderId) ? { lastSenderId: optStr(item.lastSenderId) } : {}),
    ...(item.chatBlocked === true ? { chatBlocked: true } : {}),
  };
}

export function toSupportTicketItem(ticket: SupportTicket): DynamoItem {
  return {
    ...Keys.supportTicket(ticket.id),
    ...Keys.supportTicketIndex(ticket.status, ticket.createdAt),
    id: ticket.id,
    ticketId: ticket.id,
    userId: ticket.userId,
    userEmail: ticket.userEmail,
    userName: ticket.userName,
    userRole: ticket.userRole,
    subject: ticket.subject,
    category: ticket.category,
    description: ticket.description,
    status: ticket.status,
    ...(ticket.assignedModeratorId ? { assignedModeratorId: ticket.assignedModeratorId } : {}),
    ...(ticket.assignedModeratorName
      ? { assignedModeratorName: ticket.assignedModeratorName }
      : {}),
    ...(ticket.assignedAt ? { assignedAt: ticket.assignedAt } : {}),
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    ...(ticket.lastMessage ? { lastMessage: ticket.lastMessage } : {}),
    ...(ticket.lastMessageAt ? { lastMessageAt: ticket.lastMessageAt } : {}),
    ...(ticket.lastSenderRole ? { lastSenderRole: ticket.lastSenderRole } : {}),
    ...(ticket.lastSenderId ? { lastSenderId: ticket.lastSenderId } : {}),
    ...(ticket.chatBlocked ? { chatBlocked: true } : {}),
  };
}

function readAttachments(value: unknown): SupportAttachment[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null,
    )
    .map((entry) => ({
      url: str(entry.url),
      ...(optStr(entry.name) ? { name: optStr(entry.name) } : {}),
      ...(optStr(entry.type) ? { type: optStr(entry.type) } : {}),
    }))
    .filter((entry) => entry.url.length > 0);
}

export function fromSupportMessageItem(item: DynamoItem, ticketId: string): SupportMessage {
  const sk = str(item.SK);
  return {
    ticketId: optStr(item.ticketId) || ticketId,
    messageId: optStr(item.messageId) || idFromSk(sk),
    senderId: optStr(item.senderId) || "",
    senderName: optStr(item.senderName) || "Usuario",
    senderRole: optStr(item.senderRole) || "USER",
    text: optStr(item.text) || optStr(item.message) || "",
    attachments: readAttachments(item.attachments),
    createdAt: optStr(item.createdAt) || createdAtFromSk(sk),
  };
}

export function toSupportMessageItem(message: SupportMessage): DynamoItem {
  return {
    ...Keys.supportMessage(message.ticketId, message.createdAt, message.messageId),
    ticketId: message.ticketId,
    messageId: message.messageId,
    senderId: message.senderId,
    senderName: message.senderName,
    senderRole: message.senderRole,
    text: message.text,
    message: message.text,
    attachments: message.attachments,
    createdAt: message.createdAt,
  };
}
