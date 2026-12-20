import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { extractIdFromPk, Prefix } from "../../../shared/db/keys";
import { nowIso } from "../../../shared/time";

type DynamoRecord = Record<string, unknown>;

export interface EnrichedPostComment {
  id: string;
  parentId: string | null;
  user: string;
  text: string;
  createdAt: string;
  isDeleted: boolean;
}

export interface EnrichedPost {
  uniqueId: string;
  author: string;
  role: string;
  authorUuid: string;
  fotoPerfil?: string;
  content: string;
  media?: string;
  pdfUrl?: string;
  pdfName?: string;
  createdAt: string;
  sharesCount: number;
  likesCount: number;
  bookmarksCount: number;
  commentsCount: number;
  likesList: string[];
  bookmarksList: string[];
  comments: EnrichedPostComment[];
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const optionalStr = (value: unknown): string | undefined => str(value) || undefined;

/** Fetches and enriches post metadata records with their likes, bookmarks and comments. */
export async function enrichPostsWithRelations(
  posts: DynamoRecord[],
  client: DynamoDBDocumentClient,
  table: string,
): Promise<EnrichedPost[]> {
  if (!posts.length) return [];

  return await Promise.all(
    posts.map(async (post) => {
      const pk = str(post.PK);
      const postUuid = extractIdFromPk(pk, Prefix.POST);
      const result = await client.send(
        new QueryCommand({
          TableName: table,
          KeyConditionExpression: "PK = :pk",
          ExpressionAttributeValues: { ":pk": pk },
        }),
      );
      const items = (result.Items ?? []) as DynamoRecord[];
      const likesList: string[] = [];
      const bookmarksList: string[] = [];
      const comments: EnrichedPostComment[] = [];

      for (const item of items) {
        const sk = str(item.SK);
        if (sk.startsWith("LIKE#")) {
          likesList.push(sk.replace("LIKE#", ""));
        } else if (sk.startsWith("BOOKMARK#")) {
          bookmarksList.push(sk.replace("BOOKMARK#", ""));
        } else if (sk.startsWith("COMMENT#")) {
          comments.push({
            id: sk,
            parentId: optionalStr(item.parentId) ?? null,
            user: str(item.author) || "Usuario",
            text: str(item.content),
            createdAt: str(item.createdAt) || sk.replace("COMMENT#", ""),
            isDeleted: item.isDeleted === true,
          });
        }
      }

      const resolvedLikesCount =
        typeof post.likesCount === "number"
          ? Math.max(post.likesCount, likesList.length)
          : likesList.length;
      const resolvedBookmarksCount =
        typeof post.bookmarksCount === "number"
          ? Math.max(post.bookmarksCount, bookmarksList.length)
          : bookmarksList.length;
      const resolvedCommentsCount =
        typeof post.commentsCount === "number"
          ? Math.max(post.commentsCount, comments.length)
          : comments.length;
      const fotoPerfil = optionalStr(post.fotoPerfil) ?? optionalStr(post.authorAvatar);

      return {
        uniqueId: postUuid,
        author: str(post.author) || "Anónimo",
        role: str(post.role) || "Candidato",
        authorUuid: str(post.authorUuid),
        ...(fotoPerfil ? { fotoPerfil } : {}),
        content: str(post.content),
        ...(optionalStr(post.media) ? { media: optionalStr(post.media) } : {}),
        ...(optionalStr(post.pdfUrl) ? { pdfUrl: optionalStr(post.pdfUrl) } : {}),
        ...(optionalStr(post.pdfName) ? { pdfName: optionalStr(post.pdfName) } : {}),
        createdAt: str(post.createdAt) || nowIso(),
        sharesCount: typeof post.sharesCount === "number" ? post.sharesCount : 0,
        likesCount: resolvedLikesCount,
        bookmarksCount: resolvedBookmarksCount,
        commentsCount: resolvedCommentsCount,
        likesList,
        bookmarksList,
        comments,
      };
    }),
  );
}
