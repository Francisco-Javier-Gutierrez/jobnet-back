import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { newId } from "../../../shared/ids";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import {
  getSupportConversationLock,
  isSupportTicketClosedStatus,
} from "../../../utils/supportLock";
import { sendPushToUser } from "../../../utils/webPushService";
import { notifyAllModerators } from "../../../utils/moderatorNotifier";
import { webSocketBroadcaster } from "./ws-broadcaster";
import type { WebSocketBroadcaster, WsEventContext } from "./ws-broadcaster";
import { chatService } from "./chat.service";
import type { ChatService } from "./chat.service";
import type { SendSupportMessageInput, SendSupportMessageResult } from "./chat.service";
import {
  UploadAccessService,
  isAttachmentAuthorizedForSender,
} from "../../storage/application/upload-access.service";

type DynamoRecord = Record<string, unknown>;

export interface SupportTicketServiceDeps {
  client: DynamoDBDocumentClient;
  tableName: string;
  broadcaster: WebSocketBroadcaster;
  chat: ChatService;
}

export interface CreateTicketInput {
  userId: string;
  userEmail: string;
  userName: string;
  userRole: string;
  subject: string;
  category: string;
  description: string;
  attachments: unknown[];
  event?: WsEventContext | null;
}

export interface CreateTicketResult {
  ticket: DynamoRecord;
  initialMessage: DynamoRecord;
}

export interface ClaimTicketInput {
  ticketId: string;
  action: "claim" | "release";
  callerId: string;
  callerName: string;
  isAdmin: boolean;
  event?: WsEventContext | null;
}

export type ClaimTicketResult =
  | {
      outcome: "ok";
      action: "claim" | "release";
      assignedModeratorId: string | null;
      assignedModeratorName: string | null;
      status: string;
    }
  | { outcome: "not_found" }
  | { outcome: "conflict"; error: string; details?: DynamoRecord }
  | { outcome: "forbidden"; error: string };

export interface BlockTicketInput {
  ticketId: string;
  callerId: string;
  isAdmin: boolean;
  blocked: boolean;
  reason: string;
  callerName: string;
  event?: WsEventContext | null;
}

export type BlockTicketResult =
  | {
      outcome: "ok";
      ticketId: string;
      blocked: boolean;
      blockedReason: string | null;
      systemMessage: DynamoRecord;
    }
  | { outcome: "not_found" }
  | { outcome: "conflict"; error: string }
  | { outcome: "forbidden"; error: string };

export interface ResolveTicketInput {
  ticketId: string;
  callerId: string;
  isAdmin: boolean;
  notes: string;
  event?: WsEventContext | null;
}

export type ResolveTicketResult =
  | { outcome: "ok"; notes: string; resolutionMessage: DynamoRecord }
  | { outcome: "not_found" }
  | { outcome: "conflict"; error: string }
  | { outcome: "forbidden"; error: string };

const log = logger.child({ module: "messaging.support-ticket" });
const str = (value: unknown): string => (typeof value === "string" ? value : "");

const sortByRecentActivity = (tickets: DynamoRecord[]): DynamoRecord[] =>
  tickets.sort((a, b) => {
    const aDate = new Date(str(a.lastMessageAt) || str(a.createdAt)).getTime();
    const bDate = new Date(str(b.lastMessageAt) || str(b.createdAt)).getTime();
    return bDate - aDate;
  });

/** Support ticket application service: creation, listing, messaging, claiming, blocking and resolution. */
export class SupportTicketService {
  private readonly client: DynamoDBDocumentClient;
  private readonly tableName: string;
  private readonly broadcaster: WebSocketBroadcaster;
  private readonly chat: ChatService;
  private readonly uploadAccess: UploadAccessService;

  constructor(deps: Partial<SupportTicketServiceDeps> = {}) {
    const defaults = getRepositoryDeps();
    this.client = deps.client ?? defaults.client;
    this.tableName = deps.tableName ?? defaults.tableName;
    this.broadcaster = deps.broadcaster ?? webSocketBroadcaster;
    this.chat = deps.chat ?? chatService;
    this.uploadAccess = new UploadAccessService({
      client: this.client,
      tableName: this.tableName,
    });
  }

