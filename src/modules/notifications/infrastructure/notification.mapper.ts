import { Keys } from "../../../shared/db/keys";
import type { Notification } from "../domain/notification";

type DynamoItem = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");

const RESERVED_FIELDS = new Set([
  "PK",
  "SK",
  "id",
  "type",
  "title",
  "message",
  "url",
  "targetUrl",
  "read",
  "createdAt",
]);

/** Tolerant reader: unifies legacy `targetUrl` -> `url` and preserves extra metadata fields. */
export function fromNotificationItem(item: DynamoItem, fallbackUserId?: string): Notification {
  const sk = str(item.SK);
  const skParts = sk.split("#");
  const id = str(item.id) || skParts[skParts.length - 1] || "";
  const userId =
    fallbackUserId ||
    str(item.userId) ||
    (typeof item.PK === "string" && item.PK.includes("#")
      ? item.PK.slice(item.PK.indexOf("#") + 1)
      : "");
  const metadata: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item)) {
    if (!RESERVED_FIELDS.has(key)) metadata[key] = value;
  }
  return {
    id,
    userId,
    type: str(item.type) || "system",
    title: str(item.title),
    message: str(item.message),
    url: str(item.url) || str(item.targetUrl) || "/notifications",
    read: item.read === true,
    createdAt: str(item.createdAt),
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  };
}

/** Canonical writer: always stores `url` (never `targetUrl`) and canonical SK. */
export function toNotificationItem(notification: Notification): DynamoItem {
  return {
    ...(notification.metadata ?? {}),
    ...Keys.notification(notification.userId, notification.createdAt, notification.id),
    id: notification.id,
    type: notification.type,
    title: notification.title,
    message: notification.message,
    url: notification.url,
    read: notification.read,
    createdAt: notification.createdAt,
  };
}
