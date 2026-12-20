import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import type { SupportMessage, SupportTicket } from "../domain/messaging";
import {
  fromSupportMessageItem,
  fromSupportTicketItem,
  toSupportMessageItem,
  toSupportTicketItem,
} from "./messaging.mapper";

export class SupportRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  async getTicket(ticketId: string): Promise<SupportTicket | null> {
    const item = await this.get<Record<string, unknown>>(Keys.supportTicket(ticketId));
    return item ? fromSupportTicketItem(item) : null;
  }

  async saveTicket(ticket: SupportTicket): Promise<void> {
    await this.put(toSupportTicketItem(ticket));
  }

  async updateTicket(
    ticketId: string,
    fields: Record<string, unknown>,
    condition?: {
      conditionExpression?: string;
      conditionNames?: Record<string, string>;
      conditionValues?: Record<string, unknown>;
    },
  ): Promise<SupportTicket | null> {
    const updated = await this.update<Record<string, unknown>>(
      Keys.supportTicket(ticketId),
      fields,
      condition,
    );
    return updated ? fromSupportTicketItem(updated) : null;
  }

  async addMessage(message: SupportMessage): Promise<void> {
    await this.putIfAbsent(toSupportMessageItem(message));
  }

  async listMessages(ticketId: string): Promise<SupportMessage[]> {
    const items = await this.queryAll<Record<string, unknown>>({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.supportTicket(ticketId).PK,
        ":prefix": "MSG#",
      },
    });
    return items.map((item) => fromSupportMessageItem(item, ticketId));
  }

  async listByStatus(status: string, limit = 100): Promise<SupportTicket[]> {
    const items = await this.queryAll<Record<string, unknown>>({
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": Prefix.SUPPORT_TICKETS_INDEX,
        ":prefix": `STATUS#${status}#`,
      },
      Limit: limit,
    });
    return items.map(fromSupportTicketItem);
  }
}
