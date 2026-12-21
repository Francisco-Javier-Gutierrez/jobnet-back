import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { logger } from "../../../shared/logging";
import { newId } from "../../../shared/ids";
import { nowIso } from "../../../shared/time";
import { createOfflineChatNotification } from "../../notifications/application/offline-notification.service";
import { UploadAccessService } from "../../storage/application/upload-access.service";
import { getSupportConversationLock } from "../../../utils/supportLock";
import { sendPushToUser } from "../../../utils/webPushService";
import { notifyAllModerators } from "../../../utils/moderatorNotifier";
import type {
  AppealMessage,
  ChatMessage,
  SupportMessage,
  SupportTicket,
} from "../domain/messaging";
import { webSocketBroadcaster } from "./ws-broadcaster";
import type { WebSocketBroadcaster, WsEventContext } from "./ws-broadcaster";

type DynamoRecord = Record<string, unknown>;

const log = logger.child({ module: "messaging.chat-service" });
const str = (value: unknown): string => (typeof value === "string" ? value : "");

const CLOSED_APPLICATION_STATUSES = ["RECHAZADO", "CONTRATADO", "CERRADO"];
const CLOSED_APPEAL_INCIDENT_STATUSES = [
  "RESUELTO",
  "RECHAZADO",
  "CERRADO",
  "APROBADO",
  "BLOQUEADO",
];
const CLOSED_APPEAL_VERIFICATION_STATUSES = [
  "APROBADO",
  "RECHAZADO",
  "RESUELTO",
  "CERRADO",
  "BLOQUEADO",
];
const IMAGE_ATTACHMENT_PATTERN = /\.(jpg|jpeg|png|webp|gif|svg)($|\?)/i;

export interface ChatServiceDeps {
  client: DynamoDBDocumentClient;
  tableName: string;
  broadcaster: WebSocketBroadcaster;
}

export interface AttachmentInput {
  attachmentUrl?: string;
  attachmentType?: string;
  attachmentName?: string;
  attachmentKey?: string;
}

export interface ApplicationChatMessageInput extends AttachmentInput {
  jobId: string;
  candidateId: string;
  senderId: string;
  text?: string;
  clientMessageId?: string;
  connectionId?: string;
  transport: "ws" | "http";
  isModerator?: boolean;
  allowModerator?: boolean;
  skipPrechecks?: boolean;
  requireVacancy?: boolean;
  event?: WsEventContext | null;
}

export interface ApplicationMessageDto {
  messageId: string | null;
  senderId: string;
  text: string;
  attachmentUrl: string | null;
  attachmentType: string | null;
  attachmentName: string | null;
  createdAt: string | null;
}

export type SendApplicationMessageResult =
  | { outcome: "ok"; item: DynamoRecord; message: ApplicationMessageDto; messageId: string }
  | { outcome: "duplicate"; item: DynamoRecord }
  | { outcome: "vacancy_not_found" }
  | { outcome: "forbidden"; error: string }
  | { outcome: "application_closed"; error: string };

export interface AppealChatMessageInput extends AttachmentInput {
  appealId: string;
  companyId: string;
  senderId: string;
  isModerator?: boolean;
  text?: string;
  clientMessageId?: string;
  connectionId?: string;
  transport: "ws" | "http";
  skipClosedCheck?: boolean;
  event?: WsEventContext | null;
}

export interface AppealMessageDto {
  appealId: string;
  companyId: string;
  senderId: string;
  text: string;
  attachmentUrl: string | null;
  attachmentType: string | null;
  attachmentName: string | null;
  createdAt: string;
}

export type SendAppealMessageResult =
  | { outcome: "ok"; item: DynamoRecord; broadcastDelivered: number }
  | { outcome: "duplicate"; item: DynamoRecord }
  | { outcome: "closed"; error: string }
  | { outcome: "forbidden"; error: string };

export interface SendSupportMessageInput {
  ticketId: string;
  senderId: string;
  senderRole: string;
  senderName?: string;
  text?: string;
  attachmentUrl?: string;
  attachmentName?: string;
  attachments?: unknown;
  clientMessageId?: string;
  connectionId?: string;
  event?: WsEventContext | null;
  transport?: "ws" | "http";
  textPreview?: string;
}

export type SendSupportMessageResult =
  | {
      outcome: "ok";
      item: DynamoRecord;
      ticket: DynamoRecord;
    }
  | { outcome: "not_found" }
  | { outcome: "forbidden"; error: string; details?: DynamoRecord };

