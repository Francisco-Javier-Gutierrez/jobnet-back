/**
 * LEGACY FACADE: WS endpoint/offline notification helpers now live in
 * `src/modules/messaging/application/ws-broadcaster.ts` and
 * `src/modules/notifications/application/offline-notification.service.ts`.
 */
import { getEnv } from "../../config/env";
import { getDocumentClient } from "../../infrastructure/aws/dynamo.client";
import { buildCorsHeaders } from "../../shared/http/cors";
import { resolveWsEndpoint } from "../../modules/messaging/application/ws-broadcaster";
import { createOfflineChatNotification } from "../../modules/notifications/application/offline-notification.service";

const env = getEnv();

export const isOffline = env.isOffline;
export const tableName = env.dynamodbTable;
export const docClient = getDocumentClient();

export const getEndpoint = (event: unknown): string => resolveWsEndpoint(event as never);

export const createOfflineNotification = async (input: {
  userId: string;
  title: string;
  message: string;
  url?: string;
}): Promise<void> => createOfflineChatNotification(input);

export const corsHeaders = buildCorsHeaders();
