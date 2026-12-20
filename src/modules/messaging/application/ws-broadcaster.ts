import { DeleteCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { PostToConnectionCommand } from "@aws-sdk/client-apigatewaymanagementapi";
import { getFreshEnv } from "../../../config/env";
import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { getApiGatewayManagementClient } from "../../../infrastructure/aws/apigw-ws.client";
import { isGoneError } from "../../../shared/db/errors";
import {
  extractIdFromPk,
  hasPkPrefix,
  Keys,
  Prefix,
  WS_CONNECTION_SK_PREFIX,
} from "../../../shared/db/keys";
import { logger } from "../../../shared/logging";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

type DynamoRecord = Record<string, unknown>;

export interface WsEventContext {
  requestContext?: {
    stage?: string;
    domainName?: string;
    connectionId?: string;
    authorizer?: { principalId?: string; role?: string } | null;
  };
}

export interface BroadcastDeps {
  client: DynamoDBDocumentClient;
  tableName: string;
}

export interface BroadcastOptions {
  excludeConnectionId?: string;
  excludeUserId?: string;
  cleanupConnectionMetadata?: boolean;
}

export interface BroadcastResult {
  delivered: number;
  connectionsByTarget: Record<string, boolean>;
}

const log = logger.child({ module: "messaging.ws-broadcaster" });
const str = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * Resolves the API Gateway Management API endpoint for WebSocket pushes.
 * Prefers the requestContext domain/stage, falling back to configured WS_API_ID.
 */
export function resolveWsEndpoint(event?: WsEventContext | null): string {
  const env = getFreshEnv();
  if (env.isOffline) return "http://localhost:3002";

  const wsApiId = env.wsApiId || "v9b53l2zr2";
  let stage = event?.requestContext?.stage || "prod";
  if (stage === "production" || !stage) stage = "prod";
  const domainName = event?.requestContext?.domainName;
  if (domainName && domainName.includes(wsApiId)) {
    return `https://${domainName}/${stage}`;
  }
  return `https://${wsApiId}.execute-api.${env.awsRegion}.amazonaws.com/${stage}`;
}

/**
 * Shared WebSocket fan-out used by chat, appeals, support and moderation events.
 * Queries connection mappings per target PK, skips excluded sender connections,
 * cleans up Gone (410) connections and reports per-target connectivity.
 */
export class WebSocketBroadcaster {
  private readonly client: DynamoDBDocumentClient;
  private readonly tableName: string;

  constructor(deps: BroadcastDeps = getRepositoryDeps()) {
    this.client = deps.client;
    this.tableName = deps.tableName;
  }

  async postToConnections(
    targetPkKeys: string[],
    payload: unknown,
    options: BroadcastOptions = {},
    event?: WsEventContext | null,
  ): Promise<BroadcastResult> {
    const result: BroadcastResult = { delivered: 0, connectionsByTarget: {} };
    const pending: Array<{ pkKey: string; connectionId: string }> = [];

    for (const pkKey of targetPkKeys) {
      const connRes = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
          ExpressionAttributeValues: {
            ":pk": pkKey,
            ":skPrefix": WS_CONNECTION_SK_PREFIX,
          },
        }),
      );
      const items = (connRes.Items ?? []) as DynamoRecord[];
      result.connectionsByTarget[pkKey] = items.length > 0;

      for (const item of items) {
        const sk = str(item.SK);
        const connectionId = sk.startsWith(WS_CONNECTION_SK_PREFIX)
          ? sk.slice(WS_CONNECTION_SK_PREFIX.length)
          : sk.replace(/^WS_CONNECTION#/, "");
        if (!connectionId) continue;
        const userId =
          str(item.userId) ||
          (hasPkPrefix(pkKey, Prefix.USER) ? extractIdFromPk(pkKey, Prefix.USER) : "");
        if (options.excludeConnectionId && connectionId === options.excludeConnectionId) {
          continue;
        }
        if (options.excludeUserId && userId && userId === options.excludeUserId) {
          continue;
        }
        pending.push({ pkKey, connectionId });
      }
    }

    if (pending.length === 0) return result;

    const wsClient = getApiGatewayManagementClient(resolveWsEndpoint(event));
    const data = Buffer.from(JSON.stringify(payload));

    await Promise.all(
      pending.map(async (target) => {
        try {
          await wsClient.send(
            new PostToConnectionCommand({
              ConnectionId: target.connectionId,
              Data: data,
            }),
          );
          result.delivered++;
        } catch (error: unknown) {
          if (isGoneError(error)) {
            try {
              await this.client.send(
                new DeleteCommand({
                  TableName: this.tableName,
                  Key: {
                    PK: target.pkKey,
                    SK: `${WS_CONNECTION_SK_PREFIX}${target.connectionId}`,
                  },
                }),
              );
              if (
                (options.cleanupConnectionMetadata ?? true) &&
                hasPkPrefix(target.pkKey, Prefix.USER)
              ) {
                await this.client.send(
                  new DeleteCommand({
                    TableName: this.tableName,
                    Key: Keys.wsConnection(target.connectionId),
                  }),
                );
              }
            } catch (cleanupError: unknown) {
              log.warn("Failed to clean up stale WS connection", {
                connectionId: target.connectionId,
                error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
              });
            }
          } else {
            log.warn("Failed to push WS message to connection", {
              connectionId: target.connectionId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }),
    );

    return result;
  }
}

export const webSocketBroadcaster = new WebSocketBroadcaster();