  async createTicket(input: CreateTicketInput): Promise<CreateTicketResult> {
    const ticketId = `ticket-${Date.now()}-${newId().slice(0, 5)}`;
    const timestamp = nowIso();
    const ticket: DynamoRecord = {
      ...Keys.supportTicket(ticketId),
      ...Keys.supportTicketIndex("ABIERTO", timestamp),
      ticketId,
      id: ticketId,
      userId: input.userId,
      userEmail: input.userEmail,
      userName: input.userName,
      userRole: input.userRole,
      subject: input.subject.trim(),
      category: input.category,
      description: input.description.trim(),
      status: "ABIERTO",
      assignedModeratorId: null,
      assignedModeratorName: null,
      assignedAt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
      lastMessage: input.description.trim(),
      lastMessageAt: timestamp,
      lastSenderRole: "USER",
      lastSenderId: input.userId,
    };

    await this.client.send(new PutCommand({ TableName: this.tableName, Item: ticket }));

    const firstMsgId = newId();
    const initialAttachments = (Array.isArray(input.attachments) ? input.attachments : [])
      .filter(
        (entry): entry is DynamoRecord =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as DynamoRecord).url === "string",
      )
      .map((entry) => ({
        url: str(entry.url),
        name: str(entry.name) || "attachment",
        ...(str(entry.type) ? { type: str(entry.type) } : {}),
      }))
      .filter((entry) => /^https:\/\//i.test(entry.url))
      .filter((entry) => isAttachmentAuthorizedForSender(entry.url, input.userId))
      .slice(0, 10);
    const initialMessage: DynamoRecord = {
      ...Keys.supportMessage(ticketId, timestamp, firstMsgId),
      messageId: firstMsgId,
      ticketId,
      senderId: input.userId,
      senderName: input.userName,
      senderRole: "USER",
      text: input.description.trim(),
      message: input.description.trim(),
      attachments: initialAttachments,
      createdAt: timestamp,
    };
    await this.uploadAccess.grantForMessage({
      senderId: input.userId,
      participantIds: [input.userId],
      attachments: initialAttachments,
    });
    await this.client.send(new PutCommand({ TableName: this.tableName, Item: initialMessage }));

    void notifyAllModerators({
      title: "Nuevo Reporte de Problema ⚠️",
      message: `${input.userName} (${input.userRole}) ha reportado: "${input.subject.trim()}".`,
      type: "NEW_SUPPORT_TICKET",
      url: "/mod/support",
      data: { ticketId, category: input.category },
    }).catch((err: unknown) => {
      log.error("Error notifying moderators about support ticket", {
        ticketId,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    try {
      await this.broadcaster.postToConnections(
        [Keys.moderatorGroupPk(), Keys.user(input.userId).PK],
        {
          type: "SUPPORT_TICKET_CREATED",
          action: "receiveSupportTicketCreated",
          ticket,
        },
        { cleanupConnectionMetadata: false },
        input.event,
      );
    } catch (err: unknown) {
      log.warn("Failed to broadcast support ticket creation", {
        ticketId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return { ticket, initialMessage };
  }

  async listMine(userId: string, userEmail: string): Promise<DynamoRecord[]> {
    const tickets = await this.queryAllTickets();
    return sortByRecentActivity(
      tickets.filter(
        (ticket) =>
          ticket.userId === userId || (Boolean(userEmail) && str(ticket.userEmail) === userEmail),
      ),
    );
  }

  async listAll(): Promise<DynamoRecord[]> {
    return sortByRecentActivity(await this.queryAllTickets());
  }

  private async queryAllTickets(): Promise<DynamoRecord[]> {
    const tickets: DynamoRecord[] = [];
    let lastKey: Record<string, unknown> | undefined;
    let pages = 0;
    do {
      if (pages >= 50) break;
      pages += 1;
      const res = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :gsiPk",
          ExpressionAttributeValues: { ":gsiPk": Prefix.SUPPORT_TICKETS_INDEX },
          ScanIndexForward: false,
          ExclusiveStartKey: lastKey,
        }),
      );
      if (res.Items?.length) tickets.push(...(res.Items as DynamoRecord[]));
      lastKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (lastKey);
    return tickets;
  }

  async getTicket(ticketId: string): Promise<DynamoRecord | null> {
    const res = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: Keys.supportTicket(ticketId) }),
    );
    return (res.Item as DynamoRecord | undefined) ?? null;
  }

  async listMessages(ticketId: string): Promise<DynamoRecord[]> {
    const res = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
        ExpressionAttributeValues: {
          ":pk": Keys.supportTicket(ticketId).PK,
          ":skPrefix": "MSG#",
        },
        ScanIndexForward: true,
      }),
    );
    return ((res.Items ?? []) as DynamoRecord[]).map((message) => ({
      ...message,
      text: str(message.text) || str(message.message),
      message: str(message.message) || str(message.text),
    }));
  }

  async sendMessage(input: SendSupportMessageInput): Promise<SendSupportMessageResult> {
    return this.chat.sendSupportMessage({ ...input, transport: "http" });
  }

  async claimTicket(input: ClaimTicketInput): Promise<ClaimTicketResult> {
    const ticket = await this.getTicket(input.ticketId);
    if (!ticket) return { outcome: "not_found" };
    if (isSupportTicketClosedStatus(str(ticket.status))) {
      return {
        outcome: "conflict",
        error: "El ticket ya ha sido cerrado y no puede cambiar de asignación.",
      };
    }

    const timestamp = nowIso();
    const assignedId = str(ticket.assignedModeratorId);
    const assignedName = str(ticket.assignedModeratorName);

    if (input.action === "claim") {
      if (assignedId && assignedId !== input.callerId && !input.isAdmin) {
        return {
          outcome: "conflict",
          error: `El ticket ya fue tomado por el moderador ${assignedName}.`,
          details: {
            assignedModeratorId: ticket.assignedModeratorId,
            assignedModeratorName: ticket.assignedModeratorName,
          },
        };
      }

      const baseValues: Record<string, unknown> = {
        ":mid": input.callerId,
        ":mname": input.callerName,
        ":mat": timestamp,
        ":status": "EN_ATENCION",
        ":gsiSk": `STATUS#EN_ATENCION#DATE#${timestamp}`,
        ":u": timestamp,
        ":nullType": "NULL",
      };
      try {
        await this.client.send(
          new UpdateCommand({
            TableName: this.tableName,
            Key: Keys.supportTicket(input.ticketId),
            UpdateExpression:
              "SET assignedModeratorId = :mid, assignedModeratorName = :mname, assignedAt = :mat, #st = :status, GSI1SK = :gsiSk, updatedAt = :u",
            ...(input.isAdmin
              ? {}
              : {
                  ConditionExpression:
                    "attribute_not_exists(assignedModeratorId) OR attribute_type(assignedModeratorId, :nullType) OR assignedModeratorId = :mid",
                }),
            ExpressionAttributeNames: { "#st": "status" },
            ExpressionAttributeValues: baseValues,
          }),
        );
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "ConditionalCheckFailedException") {
          return {
            outcome: "conflict",
            error: "El ticket ya fue tomado por otro moderador.",
          };
        }
        throw err;
      }

      await this.broadcastTicketEvent(
        this.ticketBroadcastTargets(ticket),
        {
          type: "SUPPORT_TICKET_CLAIMED",
          action: "receiveSupportTicketClaimed",
          ticketId: input.ticketId,
          assignedModeratorId: input.callerId,
          assignedModeratorName: input.callerName,
          status: "EN_ATENCION",
        },
        input.event,
      );

      return {
        outcome: "ok",
        action: "claim",
        assignedModeratorId: input.callerId,
        assignedModeratorName: input.callerName,
        status: "EN_ATENCION",
      };
    }

    if (assignedId && assignedId !== input.callerId && !input.isAdmin) {
      return {
        outcome: "forbidden",
        error: "Solo el moderador asignado o un Administrador puede liberar este ticket.",
      };
    }

    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: Keys.supportTicket(input.ticketId),
        UpdateExpression:
          "SET assignedModeratorId = :nullVal, assignedModeratorName = :nullVal, assignedAt = :nullVal, #st = :status, GSI1SK = :gsiSk, updatedAt = :u",
        ExpressionAttributeNames: { "#st": "status" },
        ExpressionAttributeValues: {
          ":nullVal": null,
          ":status": "ABIERTO",
          ":gsiSk": `STATUS#ABIERTO#DATE#${timestamp}`,
          ":u": timestamp,
        },
      }),
    );

    await this.broadcastTicketEvent(
      this.ticketBroadcastTargets(ticket),
      {
        type: "SUPPORT_TICKET_CLAIMED",
        action: "receiveSupportTicketClaimed",
        ticketId: input.ticketId,
        assignedModeratorId: null,
        assignedModeratorName: null,
        status: "ABIERTO",
      },
      input.event,
    );

    return {
      outcome: "ok",
      action: "release",
      assignedModeratorId: null,
      assignedModeratorName: null,
      status: "ABIERTO",
    };
  }

  private ticketBroadcastTargets(ticket: DynamoRecord): string[] {
    const ticketUserId = str(ticket.userId);
    const targets = [Keys.moderatorGroupPk()];
    if (ticketUserId) targets.unshift(Keys.user(ticketUserId).PK);
    return targets;
  }

  private async broadcastTicketEvent(
    targetKeys: string[],
    payload: unknown,
    event?: WsEventContext | null,
  ): Promise<void> {
    try {
      await this.broadcaster.postToConnections(
        targetKeys,
        payload,
        {
          cleanupConnectionMetadata: false,
        },
        event,
      );
    } catch (err: unknown) {
      log.warn("Failed to broadcast support ticket event", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async blockTicket(input: BlockTicketInput): Promise<BlockTicketResult> {
    const ticket = await this.getTicket(input.ticketId);
    if (!ticket) return { outcome: "not_found" };
    const assignedId = str(ticket.assignedModeratorId);
    if (assignedId && assignedId !== input.callerId && !input.isAdmin) {
      return {
        outcome: "forbidden",
        error: `Solo el moderador asignado (${str(ticket.assignedModeratorName)}) o un Administrador puede bloquear o desbloquear este chat.`,
      };
    }
    if (isSupportTicketClosedStatus(str(ticket.status))) {
      return {
        outcome: "conflict",
        error: "El ticket ya fue cerrado/resuelto y su chat ya es de solo lectura.",
      };
    }
    if (Boolean(ticket.chatBlocked) === input.blocked) {
      return {
        outcome: "conflict",
        error: input.blocked
          ? "El chat del ticket ya se encuentra bloqueado."
          : "El chat del ticket ya se encuentra habilitado.",
      };
    }

    const timestamp = nowIso();
    const resolvedCallerName = input.callerName || str(ticket.assignedModeratorName) || "Moderador";
    const systemText = input.blocked
      ? `[Chat Bloqueado]: Moderación ha bloqueado el envío de mensajes en este ticket.${
          input.reason ? ` Motivo: ${input.reason}` : ""
        }`
      : "[Chat Desbloqueado]: Moderación ha habilitado nuevamente el envío de mensajes en este ticket.";

    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: Keys.supportTicket(input.ticketId),
        UpdateExpression:
          "SET chatBlocked = :cb, blockedReason = :br, blockedAt = :ba, blockedByModeratorId = :bmid, lastMessage = :lm, lastMessageAt = :lmat, lastSenderRole = :lsr, lastSenderId = :lsid, updatedAt = :u",
        ExpressionAttributeValues: {
          ":cb": input.blocked,
          ":br": input.blocked ? input.reason || null : null,
          ":ba": input.blocked ? timestamp : null,
          ":bmid": input.blocked ? input.callerId : null,
          ":lm": systemText,
          ":lmat": timestamp,
          ":lsr": "MODERATOR",
          ":lsid": input.callerId,
          ":u": timestamp,
        },
      }),
    );

    const systemMsgId = newId();
    const systemMessage: DynamoRecord = {
      ...Keys.supportMessage(input.ticketId, timestamp, systemMsgId),
      messageId: systemMsgId,
      ticketId: input.ticketId,
      senderId: input.callerId,
      senderName: resolvedCallerName,
      senderRole: "MODERATOR",
      text: systemText,
      message: systemText,
      createdAt: timestamp,
    };
    await this.client.send(new PutCommand({ TableName: this.tableName, Item: systemMessage }));

    const ticketUserId = str(ticket.userId);
    const ticketSubject = str(ticket.subject);
    const notifId = newId();
    const notifTitle = input.blocked
      ? "Conversación de Soporte Bloqueada 🔒"
      : "Conversación de Soporte Habilitada 🔓";
    const notifBody = input.blocked
      ? `Moderación dejó tu ticket "${ticketSubject}" en modo de solo lectura.${
          input.reason ? ` Motivo: ${input.reason}` : ""
        }`
      : `Moderación habilitó nuevamente las respuestas en tu ticket "${ticketSubject}".`;

    await this.client
      .send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            ...Keys.user(ticketUserId),
            ...Keys.notification(ticketUserId, timestamp, notifId),
            id: notifId,
            type: input.blocked ? "SUPPORT_TICKET_BLOCKED" : "SUPPORT_TICKET_UNBLOCKED",
            title: notifTitle,
            message: notifBody,
            ticketId: input.ticketId,
            url: "/support",
            createdAt: timestamp,
            read: false,
          },
        }),
      )
      .catch((err: unknown) => {
        log.warn("Failed to create support block notification", {
          ticketId: input.ticketId,
          error: err instanceof Error ? err.message : String(err),
        });
      });

    await sendPushToUser(ticketUserId, {
      title: notifTitle,
      body: notifBody,
      url: "/support",
      data: {
        type: input.blocked ? "SUPPORT_TICKET_BLOCKED" : "SUPPORT_TICKET_UNBLOCKED",
        ticketId: input.ticketId,
      },
    }).catch((err: unknown) => {
      log.warn("Failed to push support block state", {
        ticketId: input.ticketId,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    await this.broadcastTicketEvent(
      [Keys.user(ticketUserId).PK, Keys.moderatorGroupPk()],
      {
        type: "SUPPORT_TICKET_BLOCK_CHANGED",
        action: "receiveSupportTicketBlockChanged",
        ticketId: input.ticketId,
        chatBlocked: input.blocked,
        blockedReason: input.blocked ? input.reason || null : null,
        blockedAt: input.blocked ? timestamp : null,
        systemMessage,
      },
      input.event,
    );

    return {
      outcome: "ok",
      ticketId: input.ticketId,
      blocked: input.blocked,
      blockedReason: input.blocked ? input.reason || null : null,
      systemMessage,
    };
  }

  async resolveTicket(input: ResolveTicketInput): Promise<ResolveTicketResult> {
    const ticket = await this.getTicket(input.ticketId);
    if (!ticket) return { outcome: "not_found" };
    const assignedId = str(ticket.assignedModeratorId);
    if (assignedId && assignedId !== input.callerId && !input.isAdmin) {
      return {
        outcome: "forbidden",
        error: `Solo el moderador asignado (${str(ticket.assignedModeratorName)}) o un Administrador puede cerrar este caso.`,
      };
    }
    if (isSupportTicketClosedStatus(str(ticket.status))) {
      return {
        outcome: "conflict",
        error: "El ticket ya fue cerrado/resuelto.",
      };
    }

    const timestamp = nowIso();
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: Keys.supportTicket(input.ticketId),
          UpdateExpression:
            "SET #st = :status, resolutionNotes = :rn, resolvedAt = :ra, GSI1SK = :gsiSk, updatedAt = :u",
          ConditionExpression: "#st <> :resolvedStatus",
          ExpressionAttributeNames: { "#st": "status" },
          ExpressionAttributeValues: {
            ":status": "RESUELTO",
            ":resolvedStatus": "RESUELTO",
            ":rn": input.notes,
            ":ra": timestamp,
            ":gsiSk": `STATUS#RESUELTO#DATE#${timestamp}`,
            ":u": timestamp,
          },
        }),
      );
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "ConditionalCheckFailedException") {
        return { outcome: "conflict", error: "El ticket ya fue cerrado/resuelto." };
      }
      throw err;
    }

    const ticketUserId = str(ticket.userId);
    const ticketSubject = str(ticket.subject);
    const notifId = newId();
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          ...Keys.user(ticketUserId),
          ...Keys.notification(ticketUserId, timestamp, notifId),
          id: notifId,
          type: "SUPPORT_TICKET_RESOLVED",
          title: "Ticket de Soporte Resuelto ✅",
          message: `Tu ticket "${ticketSubject}" ha sido marcado como Resuelto: "${input.notes}".`,
          ticketId: input.ticketId,
          url: "/support",
          createdAt: timestamp,
          read: false,
        },
      }),
    );

    await sendPushToUser(ticketUserId, {
      title: "Ticket de Soporte Resuelto ✅",
      body: `Tu reporte "${ticketSubject}" ha sido resuelto.`,
      url: "/support",
      data: { type: "SUPPORT_TICKET_RESOLVED", ticketId: input.ticketId },
    }).catch((err: unknown) => {
      log.warn("Failed to push resolution", {
        ticketId: input.ticketId,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    const resolutionMsgId = newId();
    const resolutionMessage: DynamoRecord = {
      ...Keys.supportMessage(input.ticketId, timestamp, resolutionMsgId),
      messageId: resolutionMsgId,
      ticketId: input.ticketId,
      senderId: input.callerId,
      senderName: str(ticket.assignedModeratorName) || "Moderador",
      senderRole: "MODERATOR",
      text: `[Caso Resuelto]: ${input.notes}`,
      message: `[Caso Resuelto]: ${input.notes}`,
      createdAt: timestamp,
    };
    await this.client.send(new PutCommand({ TableName: this.tableName, Item: resolutionMessage }));

    await this.broadcastTicketEvent(
      [Keys.user(ticketUserId).PK, Keys.moderatorGroupPk()],
      {
        type: "SUPPORT_TICKET_RESOLVED",
        action: "receiveSupportTicketResolved",
        ticketId: input.ticketId,
        status: "RESUELTO",
        resolutionNotes: input.notes,
        resolutionMessage,
      },
      input.event,
    );

    return { outcome: "ok", notes: input.notes, resolutionMessage };
  }

  isConversationLocked(chatBlocked: boolean, status: string) {
    return getSupportConversationLock({ status, chatBlocked });
  }
}

export const supportTicketService = new SupportTicketService();
