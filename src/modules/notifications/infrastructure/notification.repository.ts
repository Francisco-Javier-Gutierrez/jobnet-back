import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import { newId } from "../../../shared/ids";
import { nowIso } from "../../../shared/time";
import type { CreateNotificationInput, Notification } from "../domain/notification";
import { fromNotificationItem, toNotificationItem } from "./notification.mapper";

export class NotificationRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  async create(input: CreateNotificationInput): Promise<Notification> {
    const notification: Notification = {
      id: input.id ?? newId(),
      userId: input.userId,
      type: input.type ?? "system",
      title: input.title,
      message: input.message,
      url: input.url ?? "/notifications",
      read: false,
      createdAt: input.createdAt ?? nowIso(),
      ...(input.metadata ? { metadata: input.metadata } : {}),
    };
    await this.put(toNotificationItem(notification));
    return notification;
  }

  async listByUser(userId: string): Promise<Notification[]> {
    const items = await this.queryAll<Record<string, unknown>>({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.user(userId).PK,
        ":prefix": "NOTIFICATION#",
      },
      ScanIndexForward: false,
    });
    return items
      .map((item) => fromNotificationItem(item, userId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private findInItems(
    items: Record<string, unknown>[],
    notificationId: string,
  ): Record<string, unknown> | undefined {
    return items.find((item) => {
      const id = typeof item.id === "string" ? item.id : "";
      const sk = typeof item.SK === "string" ? item.SK : "";
      return (
        id === notificationId ||
        sk === notificationId ||
        sk.endsWith(`#${notificationId}`) ||
        sk.includes(notificationId)
      );
    });
  }

  private async queryNotificationItems(userId: string): Promise<Record<string, unknown>[]> {
    return this.queryAll<Record<string, unknown>>({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.user(userId).PK,
        ":prefix": "NOTIFICATION#",
      },
    });
  }

  async markRead(userId: string, notificationId: string): Promise<Notification | null> {
    const items = await this.queryNotificationItems(userId);
    const match = this.findInItems(items, notificationId);
    if (!match) return null;
    const key = { PK: Keys.user(userId).PK, SK: String(match.SK) };
    const updated = await this.update<Record<string, unknown>>(key, { read: true });
    return fromNotificationItem(updated, userId);
  }

  async markAllRead(userId: string): Promise<number> {
    const items = await this.queryNotificationItems(userId);
    const unread = items.filter((item) => item.read !== true);
    await Promise.all(
      unread.map((item) =>
        this.update({ PK: Keys.user(userId).PK, SK: String(item.SK) }, { read: true }),
      ),
    );
    return unread.length;
  }

  async deleteOne(userId: string, notificationId: string): Promise<boolean> {
    const items = await this.queryNotificationItems(userId);
    const match = this.findInItems(items, notificationId);
    if (!match) return false;
    await this.delete({ PK: Keys.user(userId).PK, SK: String(match.SK) });
    return true;
  }

  async deleteAll(userId: string): Promise<number> {
    const items = await this.queryNotificationItems(userId);
    await Promise.all(
      items.map((item) => this.delete({ PK: Keys.user(userId).PK, SK: String(item.SK) })),
    );
    return items.length;
  }
}
