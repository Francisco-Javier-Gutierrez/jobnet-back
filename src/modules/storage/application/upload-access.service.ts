import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { Keys, Prefix } from "../../../shared/db/keys";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import {
  extractUploadKeyFromUrl,
  isParticipantUploadFolder,
  validateStoredUploadKey,
} from "./upload-policy";

type DynamoRecord = Record<string, unknown>;

export interface UploadAccessDeps {
  client: DynamoDBDocumentClient;
  tableName: string;
}

export interface UploadAccessActor {
  userId: string;
  email?: string;
}

export interface GrantForMessageInput {
  senderId: string;
  senderIsPrivileged?: boolean;
  participantIds: string[];
  attachmentUrl?: string;
  attachmentKey?: string;
  attachments?: unknown[];
}

const log = logger.child({ module: "storage.upload-access" });
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const QUERY_BUDGET = 150;
const MAX_VACANCY_PAGES = 5;

const toUploadKey = (raw: unknown): string | undefined => {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  return raw.startsWith("uploads/") ? raw : extractUploadKeyFromUrl(raw);
};

export function extractParticipantUploadKeys(input: {
  attachmentUrl?: string;
  attachmentKey?: string;
  attachments?: unknown[];
}): string[] {
  const keys = new Set<string>();
  const add = (raw: unknown) => {
    const key = toUploadKey(raw);
    if (!key) return;
    const validation = validateStoredUploadKey(key);
    if (validation.ok && isParticipantUploadFolder(validation.folder) && !key.includes("#")) {
      keys.add(key);
    }
  };
  add(input.attachmentKey);
  add(input.attachmentUrl);
  if (Array.isArray(input.attachments)) {
    for (const attachment of input.attachments) {
      if (attachment && typeof attachment === "object" && !Array.isArray(attachment)) {
        add((attachment as DynamoRecord).url);
      }
    }
  }
  return Array.from(keys);
}

/**
 * Returns whether an attachment reference is safe for a non-privileged sender.
 * External URLs and non-participant folders are allowed here (other policies
 * apply to them); participant-folder upload keys must belong to the sender.
 */
