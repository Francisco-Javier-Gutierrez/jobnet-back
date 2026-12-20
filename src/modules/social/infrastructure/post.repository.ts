import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import type { Post } from "../domain/social";
import { fromPostItem, toPostItem } from "./post.mapper";

export class PostRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  async getById(postId: string): Promise<Post | null> {
    const item = await this.get<Record<string, unknown>>(Keys.post(postId));
    return item ? fromPostItem(item) : null;
  }

  async save(post: Post): Promise<void> {
    await this.put(toPostItem(post));
  }

  async deleteById(postId: string): Promise<void> {
    await this.delete(Keys.post(postId));
  }

  async updateFields(postId: string, fields: Record<string, unknown>): Promise<Post | null> {
    const updated = await this.update<Record<string, unknown>>(Keys.post(postId), fields);
    return updated ? fromPostItem(updated) : null;
  }

  async listByAuthor(authorUuid: string, limit = 20): Promise<Post[]> {
    const page = await this.queryPage<Record<string, unknown>>({
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :postPrefix)",
      ExpressionAttributeValues: {
        ":pk": `${Prefix.POSTS_INDEX}#${authorUuid}`,
        ":postPrefix": `${Prefix.POST}#`,
      },
      ScanIndexForward: false,
      Limit: limit,
    });
    return page.items.map(fromPostItem);
  }
}
