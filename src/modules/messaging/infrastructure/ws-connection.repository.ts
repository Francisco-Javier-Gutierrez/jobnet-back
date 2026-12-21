import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys, WS_CONNECTION_SK_PREFIX } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import { nowIso } from "../../../shared/time";
import type { WsConnection } from "../domain/messaging";

const CONNECTION_SK_PREFIX = WS_CONNECTION_SK_PREFIX;
const str = (value: unknown): string => (typeof value === "string" ? value : "");

export class WsConnectionRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  async saveConnection(connection: WsConnection): Promise<void> {
    const createdAt = connection.createdAt || nowIso();
    await this.put({
      ...Keys.wsConnection(connection.connectionId),
      userId: connection.userId,
      role: connection.role || "",
      isModerator: Boolean(connection.isModerator),
      createdAt,
    });
    await this.put({
      ...Keys.userWsConnection(connection.userId, connection.connectionId),
      userId: connection.userId,
      createdAt,
    });
    if (connection.isModerator) {
      await this.put({
        ...Keys.moderatorWsConnection(connection.connectionId),
        userId: connection.userId,
        createdAt,
      });
    }
  }

  async removeConnection(connectionId: string): Promise<void> {
    const lookup = await this.get<Record<string, unknown>>(Keys.wsConnection(connectionId));
    if (lookup) {
      const userId = str(lookup.userId);
      if (userId) {
        await this.delete(Keys.userWsConnection(userId, connectionId));
      }
    }
    await this.delete(Keys.moderatorWsConnection(connectionId));
    await this.delete(Keys.wsConnection(connectionId));
  }

  async listConnectionsForUser(userId: string): Promise<WsConnection[]> {
    const items = await this.queryAll<Record<string, unknown>>({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.user(userId).PK,
        ":prefix": CONNECTION_SK_PREFIX,
      },
    });
    return items.map((item) => ({
      connectionId: str(item.SK).slice(CONNECTION_SK_PREFIX.length),
      userId,
      createdAt: str(item.createdAt),
    }));
  }

  async listModeratorConnections(): Promise<WsConnection[]> {
    const items = await this.queryAll<Record<string, unknown>>({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.moderatorGroupPk(),
        ":prefix": CONNECTION_SK_PREFIX,
      },
    });
    return items.map((item) => ({
      connectionId: str(item.SK).slice(CONNECTION_SK_PREFIX.length),
      userId: str(item.userId),
      createdAt: str(item.createdAt),
      isModerator: true,
    }));
  }
}