/**
 * Single messaging application service for 1:1 job chats, appeal channels and support ticket threads.
 * Controllers only handle transport parsing/validation; this service owns authorization, locks,
 * idempotency, persistence, real-time broadcast and offline notification side effects.
 */
export class ChatService {
  private readonly client: DynamoDBDocumentClient;
  private readonly tableName: string;
  private readonly broadcaster: WebSocketBroadcaster;
  private readonly uploadAccess: UploadAccessService;

  constructor(deps: Partial<ChatServiceDeps> = {}) {
    const defaults = getRepositoryDeps();
    this.client = deps.client ?? defaults.client;
    this.tableName = deps.tableName ?? defaults.tableName;
    this.broadcaster = deps.broadcaster ?? webSocketBroadcaster;
    this.uploadAccess = new UploadAccessService({
      client: this.client,
      tableName: this.tableName,
    });
  }

  async listApplicationMessages(
    jobId: string,
    candidateId: string,
  ): Promise<ApplicationMessageDto[]> {
    const result = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
        ExpressionAttributeValues: {
          ":pk": Keys.chatRoomPk(jobId, candidateId),
          ":skPrefix": "MSG#",
        },
      }),
    );
    return ((result.Items ?? []) as DynamoRecord[]).map((item) => {
      const sk = str(item.SK);
      const skParts = sk.split("#");
      const messageId = str(item.messageId) || skParts[2] || null;
      return {
        messageId,
        senderId: str(item.senderId),
        text: str(item.text),
        attachmentUrl: str(item.attachmentUrl) || null,
        attachmentType: str(item.attachmentType) || null,
        attachmentName: str(item.attachmentName) || null,
        createdAt: str(item.createdAt) || skParts[1] || null,
      };
    });
  }

  async sendApplicationMessage(
    input: ApplicationChatMessageInput,
  ): Promise<SendApplicationMessageResult> {
    const { jobId, candidateId, senderId } = input;
    const text = input.text || "";
    const attachmentUrl = input.attachmentUrl;
    let companyId = "";

    if (!input.skipPrechecks) {
      const jobRes = await this.client.send(
        new GetCommand({ TableName: this.tableName, Key: Keys.vacancy(jobId) }),
      );
      const job = (jobRes.Item ?? null) as DynamoRecord | null;
      if (!job) {
        if (input.requireVacancy !== false) return { outcome: "vacancy_not_found" };
        return {
          outcome: "forbidden",
          error: "Not authorized to send messages in this conversation",
        };
      }
      companyId = str(job.empresaUuid) || str(job.companyId);
      const isCandidate = senderId === candidateId;
      const isCompany = senderId === companyId;
      const allowModerator = Boolean(input.allowModerator && input.isModerator);
      if (!isCandidate && !isCompany && !allowModerator) {
        return {
          outcome: "forbidden",
          error: "Not authorized to send messages in this conversation",
        };
      }

      if (!allowModerator) {
        try {
          // An application must exist for this (job, candidate) pair; otherwise any
          // user could inject messages/notifications into arbitrary chat partitions.
          const canonicalRes = await this.client.send(
            new GetCommand({
              TableName: this.tableName,
              Key: Keys.applicationByJob(jobId, candidateId),
            }),
          );
          let appItem = canonicalRes.Item as DynamoRecord | undefined;
          if (!appItem) {
            const legacyRes = await this.client.send(
              new GetCommand({
                TableName: this.tableName,
                Key: Keys.legacyApplicationByJob(jobId, candidateId),
              }),
            );
            appItem = legacyRes.Item as DynamoRecord | undefined;
          }
          if (!appItem) {
            return {
              outcome: "forbidden",
              error: "Forbidden: No existe una postulación para esta conversación.",
            };
          }
          if (CLOSED_APPLICATION_STATUSES.includes(str(appItem.status).toUpperCase())) {
            return {
              outcome: "application_closed",
              error: "Forbidden: La postulación ha sido cerrada y el chat es de solo lectura.",
            };
          }
        } catch (err: unknown) {
          log.error("Error verificando postulación para chat", {
            jobId,
            candidateId,
            error: err instanceof Error ? err.message : String(err),
          });
          return {
            outcome: "forbidden",
            error: "Forbidden: No se pudo verificar la postulación para esta conversación.",
          };
        }
      }
    }

    const timestamp = nowIso();
    const messageId = input.clientMessageId || newId();

    if (input.clientMessageId) {
      const dupRes = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
          FilterExpression: "messageId = :mid",
          ExpressionAttributeValues: {
            ":pk": Keys.chatRoomPk(jobId, candidateId),
            ":skPrefix": "MSG#",
            ":mid": input.clientMessageId,
          },
          ScanIndexForward: false,
        }),
      );
      const dupItems = (dupRes.Items ?? []) as DynamoRecord[];
      if (dupItems.length > 0) {
        return { outcome: "duplicate", item: dupItems[0] };
      }
    }

    const messageItem: DynamoRecord = {
      ...Keys.chatMessage(jobId, candidateId, timestamp, messageId),
      messageId,
      senderId,
      text,
      createdAt: timestamp,
    };
    if (attachmentUrl) {
      messageItem.attachmentUrl = attachmentUrl;
      messageItem.attachmentType = input.attachmentType || "file";
      messageItem.attachmentName = input.attachmentName || "attachment";
      messageItem.attachmentKey = input.attachmentKey || "";
    }

    const uploadAccessCheck = await this.uploadAccess.grantForMessage({
      senderId,
      senderIsPrivileged: Boolean(input.allowModerator && input.isModerator),
      participantIds: [candidateId, companyId].filter(Boolean),
      attachmentUrl,
      attachmentKey: input.attachmentKey,
    });
    if (uploadAccessCheck.unauthorized) {
      return {
        outcome: "forbidden",
        error: "Forbidden: El adjunto no pertenece al remitente o no es válido.",
      };
    }

    await this.client.send(new PutCommand({ TableName: this.tableName, Item: messageItem }));

    await this.deliverApplicationMessage({
      input,
      messageItem,
      messageId,
      timestamp,
      initialCompanyId: companyId,
    });

    const message: ApplicationMessageDto = {
      messageId,
      senderId: messageItem.senderId as string,
      text: str(messageItem.text),
      attachmentUrl: str(messageItem.attachmentUrl) || null,
      attachmentType: str(messageItem.attachmentType) || null,
      attachmentName: str(messageItem.attachmentName) || null,
      createdAt: timestamp,
    };
    return { outcome: "ok", item: messageItem, message, messageId };
  }

  private async deliverApplicationMessage(args: {
    input: ApplicationChatMessageInput;
    messageItem: DynamoRecord;
    messageId: string;
    timestamp: string;
    initialCompanyId: string;
  }): Promise<void> {
    const { input, messageItem, messageId, timestamp } = args;
    const { jobId, candidateId, senderId } = input;
    let companyId = args.initialCompanyId;

    try {
      if (!companyId) {
        const jobRes = await this.client.send(
          new GetCommand({ TableName: this.tableName, Key: Keys.vacancy(jobId) }),
        );
        const job = (jobRes.Item ?? {}) as DynamoRecord;
        companyId = str(job.empresaUuid);
      }

      const recipientId = senderId === candidateId ? companyId : candidateId;
      if (!recipientId) return;

      const recipientPk = Keys.user(recipientId).PK;
      const payload = {
        action: "receiveMessage",
        messageId,
        jobId,
        candidateId,
        senderId,
        text: str(messageItem.text),
        attachmentUrl: messageItem.attachmentUrl,
        attachmentType: messageItem.attachmentType,
        attachmentName: messageItem.attachmentName,
        createdAt: timestamp,
      };
      const broadcast = await this.broadcaster.postToConnections(
        [recipientPk],
        payload,
        {
          excludeConnectionId: input.connectionId,
          cleanupConnectionMetadata: input.transport === "ws",
        },
        input.event,
      );

      if (!broadcast.connectionsByTarget[recipientPk] || broadcast.delivered === 0) {
        await createOfflineChatNotification(
          {
            userId: recipientId,
            title: "Nuevo mensaje de chat",
            message:
              str(messageItem.text) ||
              input.attachmentName ||
              "Tienes un nuevo mensaje en tu conversación.",
            url: `/messages?jobId=${jobId}&candidateId=${candidateId}`,
          },
          { client: this.client, tableName: this.tableName },
        );
      }
    } catch (wsErr: unknown) {
      log.warn("WebSocket push failed (non-critical)", {
        jobId,
        candidateId,
        error: wsErr instanceof Error ? wsErr.message : String(wsErr),
      });
    }
  }

  async listAppealMessages(appealId: string): Promise<AppealMessageDto[]> {
    const result = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
        ExpressionAttributeValues: {
          ":pk": Keys.appealThreadPk(appealId),
          ":skPrefix": "MSG#",
        },
      }),
    );
    return ((result.Items ?? []) as DynamoRecord[])
      .filter(
        (item) =>
          item.isJoinMessage !== true &&
          (!str(item.text) || !str(item.text).includes("La empresa se ha unido")),
      )
      .map((item) => ({
        appealId: str(item.appealId) || appealId,
        companyId: str(item.companyId),
        senderId: str(item.senderId),
        text: str(item.text),
        attachmentUrl: str(item.attachmentUrl) || null,
        attachmentType: str(item.attachmentType) || null,
        attachmentName: str(item.attachmentName) || null,
        createdAt: str(item.createdAt),
      }));
  }

  async canAccessAppealThread(appealId: string, userId: string): Promise<boolean> {
    if (!appealId || !userId) return false;
    if (appealId === userId) return true;

    const vacancyRes = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: Keys.vacancy(appealId) }),
    );
    const vacancy = (vacancyRes.Item ?? {}) as DynamoRecord;
    const ownerId = str(vacancy.empresaUuid) || str(vacancy.companyId) || str(vacancy.usuarioUuid);
    if (ownerId && ownerId === userId) return true;

    const incidentRes = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: Keys.incident(appealId) }),
    );
    const incident = (incidentRes.Item ?? {}) as DynamoRecord;
    const incidentCompany =
      str(incident.companyId) || str(incident.targetCompanyId) || str(incident.userId);
    return Boolean(incidentCompany && incidentCompany === userId);
  }

  private async isAppealClosed(appealId: string, companyId: string): Promise<boolean> {
    if (appealId === companyId) {
      // Organization-level appeal thread: closed once the suspension process is resolved.
      const profileRes = await this.client.send(
        new GetCommand({ TableName: this.tableName, Key: Keys.profile(companyId) }),
      );
      const profile = (profileRes.Item ?? {}) as DynamoRecord;
      const suspensionStatus = str(profile.suspensionStatus).toUpperCase();
      if (
        profile.bloqueada === true ||
        ["CANCELLED", "SUSPENDED", "SUSPENDED_BY_TTL"].includes(suspensionStatus)
      ) {
        return true;
      }
    }
    const incidentCheck = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: Keys.incident(appealId) }),
    );
    const incident = (incidentCheck.Item ?? {}) as DynamoRecord;
    const incidentStatus = str(
      incident.estatus ?? incident.status ?? incident.estado,
    ).toUpperCase();
    if (CLOSED_APPEAL_INCIDENT_STATUSES.includes(incidentStatus)) {
      return true;
    }
    const verifyCheck = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: Keys.legacyVerificationRequest(appealId),
      }),
    );
    const verification = (verifyCheck.Item ?? {}) as DynamoRecord;
    const verificationStatus = str(
      verification.estatus ?? verification.status ?? verification.estado,
    ).toUpperCase();
    return CLOSED_APPEAL_VERIFICATION_STATUSES.includes(verificationStatus);
  }

  async sendAppealMessage(input: AppealChatMessageInput): Promise<SendAppealMessageResult> {
    const { appealId, companyId, senderId } = input;
    const text = input.text || "";
    const attachmentUrl = input.attachmentUrl;

    if (!input.isModerator) {
      if (senderId !== companyId) {
        return {
          outcome: "forbidden",
          error: "Forbidden: No autorizado para escribir en este canal de apelación.",
        };
      }
      const canAccess = await this.canAccessAppealThread(appealId, senderId).catch(() => false);
      if (!canAccess) {
        return {
          outcome: "forbidden",
          error: "Forbidden: No autorizado para escribir en este canal de apelación.",
        };
      }
    } else if (appealId !== companyId) {
      // Moderators may write to vacancy/incident appeal threads, but the target
      // companyId must match the actual owner of the thread.
      const vacancyRes = await this.client
        .send(new GetCommand({ TableName: this.tableName, Key: Keys.vacancy(appealId) }))
        .catch(() => ({ Item: null }));
      const vacancy = (vacancyRes.Item ?? {}) as DynamoRecord;
      const vacancyOwner =
        str(vacancy.empresaUuid) || str(vacancy.companyId) || str(vacancy.usuarioUuid);
      if (vacancyOwner && vacancyOwner !== companyId) {
        return {
          outcome: "forbidden",
          error: "Forbidden: El canal de apelación no pertenece a la organización indicada.",
        };
      }
    }

    if (!input.skipClosedCheck) {
      try {
        if (await this.isAppealClosed(appealId, companyId)) {
          return {
            outcome: "closed",
            error: "Forbidden: El canal de apelación ha sido cerrado y es de solo lectura.",
          };
        }
      } catch (err: unknown) {
        log.error("Error verificando estado de apelación", {
          appealId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const timestamp = nowIso();
    const messageId = input.clientMessageId || newId();

    if (input.clientMessageId) {
      const dupCheck = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
          FilterExpression: "messageId = :mid",
          ExpressionAttributeValues: {
            ":pk": Keys.appealThreadPk(appealId),
            ":skPrefix": "MSG#",
            ":mid": input.clientMessageId,
          },
          Limit: 1,
          ScanIndexForward: false,
        }),
      );
      const dupItems = (dupCheck.Items ?? []) as DynamoRecord[];
      if (dupItems.length > 0) {
        return { outcome: "duplicate", item: dupItems[0] };
      }
    }

    const messageItem: DynamoRecord = {
      ...Keys.appealMessage(appealId, timestamp, messageId),
      messageId,
      appealId,
      companyId,
      senderId,
      text,
      createdAt: timestamp,
    };
    if (attachmentUrl) {
      messageItem.attachmentUrl = attachmentUrl;
      if (input.transport === "ws") {
        messageItem.attachmentType = input.attachmentType || "file";
        messageItem.attachmentName = input.attachmentName || "attachment";
        messageItem.attachmentKey = input.attachmentKey || "";
      }
    }

    const appealAccessCheck = await this.uploadAccess.grantForMessage({
      senderId,
      senderIsPrivileged: Boolean(input.isModerator),
      participantIds: [companyId].filter(Boolean),
      attachmentUrl,
      attachmentKey: input.attachmentKey,
    });
    if (appealAccessCheck.unauthorized) {
      return {
        outcome: "forbidden",
        error: "Forbidden: El adjunto no pertenece al remitente o no es válido.",
      };
    }

    await this.client.send(new PutCommand({ TableName: this.tableName, Item: messageItem }));

    const companyPk = Keys.user(companyId).PK;
    const targetKeys: string[] = [companyPk, Keys.moderatorGroupPk()];
    try {
      const companyProfile = await this.client.send(
        new GetCommand({ TableName: this.tableName, Key: Keys.profile(companyId) }),
      );
      const profile = (companyProfile.Item ?? {}) as DynamoRecord;
      const ownerSub = str(profile.sub) || str(profile.cognitoSub);
      const ownerSubPk = ownerSub ? Keys.user(ownerSub).PK : "";
      if (ownerSubPk && ownerSubPk !== companyPk && !targetKeys.includes(ownerSubPk)) {
        targetKeys.push(ownerSubPk);
      }
    } catch {
      // Non-critical
    }

    const payload = {
      type: "APPEAL_MESSAGE",
      messageId,
      appealId,
      appealCompanyId: companyId,
      senderId,
      text,
      attachmentUrl: attachmentUrl || null,
      attachmentType:
        input.attachmentType ||
        (attachmentUrl && IMAGE_ATTACHMENT_PATTERN.test(attachmentUrl) ? "image" : "file"),
      attachmentName: input.attachmentName || "attachment",
      createdAt: timestamp,
    };
    const broadcast = await this.broadcaster.postToConnections(
      targetKeys,
      payload,
      {
        excludeConnectionId: input.connectionId,
        excludeUserId: senderId,
        cleanupConnectionMetadata: false,
      },
      input.event,
    );

    if (input.transport === "http") {
      const companyHasSockets = Boolean(broadcast.connectionsByTarget[companyPk]);
      if (!companyHasSockets || broadcast.delivered === 0) {
        await createOfflineChatNotification(
          {
            userId: companyId,
            title: "Mensaje de Moderación (Apelación)",
            message: text || "Un moderador ha respondido a tu apelación.",
            url: "/notifications",
          },
          { client: this.client, tableName: this.tableName },
        );
      }
    }

    return { outcome: "ok", item: messageItem, broadcastDelivered: broadcast.delivered };
  }

  async sendSupportMessage(input: SendSupportMessageInput): Promise<SendSupportMessageResult> {
    const { ticketId, senderId, senderRole, text = "", attachmentUrl, connectionId } = input;

    const ticketRes = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: Keys.supportTicket(ticketId) }),
    );
    if (!ticketRes.Item) return { outcome: "not_found" };
    const ticket = ticketRes.Item as DynamoRecord;

    const transport = input.transport ?? "ws";
    const roleUpper = senderRole.toUpperCase();
    const isAdmin = roleUpper === "ADMIN";
    const isMod = roleUpper === "MODERATOR" || roleUpper === "MODERADOR" || isAdmin;

    // Authorize ownership before revealing lock/assignment state.
    if (!isMod && senderId !== str(ticket.userId)) {
      return {
        outcome: "forbidden",
        error: "Forbidden: No tienes permiso para escribir en este ticket de soporte.",
      };
    }

    const supportLock = getSupportConversationLock({
      status: str(ticket.status),
      chatBlocked: ticket.chatBlocked === true,
    });
    if (supportLock.locked) {
      return {
        outcome: "forbidden",
        error: supportLock.reason || "Forbidden",
        ...(transport === "http"
          ? {
              details: {
                chatBlocked: Boolean(ticket.chatBlocked),
                status: ticket.status,
              },
            }
          : {}),
      };
    }

    if (
      isMod &&
      ticket.assignedModeratorId &&
      ticket.assignedModeratorId !== senderId &&
      !isAdmin
    ) {
      const assignedName = str(ticket.assignedModeratorName) || "otro moderador";
      return {
        outcome: "forbidden",
        error:
          transport === "http"
            ? `Este ticket ya está siendo atendido exclusivamente por el moderador ${assignedName}. No se permite la intervención concurrente para evitar respuestas duplicadas.`
            : `Ticket bloqueado: asignado a ${assignedName}.`,
        ...(transport === "http"
          ? {
              details: {
                assignedModeratorId: ticket.assignedModeratorId,
                assignedModeratorName: ticket.assignedModeratorName,
              },
            }
          : {}),
      };
    }

    const timestamp = nowIso();
    const messageId = input.clientMessageId || newId();

    if (isMod && !ticket.assignedModeratorId) {
      const assignedName = input.senderName || "Moderador";
      try {
        await this.client.send(
          new UpdateCommand({
            TableName: this.tableName,
            Key: Keys.supportTicket(ticketId),
            UpdateExpression:
              transport === "http"
                ? "SET assignedModeratorId = :mid, assignedModeratorName = :mname, assignedAt = :mat, #st = :status, GSI1SK = :gsiSk, updatedAt = :u"
                : "SET assignedModeratorId = :mid, assignedModeratorName = :mname, #st = :status, GSI1SK = :gsiSk, updatedAt = :u",
            ConditionExpression:
              "attribute_not_exists(assignedModeratorId) OR assignedModeratorId = :mid",
            ExpressionAttributeNames: { "#st": "status" },
            ExpressionAttributeValues: {
              ":mid": senderId,
              ":mname": assignedName,
              ...(transport === "http" ? { ":mat": timestamp } : {}),
              ":status": "EN_ATENCION",
              ":gsiSk": `STATUS#EN_ATENCION#DATE#${timestamp}`,
              ":u": timestamp,
            },
          }),
        );
        ticket.assignedModeratorId = senderId;
        ticket.assignedModeratorName = assignedName;
        ticket.status = "EN_ATENCION";
        if (transport === "http") ticket.assignedAt = timestamp;
      } catch (err: unknown) {
        const errName = err instanceof Error ? err.name : "";
        if (errName === "ConditionalCheckFailedException") {
          return {
            outcome: "forbidden",
            error: "Este ticket ya fue asignado a otro moderador.",
          };
        }
        throw err;
      }
    }

    const resolvedSenderName =
      input.senderName ||
      (isMod ? str(ticket.assignedModeratorName) || "Moderador" : str(ticket.userName));
    const resolvedAttachments = (
      Array.isArray(input.attachments) && input.attachments.length > 0
        ? input.attachments
        : attachmentUrl
          ? [{ url: attachmentUrl, name: input.attachmentName || "attachment" }]
          : []
    )
      .filter(
        (attachment): attachment is Record<string, unknown> =>
          typeof attachment === "object" && attachment !== null && !Array.isArray(attachment),
      )
      .map((attachment) => ({
        url: str(attachment.url),
        name: str(attachment.name) || "attachment",
        ...(str(attachment.type) ? { type: str(attachment.type) } : {}),
      }))
      .filter((attachment) => /^https:\/\//i.test(attachment.url))
      .slice(0, 10);

    const messageItem: DynamoRecord = {
      ...Keys.supportMessage(ticketId, timestamp, messageId),
      messageId,
      ticketId,
      senderId,
      senderName: resolvedSenderName,
      senderRole: isMod ? "MODERATOR" : "USER",
      text,
      message: text,
      attachments: resolvedAttachments,
      createdAt: timestamp,
    };

    const supportAccessCheck = await this.uploadAccess.grantForMessage({
      senderId,
      senderIsPrivileged: isMod,
      participantIds: [str(ticket.userId), str(ticket.assignedModeratorId)].filter(Boolean),
      attachmentUrl,
      attachments: resolvedAttachments,
    });
    if (supportAccessCheck.unauthorized) {
      return {
        outcome: "forbidden",
        error: "Forbidden: El adjunto no pertenece al remitente o no es válido.",
      };
    }

    await this.client.send(new PutCommand({ TableName: this.tableName, Item: messageItem }));
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: Keys.supportTicket(ticketId),
        UpdateExpression:
          "SET lastMessage = :lm, lastMessageAt = :lmat, lastSenderRole = :lsr, lastSenderId = :lsid, updatedAt = :u",
        ExpressionAttributeValues: {
          ":lm": text || "Archivo adjunto",
          ":lmat": timestamp,
          ":lsr": isMod ? "MODERATOR" : "USER",
          ":lsid": senderId,
          ":u": timestamp,
        },
      }),
    );

    if (transport === "http") {
      await this.notifySupportMessage({
        ticket,
        ticketId,
        ticketUserId: str(ticket.userId),
        ticketSubject: str(ticket.subject),
        senderName: resolvedSenderName,
        text,
        timestamp,
        isMod,
      });
    }

    const userId = str(ticket.userId);
    const targetKeys: string[] = [Keys.user(userId).PK, Keys.moderatorGroupPk()];
    const assignedModId = str(ticket.assignedModeratorId);
    if (assignedModId) {
      const assignedPk = Keys.user(assignedModId).PK;
      if (!targetKeys.includes(assignedPk)) targetKeys.push(assignedPk);
    }
    try {
      const userProfile = await this.client.send(
        new GetCommand({ TableName: this.tableName, Key: Keys.profile(userId) }),
      );
      const profile = (userProfile.Item ?? {}) as DynamoRecord;
      const ownerSub = str(profile.sub) || str(profile.cognitoSub);
      const ownerSubPk = ownerSub ? Keys.user(ownerSub).PK : "";
      if (ownerSubPk && ownerSubPk !== Keys.user(userId).PK && !targetKeys.includes(ownerSubPk)) {
        targetKeys.push(ownerSubPk);
      }
    } catch {
      // Non-critical
    }

    await this.broadcaster.postToConnections(
      targetKeys,
      {
        type: "SUPPORT_TICKET_MESSAGE",
        action: "receiveSupportMessage",
        ticketId,
        message: messageItem,
        assignedModeratorId: ticket.assignedModeratorId || null,
        assignedModeratorName: ticket.assignedModeratorName || null,
        status: ticket.status || "EN_ATENCION",
      },
      { excludeConnectionId: connectionId, cleanupConnectionMetadata: false },
      input.event,
    );

    return { outcome: "ok", item: messageItem, ticket };
  }

  private async notifySupportMessage(args: {
    ticket: DynamoRecord;
    ticketId: string;
    ticketUserId: string;
    ticketSubject: string;
    senderName: string;
    text: string;
    timestamp: string;
    isMod: boolean;
  }): Promise<void> {
    const { ticket, ticketId, ticketUserId, ticketSubject, senderName, text, timestamp, isMod } =
      args;

    if (isMod) {
      const notifId = newId();
      const title = "Respuesta de Soporte JobNet 💬";
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            ...Keys.user(ticketUserId),
            ...Keys.notification(ticketUserId, timestamp, notifId),
            id: notifId,
            type: "SUPPORT_TICKET_REPLY",
            title,
            message: `El moderador ${senderName} ha respondido a tu ticket: "${ticketSubject}".`,
            ticketId,
            url: "/support",
            createdAt: timestamp,
            read: false,
          },
        }),
      );
      await sendPushToUser(ticketUserId, {
        title,
        body: `El moderador ha respondido a tu reporte: "${ticketSubject}".`,
        url: "/support",
        data: { type: "SUPPORT_TICKET_REPLY", ticketId },
      }).catch((e: unknown) => {
        log.warn("Failed to send push to ticket owner", {
          ticketId,
          error: e instanceof Error ? e.message : String(e),
        });
      });
      return;
    }

    const preview = text.substring(0, 80);
    const assignedModId = str(ticket.assignedModeratorId);
    if (assignedModId) {
      const modNotifId = newId();
      const title = `Nuevo mensaje en ticket: "${ticketSubject}"`;
      await this.client
        .send(
          new PutCommand({
            TableName: this.tableName,
            Item: {
              ...Keys.user(assignedModId),
              ...Keys.notification(assignedModId, timestamp, modNotifId),
              id: modNotifId,
              type: "SUPPORT_TICKET_USER_MESSAGE",
              title,
              message: `${senderName}: ${preview}`,
              ticketId,
              url: "/mod/support",
              createdAt: timestamp,
              read: false,
            },
          }),
        )
        .catch((e: unknown) => {
          log.warn("Failed to save in-app notif for assigned moderator", {
            ticketId,
            error: e instanceof Error ? e.message : String(e),
          });
        });
      await sendPushToUser(assignedModId, {
        title,
        body: `${senderName}: ${preview}`,
        url: "/mod/support",
        data: { type: "SUPPORT_TICKET_USER_MESSAGE", ticketId },
      }).catch((e: unknown) => {
        log.warn("Failed to push to assigned moderator", {
          ticketId,
          error: e instanceof Error ? e.message : String(e),
        });
      });
    } else {
      await notifyAllModerators({
        title: `Mensaje de usuario en ticket: "${ticketSubject}"`,
        message: `${senderName}: ${preview}`,
        type: "SUPPORT_TICKET_USER_MESSAGE",
        url: "/mod/support",
        data: { ticketId },
      }).catch((e: unknown) => {
        log.warn("Failed to notify moderators", {
          ticketId,
          error: e instanceof Error ? e.message : String(e),
        });
      });
    }
  }
}

