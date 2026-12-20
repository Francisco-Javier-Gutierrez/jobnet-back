import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import type { AppealMessage, ChatMessage } from "../domain/messaging";
import {
  fromAppealMessageItem,
  fromChatMessageItem,
  toAppealMessageItem,
  toChatMessageItem,
} from "./messaging.mapper";

export class ChatRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  /** Idempotent insert: fails with ConditionalCheckFailedException if the same messageId+timestamp exists. */
  async saveChatMessage(message: ChatMessage): Promise<void> {
    await this.putIfAbsent(toChatMessageItem(message));
  }

  async listChatMessages(jobId: string, candidateId: string): Promise<ChatMessage[]> {
    const items = await this.queryAll<Record<string, unknown>>({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.chatRoomPk(jobId, candidateId),
        ":prefix": "MSG#",
      },
    });
    return items.map((item) => fromChatMessageItem(item, jobId, candidateId));
  }

  async saveAppealMessage(message: AppealMessage): Promise<void> {
    await this.putIfAbsent(toAppealMessageItem(message));
  }

  async listAppealMessages(appealId: string): Promise<AppealMessage[]> {
    const items = await this.queryAll<Record<string, unknown>>({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.appealThreadPk(appealId),
        ":prefix": "MSG#",
      },
    });
    return items.map((item) => fromAppealMessageItem(item, appealId));
  }

  async deleteChatMessage(
    jobId: string,
    candidateId: string,
    createdAt: string,
    messageId: string,
  ) {
    await this.delete(Keys.chatMessage(jobId, candidateId, createdAt, messageId));
  }
}
