import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { Keys } from "../../../shared/db/keys";
import { newId } from "../../../shared/ids";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import { sendPushToUser } from "../../../utils/webPushService";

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
 * Persists an offline chat notification (legacy shape `targetUrl`) and dispatches Web Push.
 * Kept separate from NotificationService during F7 to preserve the chat preview/truncation contract.
 */
export async function createOfflineChatNotification(
  input: OfflineNotificationInput,
  deps: OfflineNotificationDeps = getRepositoryDeps(),
): Promise<void> {
  try {
    const timestamp = nowIso();
    const notifId = newId();
    const bodyText = truncateOfflineMessage(input.message);

    await deps.client.send(
      new PutCommand({
        TableName: deps.tableName,
        Item: {
          ...Keys.user(input.userId),
          ...Keys.notification(input.userId, timestamp, notifId),
          id: notifId,
          type: "comment",
          title: input.title,
          message: bodyText,
          createdAt: timestamp,
          read: false,
          targetUrl: input.url || "/notifications",
        },
      }),
    );

    try {
      await sendPushToUser(input.userId, {
        title: input.title || "JobNet",
        body: bodyText,
        url: input.url || "/notifications",
      });
    } catch (pushErr: unknown) {
      log.error("Error sending offline push notification", {
        userId: input.userId,
        error: pushErr instanceof Error ? pushErr.message : String(pushErr),
      });
    }
  } catch (err: unknown) {
    log.error("Error creating offline notification", {
      userId: input.userId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