export const chatService = new ChatService();

export const isClosedApplicationStatus = (status: string): boolean =>
  CLOSED_APPLICATION_STATUSES.includes(status);

export function toSupportMessageDto(item: DynamoRecord): SupportMessage {
  return {
    ticketId: str(item.ticketId),
    messageId: str(item.messageId),
    senderId: str(item.senderId),
    senderName: str(item.senderName) || "Usuario",
    senderRole: str(item.senderRole) || "USER",
    text: str(item.text) || str(item.message),
    attachments: Array.isArray(item.attachments)
      ? (item.attachments as SupportMessage["attachments"])
      : [],
    createdAt: str(item.createdAt),
  };
}

export function toAppealMessageDto(item: DynamoRecord, appealId: string): AppealMessage {
  return {
    appealId: str(item.appealId) || appealId,
    messageId: str(item.messageId),
    companyId: str(item.companyId),
    senderId: str(item.senderId),
    text: str(item.text),
    createdAt: str(item.createdAt),
  };
}

export function toChatMessageDto(
  item: DynamoRecord,
  jobId: string,
  candidateId: string,
): ChatMessage {
  return {
    jobId: str(item.jobId) || jobId,
    candidateId: str(item.candidateId) || candidateId,
    messageId: str(item.messageId),
    senderId: str(item.senderId),
    text: str(item.text),
    createdAt: str(item.createdAt),
  };
}

export function toSupportTicketDto(item: DynamoRecord): SupportTicket {
  return {
    id: str(item.id) || str(item.ticketId),
    userId: str(item.userId),
    userEmail: str(item.userEmail),
    userName: str(item.userName),
    userRole: str(item.userRole) || "CANDIDATO",
    subject: str(item.subject),
    category: str(item.category) || "FALLO_TECNICO",
    description: str(item.description),
    status: str(item.status) || "ABIERTO",
    createdAt: str(item.createdAt),
    updatedAt: str(item.updatedAt) || str(item.createdAt),
  };
}
