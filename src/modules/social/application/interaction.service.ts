import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { newId } from "../../../shared/ids";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import { notificationService } from "../../notifications/application/notification.service";
import { InteractionTargetType } from "../domain/social";
import { updateInteractionCounter } from "./counters";

type DynamoRecord = Record<string, unknown>;

const log = logger.child({ module: "social.interactions" });
const COMMENT_SK_PREFIX = "COMMENT#";
const str = (value: unknown): string => (typeof value === "string" ? value : "");

export interface InteractionDeps {
  client: DynamoDBDocumentClient;
  tableName: string;
}

export type ReactionKind = "LIKE" | "BOOKMARK";

export interface ToggleReactionResult {
  active: boolean;
}

export interface CreateCommentInput {
  targetType: InteractionTargetType;
  targetId: string;
  author: string;
  authorUuid?: string;
  content: string;
  parentId?: string;
}

export interface CreatedComment {
  id: string;
  parentId: string | null;
  user: string;
  text: string;
  createdAt: string;
}

export interface DeleteCommentInput {
  targetType: InteractionTargetType;
  targetId: string;
  commentId: string;
  callerId?: string;
  privileged?: boolean;
  legacyBypass?: boolean;
}

export type DeleteCommentOutcome =
  | { kind: "not_found" }
  | { kind: "forbidden" }
  | {
      kind: "deleted";
      action: "DELETED_REPLY" | "DELETED_PARENT" | "SOFT_DELETED_PARENT";
      isDeleted?: boolean;
    };

export interface ShareResult {
  sharesCount: number;
}

const targetPk = (targetType: InteractionTargetType, targetId: string): string =>
  targetType === InteractionTargetType.POST ? Keys.post(targetId).PK : Keys.vacancy(targetId).PK;

const targetKey = (targetType: InteractionTargetType, targetId: string) =>
  targetType === InteractionTargetType.POST ? Keys.post(targetId) : Keys.vacancy(targetId);

const reactionKey = (
  targetType: InteractionTargetType,
  targetId: string,
  userId: string,
  kind: ReactionKind,
) => {
  if (targetType === InteractionTargetType.POST) {
    return kind === "LIKE" ? Keys.postLike(targetId, userId) : Keys.postBookmark(targetId, userId);
  }
  return kind === "LIKE"
    ? Keys.vacancyLike(targetId, userId)
    : Keys.vacancyBookmark(targetId, userId);
};

/**
 * Generic interaction service shared by POST and VACANCY targets.
 * Centralizes likes, bookmarks, comments, shares, atomic counters and author notifications.
 */
export class InteractionService {
  private readonly client: DynamoDBDocumentClient;
  private readonly tableName: string;

  constructor(deps: InteractionDeps = getRepositoryDeps()) {
    this.client = deps.client;
    this.tableName = deps.tableName;
  }

