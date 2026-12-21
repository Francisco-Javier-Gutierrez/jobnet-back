/** Messaging domain: 1:1 job chat, appeal threads, support tickets and WebSocket connections. */

export interface AttachmentFields {
  attachmentUrl?: string;
  attachmentType?: string;
  attachmentName?: string;
  attachmentKey?: string;
}

export interface ChatMessage extends AttachmentFields {
  jobId: string;
  candidateId: string;
  messageId: string;
  senderId: string;
  text: string;
  createdAt: string;
}

export interface AppealMessage extends AttachmentFields {
  appealId: string;
  messageId: string;
  companyId: string;
  senderId: string;
  text: string;
  createdAt: string;
  isSystemNotice?: boolean;
}

export interface SupportAttachment {
  url: string;
  name?: string;
  type?: string;
}

export interface SupportMessage extends AttachmentFields {
  ticketId: string;
  messageId: string;
  senderId: string;
  senderName: string;
  senderRole: string;
  text: string;
  attachments: SupportAttachment[];
  createdAt: string;
}

export enum SupportTicketStatus {
  OPEN = "ABIERTO",
  IN_PROGRESS = "EN_ATENCION",
  RESOLVED = "RESUELTO",
  CLOSED = "CERRADO",
  BLOCKED = "BLOQUEADO",
}

export interface SupportTicket {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  userRole: string;
  subject: string;
  category: string;
  description: string;
  status: string;
  assignedModeratorId?: string;
  assignedModeratorName?: string;
  assignedAt?: string;
  createdAt: string;
  updatedAt: string;
  lastMessage?: string;
  lastMessageAt?: string;
  lastSenderRole?: string;
  lastSenderId?: string;
  chatBlocked?: boolean;
}

export interface WsConnection {
  connectionId: string;
  userId: string;
  role?: string;
  createdAt: string;
  isModerator?: boolean;
}