export function isAttachmentAuthorizedForSender(url: unknown, senderId: string): boolean {
  if (typeof url !== "string" || !url.trim()) return false;
  if (!/(^|\/)uploads\//i.test(url) && !url.startsWith("uploads/")) return true;
  const key = toUploadKey(url);
  if (!key || key.includes("#")) return false;
  const validation = validateStoredUploadKey(key);
  if (!validation.ok) return false;
  if (!isParticipantUploadFolder(validation.folder)) return true;
  return Boolean(senderId) && validation.ownerId === senderId;
}

function referencesUploadKey(item: DynamoRecord, uploadKey: string): boolean {
  if (str(item.attachmentKey) === uploadKey) return true;
  if (toUploadKey(item.attachmentUrl) === uploadKey) return true;
  if (Array.isArray(item.attachments)) {
    return item.attachments.some((attachment) => {
      if (!attachment || typeof attachment !== "object") return false;
      return toUploadKey((attachment as DynamoRecord).url) === uploadKey;
    });
  }
  return false;
}

/**
 * Grants and verifies access to private participant-folder uploads
 * (chat/appeal/support). New messages persist explicit per-user grants; legacy
 * messages are verified with bounded, targeted queries and lazily granted.
 */
export class UploadAccessService {
  private readonly client: DynamoDBDocumentClient;
  private readonly tableName: string;

  constructor(deps: UploadAccessDeps) {
    this.client = deps.client;
    this.tableName = deps.tableName;
  }

  async grant(uploadKey: string, userIds: string[]): Promise<void> {
    const validation = validateStoredUploadKey(uploadKey);
    if (!validation.ok || uploadKey.includes("#")) return;
    const uniqueUserIds = Array.from(new Set(userIds.filter(Boolean)));
    await Promise.all(
      uniqueUserIds.map(async (userId) => {
        try {
          await this.client.send(
            new PutCommand({
              TableName: this.tableName,
              Item: {
                ...Keys.uploadAccess(uploadKey, userId),
                uploadKey,
                userId,
                folder: validation.folder,
                createdAt: nowIso(),
              },
            }),
          );
        } catch (error: unknown) {
          log.warn("Could not persist upload access grant", {
            uploadKey,
            userId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }),
    );
  }

  async hasAccess(uploadKey: string, userId: string): Promise<boolean> {
    if (!uploadKey || !userId || uploadKey.includes("#")) return false;
    try {
      const res = await this.client.send(
        new GetCommand({
          TableName: this.tableName,
          Key: Keys.uploadAccess(uploadKey, userId),
        }),
      );
      return Boolean(res.Item);
    } catch {
      return false;
    }
  }

  async grantForMessage(input: GrantForMessageInput): Promise<{ unauthorized: boolean }> {
    const keys = extractParticipantUploadKeys(input);
    if (keys.length === 0) return { unauthorized: false };

    for (const key of keys) {
      const validation = validateStoredUploadKey(key);
      if (!validation.ok) continue;
      if (!input.senderIsPrivileged && validation.ownerId !== input.senderId) {
        return { unauthorized: true };
      }
    }

    for (const key of keys) {
      await this.grant(key, [...input.participantIds, input.senderId]);
    }
    return { unauthorized: false };
  }

  async verifyLegacyAccess(
    uploadKey: string,
    folder: string,
    actor: UploadAccessActor,
  ): Promise<boolean> {
    if (!actor.userId || !isParticipantUploadFolder(folder)) return false;
    const budget = { remaining: QUERY_BUDGET };
    try {
      let found = false;
      if (folder === "chat") {
        found = await this.verifyLegacyChat(uploadKey, actor.userId, budget);
      } else if (folder === "appeal") {
        found = await this.verifyLegacyAppeal(uploadKey, actor.userId, budget);
      } else if (folder === "support") {
        found = await this.verifyLegacySupport(uploadKey, actor, budget);
      }
      if (found) {
        await this.grant(uploadKey, [actor.userId]);
      }
      return found;
    } catch (error: unknown) {
      log.warn("Legacy upload access verification failed", {
        uploadKey,
        folder,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  private async queryItems(
    input: Record<string, unknown>,
    budget: { remaining: number },
    maxPages = 5,
  ): Promise<DynamoRecord[]> {
    const items: DynamoRecord[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;
    let pages = 0;
    do {
      if (pages >= maxPages || budget.remaining <= 0) break;
      budget.remaining -= 1;
      pages += 1;
      const res = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          ...input,
          ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
        }),
      );
      if (res.Items?.length) items.push(...(res.Items as DynamoRecord[]));
      exclusiveStartKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);
    return items;
  }

  private async roomReferencesKey(
    pk: string,
    uploadKey: string,
    budget: { remaining: number },
  ): Promise<boolean> {
    const messages = await this.queryItems(
      {
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
        ExpressionAttributeValues: { ":pk": pk, ":skPrefix": "MSG#" },
        ProjectionExpression: "attachmentKey, attachmentUrl, attachments",
      },
      budget,
      5,
    );
    return messages.some((message) => referencesUploadKey(message, uploadKey));
  }

  private async ownedVacancyIds(
    userId: string,
    budget: { remaining: number },
  ): Promise<string[]> {
    const vacancies = await this.queryItems(
      {
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :gsiPk",
        ExpressionAttributeValues: { ":gsiPk": Prefix.VACANCIES_INDEX },
      },
      budget,
      MAX_VACANCY_PAGES,
    );
    return vacancies
      .filter(
        (vacancy) =>
          str(vacancy.empresaUuid) === userId ||
          str(vacancy.companyId) === userId ||
          str(vacancy.usuarioUuid) === userId,
      )
      .map((vacancy) => str(vacancy.uuid) || str(vacancy.PK).replace(/^VACANCY#/, ""))
      .filter(Boolean)
      .slice(0, 20);
  }

  private async applicantIdsForVacancy(
    jobId: string,
    budget: { remaining: number },
  ): Promise<string[]> {
    const candidateIds = new Set<string>();
    for (const partitionPk of [Keys.vacancy(jobId).PK, Keys.legacyJobMetadata(jobId).PK]) {
      if (budget.remaining <= 0) break;
      const applicants = await this.queryItems(
        {
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
          ExpressionAttributeValues: { ":pk": partitionPk, ":skPrefix": "APP#" },
          ProjectionExpression: "SK",
        },
        budget,
        5,
      );
      for (const applicant of applicants) {
        const candidateId = str(applicant.SK).slice("APP#".length);
        if (candidateId) candidateIds.add(candidateId);
      }
    }
    return Array.from(candidateIds);
  }

  private async verifyLegacyChat(
    uploadKey: string,
    userId: string,
    budget: { remaining: number },
  ): Promise<boolean> {
    // Candidate side: own applications -> own chat rooms.
    const applications = await this.queryItems(
      {
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
        ExpressionAttributeValues: {
          ":pk": Keys.user(userId).PK,
          ":skPrefix": "APP#",
        },
        ProjectionExpression: "SK",
      },
      budget,
      5,
    );
    const candidateJobIds = applications
      .map((app) => str(app.SK).slice("APP#".length))
      .filter(Boolean)
      .slice(0, 50);
    for (const jobId of candidateJobIds) {
      if (budget.remaining <= 0) return false;
      if (
        await this.roomReferencesKey(Keys.chatRoomPk(jobId, userId), uploadKey, budget)
      ) {
        return true;
      }
    }

    // Company side: own vacancies -> applicants -> chat rooms.
    const ownedVacancyIds = await this.ownedVacancyIds(userId, budget);
    let roomsChecked = 0;
    for (const jobId of ownedVacancyIds) {
      if (budget.remaining <= 0 || roomsChecked >= 100) break;
      const applicantIds = await this.applicantIdsForVacancy(jobId, budget);
      for (const candidateId of applicantIds) {
        if (budget.remaining <= 0 || roomsChecked >= 100) break;
        roomsChecked += 1;
        if (
          await this.roomReferencesKey(
            Keys.chatRoomPk(jobId, candidateId),
            uploadKey,
            budget,
          )
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private async verifyLegacyAppeal(
    uploadKey: string,
    userId: string,
    budget: { remaining: number },
  ): Promise<boolean> {
    if (
      await this.roomReferencesKey(Keys.appealThreadPk(userId), uploadKey, budget)
    ) {
      return true;
    }

    const ownedVacancyIds = await this.ownedVacancyIds(userId, budget);
    for (const jobId of ownedVacancyIds) {
      if (budget.remaining <= 0) return false;
      if (await this.roomReferencesKey(Keys.appealThreadPk(jobId), uploadKey, budget)) {
        return true;
      }
    }

    const incidents = await this.queryItems(
      {
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :gsiPk",
        ExpressionAttributeValues: { ":gsiPk": Prefix.INCIDENTS_INDEX },
      },
      budget,
      10,
    );
    const ownedIncidentIds = incidents
      .filter(
        (incident) =>
          str(incident.companyId) === userId ||
          str(incident.targetCompanyId) === userId ||
          str(incident.userId) === userId,
      )
      .map((incident) => str(incident.PK).replace(/^INCIDENT#/, ""))
      .filter(Boolean)
      .slice(0, 20);
    for (const incidentId of ownedIncidentIds) {
      if (budget.remaining <= 0) return false;
      if (
        await this.roomReferencesKey(Keys.appealThreadPk(incidentId), uploadKey, budget)
      ) {
        return true;
      }
    }
    return false;
  }

  private async verifyLegacySupport(
    uploadKey: string,
    actor: UploadAccessActor,
    budget: { remaining: number },
  ): Promise<boolean> {
    const tickets = await this.queryItems(
      {
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :gsiPk",
        ExpressionAttributeValues: { ":gsiPk": Prefix.SUPPORT_TICKETS_INDEX },
      },
      budget,
      10,
    );
    const actorEmail = (actor.email || "").toLowerCase();
    const ownTicketIds = tickets
      .filter(
        (ticket) =>
          str(ticket.userId) === actor.userId ||
          (Boolean(actorEmail) && str(ticket.userEmail).toLowerCase() === actorEmail),
      )
      .map((ticket) => str(ticket.ticketId) || str(ticket.PK).replace(/^SUPPORT#/, ""))
      .filter(Boolean)
      .slice(0, 50);
    for (const ticketId of ownTicketIds) {
      if (budget.remaining <= 0) return false;
      if (
        await this.roomReferencesKey(Keys.supportTicket(ticketId).PK, uploadKey, budget)
      ) {
        return true;
      }
    }
    return false;
  }
}
