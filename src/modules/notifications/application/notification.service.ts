import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { logger } from "../../../shared/logging";
import { createUserNotification } from "../../../utils/webPushService";
import type { CreateNotificationDeps } from "../../../utils/webPushService";

const log = logger.child({ module: "notifications.service" });

/** Maximum persisted/pushed message length before ellipsis truncation. */
export const NOTIFICATION_MESSAGE_MAX_LENGTH = 120;

export interface NotificationInput {
  userId: string;
  title: string;
  message: string;
  type?: string;
  url?: string;
  extra?: Record<string, unknown>;
}

/** Pure truncation helper so notification persistence and push stay consistent. */
export function truncateNotificationMessage(
  message: string,
  maxLength: number = NOTIFICATION_MESSAGE_MAX_LENGTH,
): string {
  if (!message || message.length <= maxLength) return message;
  return `${message.substring(0, Math.max(0, maxLength - 3))}...`;
}

export interface NotificationServiceDeps {
  client?: DynamoDBDocumentClient;
  tableName?: string;
}

/**
 * Single application entry point for creating in-app + Web Push notifications.
 * Delegates delivery to the legacy gateway during the F6 transition so existing
 * transports, mocks and retry/cleanup semantics remain untouched.
 */
export class NotificationService {
  constructor(private readonly deps: NotificationServiceDeps = {}) {}

  async create(input: NotificationInput): Promise<string> {
    const extra = input.extra ?? {};
    const deliveryDeps: CreateNotificationDeps = {
      ...(this.deps.client ? { client: this.deps.client } : {}),
      ...(this.deps.tableName ? { tableName: this.deps.tableName } : {}),
    };
    try {
      const params = {
        userId: input.userId,
        title: input.title,
        message: truncateNotificationMessage(input.message),
        type: input.type ?? "system",
        url: input.url ?? "/notifications",
        extra,
      };
      return deliveryDeps.client || deliveryDeps.tableName
        ? await createUserNotification(params, deliveryDeps)
        : await createUserNotification(params);
    } catch (error) {
      log.error("Failed to create user notification", {
        userId: input.userId,
        type: input.type ?? "system",
        error: error instanceof Error ? error.message : String(error),
      });
      return "";
    }
  }
}

export const notificationService = new NotificationService();
