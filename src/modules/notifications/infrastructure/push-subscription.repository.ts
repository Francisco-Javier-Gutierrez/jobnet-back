import { createHash } from "node:crypto";
import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import { nowIso } from "../../../shared/time";
import type { PushSubscription, PushSubscriptionKeys } from "../domain/notification";

type DynamoItem = Record<string, unknown>;

export const hashPushEndpoint = (endpoint: string): string =>
  createHash("sha256").update(endpoint).digest("hex");

const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function fromPushSubscriptionItem(item: DynamoItem, userId?: string): PushSubscription {
  const pk = str(item.PK);
  const sk = str(item.SK);
  const resolvedUserId = userId || (pk.includes("#") ? pk.slice(pk.indexOf("#") + 1) : "");
  const keys =
    item.keys && typeof item.keys === "object" ? (item.keys as Record<string, unknown>) : {};
  return {
    userId: resolvedUserId,
    endpointHash: str(item.endpointHash) || (sk.includes("#") ? sk.slice(sk.indexOf("#") + 1) : ""),
    endpoint: str(item.endpoint),
    keys: { p256dh: str(keys.p256dh), auth: str(keys.auth) },
    userAgent: str(item.userAgent) || "unknown",
    createdAt: str(item.createdAt),
    updatedAt: str(item.updatedAt) || str(item.createdAt),
  };
}

export class PushSubscriptionRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  async save(
    userId: string,
    subscription: { endpoint: string; keys: PushSubscriptionKeys },
    userAgent = "unknown",
  ): Promise<PushSubscription> {
    const now = nowIso();
    const endpointHash = hashPushEndpoint(subscription.endpoint);
    const record: PushSubscription = {
      userId,
      endpointHash,
      endpoint: subscription.endpoint,
      keys: subscription.keys,
      userAgent,
      createdAt: now,
      updatedAt: now,
    };
    await this.put({
      ...Keys.pushSubscription(userId, endpointHash),
      GSI1PK: Prefix.PUSH_SUBSCRIBERS_INDEX,
      GSI1SK: `${userId}#${endpointHash}`,
      endpointHash,
      endpoint: record.endpoint,
      keys: record.keys,
      userAgent: record.userAgent,
      createdAt: now,
      updatedAt: now,
    });
    return record;
  }

  async listByUser(userId: string): Promise<PushSubscription[]> {
    const items = await this.queryAll<DynamoItem>({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.user(userId).PK,
        ":prefix": "PUSH_SUB#",
      },
    });
    return items.map((item) => fromPushSubscriptionItem(item, userId));
  }

  async removeByEndpoint(userId: string, endpoint: string): Promise<void> {
    if (!endpoint) return;
    await this.delete(Keys.pushSubscription(userId, hashPushEndpoint(endpoint)));
  }
}