  async toggleReaction(
    targetType: InteractionTargetType,
    targetId: string,
    userId: string,
    kind: ReactionKind,
  ): Promise<ToggleReactionResult | null> {
    const target = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: targetKey(targetType, targetId) }),
    );
    if (!target.Item) return null;

    const key = reactionKey(targetType, targetId, userId, kind);
    const existing = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: key }),
    );
    const counterField = kind === "LIKE" ? "likesCount" : "bookmarksCount";

    if (existing.Item) {
      try {
        await this.client.send(
          new DeleteCommand({
            TableName: this.tableName,
            Key: key,
            ConditionExpression: "attribute_exists(PK)",
          }),
        );
      } catch (error: unknown) {
        if (error instanceof Error && error.name === "ConditionalCheckFailedException") {
          return { active: false };
        }
        throw error;
      }
      await updateInteractionCounter(
        this.client,
        this.tableName,
        targetPk(targetType, targetId),
        counterField,
        -1,
      );
      return { active: false };
    }

    const item: DynamoRecord = { ...key, fechaInteraccion: nowIso() };
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: item,
          ConditionExpression: "attribute_not_exists(PK)",
        }),
      );
    } catch (error: unknown) {
      if (error instanceof Error && error.name === "ConditionalCheckFailedException") {
        return { active: true };
      }
      throw error;
    }
    await updateInteractionCounter(
      this.client,
      this.tableName,
      targetPk(targetType, targetId),
      counterField,
      1,
    );

    if (targetType === InteractionTargetType.POST && kind === "LIKE") {
      await this.notifyPostLike(targetId, userId);
    }
    return { active: true };
  }

  private async notifyPostLike(postId: string, likerUserId: string): Promise<void> {
    try {
      const postRes = await this.client.send(
        new GetCommand({ TableName: this.tableName, Key: Keys.post(postId) }),
      );
      const post = (postRes.Item ?? {}) as DynamoRecord;
      const authorUuid = str(post.authorUuid);
      if (authorUuid && authorUuid !== likerUserId) {
        await notificationService.create({
          userId: authorUuid,
          title: "Le ha gustado tu publicación ❤️",
          message: "A un usuario de JobNet le gustó tu publicación en el feed.",
          type: "like",
          url: `/posts/${postId}`,
          extra: { postId },
        });
      }
    } catch (error: unknown) {
      log.warn("Could not notify post author on like", {
        postId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async createComment(input: CreateCommentInput): Promise<CreatedComment | null> {
    const target = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: targetKey(input.targetType, input.targetId) }),
    );
    if (!target.Item) return null;

    const createdAt = nowIso();
    const commentId = newId();
    const key =
      input.targetType === InteractionTargetType.POST
        ? Keys.postComment(input.targetId, createdAt, commentId)
        : Keys.vacancyComment(input.targetId, createdAt, commentId);

    const commentItem: DynamoRecord = {
      ...key,
      author: input.author || "Usuario Anónimo",
      ...(input.authorUuid ? { authorUuid: input.authorUuid } : {}),
      content: input.content,
      ...(input.parentId ? { parentId: input.parentId } : {}),
      createdAt,
    };

    await this.client.send(new PutCommand({ TableName: this.tableName, Item: commentItem }));
    await updateInteractionCounter(this.client, this.tableName, key.PK, "commentsCount", 1);

    await this.notifyTargetOwner(input, createdAt, commentItem);
    return {
      id: key.SK,
      parentId: input.parentId ?? null,
      user: input.author || "Usuario Anónimo",
      text: input.content,
      createdAt,
    };
  }

  private async notifyTargetOwner(
    input: CreateCommentInput,
    createdAt: string,
    commentItem: DynamoRecord,
  ): Promise<void> {
    try {
      if (input.targetType === InteractionTargetType.POST) {
        const postRes = await this.client.send(
          new GetCommand({ TableName: this.tableName, Key: Keys.post(input.targetId) }),
        );
        const authorUuid = str((postRes.Item as DynamoRecord | undefined)?.authorUuid);
        if (authorUuid && authorUuid !== input.authorUuid) {
          await notificationService.create({
            userId: authorUuid,
            title: "Nuevo comentario en tu publicación 💬",
            message: `${input.author || "Alguien"} comentó: "${input.content.substring(0, 80)}"`,
            type: "comment",
            url: `/posts/${input.targetId}`,
            extra: { postId: input.targetId },
          });
        }
        return;
      }

      const jobRes = await this.client.send(
        new GetCommand({ TableName: this.tableName, Key: Keys.vacancy(input.targetId) }),
      );
      const job = (jobRes.Item ?? {}) as DynamoRecord;
      const targetCompany = str(job.empresaUuid) || str(job.companyId);
      const jobTitle = str(job.titulo) || str(job.title) || "tu vacante";
      if (targetCompany) {
        await notificationService.create({
          userId: targetCompany,
          title: "Nuevo comentario en tu vacante 💬",
          message: `${input.author || "Un candidato"} comentó en "${jobTitle}": "${input.content.substring(0, 80)}"`,
          type: "comment",
          url: `/jobs/${input.targetId}`,
          extra: { jobId: input.targetId },
        });
      }
    } catch (error: unknown) {
      log.warn("Could not notify target owner on comment", {
        targetType: input.targetType,
        targetId: input.targetId,
        createdAt,
        hasAuthorUuid: Boolean(commentItem.authorUuid),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async deleteComment(input: DeleteCommentInput): Promise<DeleteCommentOutcome> {
    const pk = targetPk(input.targetType, input.targetId);
    if (!input.commentId.startsWith(COMMENT_SK_PREFIX) && !input.legacyBypass) {
      return { kind: "not_found" };
    }
    const items: DynamoRecord[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const postItems = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: "PK = :pk",
          ExpressionAttributeValues: { ":pk": pk },
          ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
        }),
      );
      if (postItems.Items?.length) items.push(...(postItems.Items as DynamoRecord[]));
      exclusiveStartKey = postItems.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);
    const targetComment = items.find((item) => item.SK === input.commentId);
    if (!targetComment) return { kind: "not_found" };

    const commentAuthor = str(targetComment.authorUuid);
    if (
      !input.legacyBypass &&
      !input.privileged &&
      (!commentAuthor || commentAuthor !== input.callerId)
    ) {
      return { kind: "forbidden" };
    }

    if (targetComment.parentId) {
      await this.client.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: { PK: pk, SK: input.commentId },
        }),
      );
      await updateInteractionCounter(this.client, this.tableName, pk, "commentsCount", -1);
      return { kind: "deleted", action: "DELETED_REPLY" };
    }

    const hasChildren = items.some(
      (item) =>
        str(item.SK).startsWith(COMMENT_SK_PREFIX) &&
        item.parentId === input.commentId &&
        !item.isDeleted,
    );

    if (hasChildren) {
      await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: pk, SK: input.commentId },
          UpdateExpression:
            "SET content = :deletedText, author = :deletedAuthor, isDeleted = :isDeleted",
          ExpressionAttributeValues: {
            ":deletedText": "Comentario no disponible",
            ":deletedAuthor": "Eliminado",
            ":isDeleted": true,
          },
        }),
      );
      await updateInteractionCounter(this.client, this.tableName, pk, "commentsCount", -1);
      return { kind: "deleted", action: "SOFT_DELETED_PARENT", isDeleted: true };
    }

    await this.client.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { PK: pk, SK: input.commentId },
      }),
    );
    await updateInteractionCounter(this.client, this.tableName, pk, "commentsCount", -1);
    return { kind: "deleted", action: "DELETED_PARENT" };
  }

  async shareTarget(targetType: InteractionTargetType, targetId: string): Promise<ShareResult | null> {
    try {
      const result = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: targetKey(targetType, targetId),
          UpdateExpression: "ADD sharesCount :inc",
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeValues: { ":inc": 1 },
          ReturnValues: "UPDATED_NEW",
        }),
      );
      const attrs = (result.Attributes ?? {}) as DynamoRecord;
      const sharesCount =
        typeof attrs.sharesCount === "number" && Number.isFinite(attrs.sharesCount)
          ? attrs.sharesCount
          : 1;
      return { sharesCount };
    } catch (error: unknown) {
      if (error instanceof Error && error.name === "ConditionalCheckFailedException") {
        return null;
      }
      throw error;
    }
  }
}

export const interactionService = new InteractionService();
