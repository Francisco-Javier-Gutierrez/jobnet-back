import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import { InteractionTargetType } from "../domain/social";
import type { Comment, TargetInteractions } from "../domain/social";

type DynamoItem = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");

export class InteractionRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  private targetPk(targetType: InteractionTargetType, targetId: string): string {
    return targetType === InteractionTargetType.POST
      ? Keys.post(targetId).PK
      : Keys.vacancy(targetId).PK;
  }

  private likeKey(targetType: InteractionTargetType, targetId: string, userId: string) {
    return targetType === InteractionTargetType.POST
      ? Keys.postLike(targetId, userId)
      : Keys.vacancyLike(targetId, userId);
  }

  private bookmarkKey(targetType: InteractionTargetType, targetId: string, userId: string) {
    return targetType === InteractionTargetType.POST
      ? Keys.postBookmark(targetId, userId)
      : Keys.vacancyBookmark(targetId, userId);
  }

  private commentKey(
    targetType: InteractionTargetType,
    targetId: string,
    createdAt: string,
    commentId?: string,
  ) {
    return targetType === InteractionTargetType.POST
      ? Keys.postComment(targetId, createdAt, commentId)
      : Keys.vacancyComment(targetId, createdAt, commentId);
  }

  async hasLike(
    targetType: InteractionTargetType,
    targetId: string,
    userId: string,
  ): Promise<boolean> {
    return (await this.get(this.likeKey(targetType, targetId, userId))) !== null;
  }

  async addLike(
    targetType: InteractionTargetType,
    targetId: string,
    userId: string,
    createdAt: string,
  ): Promise<void> {
    await this.put({ ...this.likeKey(targetType, targetId, userId), createdAt });
  }

  async removeLike(
    targetType: InteractionTargetType,
    targetId: string,
    userId: string,
  ): Promise<void> {
    await this.delete(this.likeKey(targetType, targetId, userId));
  }

  async hasBookmark(
    targetType: InteractionTargetType,
    targetId: string,
    userId: string,
  ): Promise<boolean> {
    return (await this.get(this.bookmarkKey(targetType, targetId, userId))) !== null;
  }

  async addBookmark(
    targetType: InteractionTargetType,
    targetId: string,
    userId: string,
    createdAt: string,
  ): Promise<void> {
    await this.put({ ...this.bookmarkKey(targetType, targetId, userId), createdAt });
  }

  async removeBookmark(
    targetType: InteractionTargetType,
    targetId: string,
    userId: string,
  ): Promise<void> {
    await this.delete(this.bookmarkKey(targetType, targetId, userId));
  }

  async addComment(comment: Comment): Promise<void> {
    const key = this.commentKey(
      comment.targetType,
      comment.targetId,
      comment.createdAt,
      comment.id || undefined,
    );
    await this.put({
      ...key,
      id: comment.id || key.SK,
      targetType: comment.targetType,
      targetId: comment.targetId,
      author: comment.author,
      content: comment.content,
      ...(comment.parentId ? { parentId: comment.parentId } : {}),
      createdAt: comment.createdAt,
      isDeleted: comment.isDeleted,
    });
  }

  async softDeleteComment(
    targetType: InteractionTargetType,
    targetId: string,
    commentId: string,
  ): Promise<void> {
    await this.update(
      { PK: this.targetPk(targetType, targetId), SK: commentId },
      { content: "Comentario no disponible", author: "Eliminado", isDeleted: true },
    );
  }

  /** Reads likes, bookmarks and comments for a target from a single partition Query. */
  async listTargetInteractions(
    targetType: InteractionTargetType,
    targetId: string,
  ): Promise<TargetInteractions> {
    const items = await this.queryAll<DynamoItem>({
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": this.targetPk(targetType, targetId) },
    });

    const likes: string[] = [];
    const bookmarks: string[] = [];
    const comments: Comment[] = [];

    for (const item of items) {
      const sk = str(item.SK);
      if (sk.startsWith("LIKE#")) {
        likes.push(sk.slice("LIKE#".length));
      } else if (sk.startsWith("BOOKMARK#")) {
        bookmarks.push(sk.slice("BOOKMARK#".length));
      } else if (sk.startsWith("COMMENT#")) {
        comments.push({
          id: sk,
          targetType,
          targetId,
          author: str(item.author) || "Usuario",
          content: str(item.content),
          ...(str(item.parentId) ? { parentId: str(item.parentId) } : {}),
          createdAt: str(item.createdAt) || sk.replace(/^COMMENT#/, ""),
          isDeleted: item.isDeleted === true,
        });
      }
    }

    return { likes, bookmarks, comments };
  }
}
