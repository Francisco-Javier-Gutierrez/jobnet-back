import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { docClient, tableName } from "../handlers/moderator/common";
import { notificationService } from "../modules/notifications/application/notification.service";

export interface ModeratorNotificationPayload {
  title: string;
  message: string;
  url?: string;
  type: string;
  data?: Record<string, any>;
}

/**
 * Dispatches an in-app persistent notification and Web Push alert
 * to all active platform Moderators and Administrators.
 */
export async function notifyAllModerators(
  payload: ModeratorNotificationPayload,
): Promise<string[]> {
  const notifiedModeratorIds: string[] = [];

  try {
    // 1. Query all active Moderators and Admins from DynamoDB via GSI1
    const moderatorQueries = [
      "ROLE#MODERATOR#STATUS#ACTIVO",
      "ROLE#MODERADOR#STATUS#ACTIVO",
      "ROLE#ADMIN#STATUS#ACTIVO",
    ];

    const moderatorItems: any[] = [];

    for (const sk of moderatorQueries) {
      try {
        const res = await docClient.send(
          new QueryCommand({
            TableName: tableName,
            IndexName: "GSI1",
            KeyConditionExpression: "GSI1PK = :gsiPk AND GSI1SK = :gsiSk",
            ExpressionAttributeValues: {
              ":gsiPk": "PROFILE",
              ":gsiSk": sk,
            },
          }),
        );
        if (res.Items) {
          moderatorItems.push(...res.Items);
        }
      } catch (err) {
        console.warn(`Query for GSI1SK ${sk} warning:`, err);
      }
    }

    // Deduplicate by user ID
    const uniqueModeratorMap = new Map<string, any>();
    for (const item of moderatorItems) {
      const modId = item.id || item.PK?.replace("USER#", "");
      if (modId && !uniqueModeratorMap.has(modId)) {
        uniqueModeratorMap.set(modId, item);
      }
    }

    // 2. Dispatch In-app notification & Web Push to each moderator
    for (const modId of uniqueModeratorMap.keys()) {
      try {
        const notifId = await notificationService.create({
          userId: modId,
          title: payload.title,
          message: payload.message,
          type: payload.type,
          url: payload.url || "/mod/support",
          extra: payload.data || {},
        });
        if (notifId) {
          notifiedModeratorIds.push(modId);
        }
      } catch (err) {
        console.error(`Error saving notification for moderator ${modId}:`, err);
      }
    }
  } catch (error) {
    console.error("Error in notifyAllModerators:", error);
  }

  return notifiedModeratorIds;
}
