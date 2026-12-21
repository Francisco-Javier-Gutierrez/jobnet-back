import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { logger } from "../../../shared/logging";
import { NotificationService } from "./notification.service";

export interface OfflineNotificationInput {
  userId: string;
  title: string;
  message: string;
  url?: string;
}

export interface OfflineNotificationDeps {
  client: DynamoDBDocumentClient;
  tableName: string;
}

const log = logger.child({ module: "notifications.offline" });

/** Truncates chat push/offline previews to the legacy 80-character limit. */
export function truncateOfflineMessage(message: string): string {
  if (message && message.length > 80) return `${message.substring(0, 80)}...`;
  return message || "Tienes un nuevo mensaje.";
}

/**
 * Persists an offline chat notification through the canonical NotificationService
 * (canonical `url` field + Web Push) while preserving the 80-character preview.
 */
export async function createOfflineChatNotification(
  input: OfflineNotificationInput,
  deps: OfflineNotificationDeps = getRepositoryDeps(),
): Promise<void> {
  try {
    const service = new NotificationService({
      client: deps.client,
      tableName: deps.tableName,
    });
    await service.create({
      userId: input.userId,
      title: input.title,
      message: truncateOfflineMessage(input.message),
      type: "comment",
      url: input.url || "/notifications",
    });
  } catch (err: unknown) {
    log.error("Error creating offline notification", {
      userId: input.userId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
