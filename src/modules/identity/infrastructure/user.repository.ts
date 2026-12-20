import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import type { UserProfile } from "../domain/user-profile";
import { fromUserProfileItem, toUserProfileItem } from "./user-profile.mapper";

export class UserRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  /** Returns the profile, or null if missing. */
  async getProfile(userId: string): Promise<UserProfile | null> {
    const item = await this.get<Record<string, unknown>>(Keys.profile(userId));
    return item ? fromUserProfileItem(item) : null;
  }

  /** Raw item access for legacy fields during the transition period. */
  async getRawProfile(userId: string): Promise<Record<string, unknown> | null> {
    return this.get<Record<string, unknown>>(Keys.profile(userId));
  }

  async saveProfile(profile: UserProfile): Promise<void> {
    await this.put(toUserProfileItem(profile));
  }

  async createProfileIfAbsent(profile: UserProfile): Promise<void> {
    await this.putIfAbsent(toUserProfileItem(profile));
  }

  async updateProfileFields(
    userId: string,
    fields: Record<string, unknown>,
  ): Promise<UserProfile | null> {
    const updated = await this.update<Record<string, unknown>>(Keys.profile(userId), fields);
    return updated ? fromUserProfileItem(updated) : null;
  }

  async listProfilesByRole(role: string, status?: string): Promise<UserProfile[]> {
    const keyPrefix = `ROLE#${role}#`;
    const items = await this.queryAll<Record<string, unknown>>({
      IndexName: "GSI1",
      KeyConditionExpression: status
        ? "GSI1PK = :pk AND GSI1SK = :sk"
        : "GSI1PK = :pk AND begins_with(GSI1SK, :prefix)",
      ExpressionAttributeValues: status
        ? { ":pk": Prefix.PROFILE_INDEX, ":sk": `${keyPrefix}STATUS#${status}` }
        : { ":pk": Prefix.PROFILE_INDEX, ":prefix": keyPrefix },
    });
    return items.map(fromUserProfileItem);
  }

  async listAllProfiles(limit = 100): Promise<UserProfile[]> {
    const page = await this.queryPage<Record<string, unknown>>({
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": Prefix.PROFILE_INDEX },
      Limit: limit,
    });
    return page.items.map(fromUserProfileItem);
  }
}
