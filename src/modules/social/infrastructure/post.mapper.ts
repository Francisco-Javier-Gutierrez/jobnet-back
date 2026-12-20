import { extractIdFromPk, Keys, Prefix } from "../../../shared/db/keys";
import type { Post } from "../domain/social";

type DynamoItem = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/** Tolerant reader accepting canonical and legacy post fields. */
export function fromPostItem(item: DynamoItem): Post {
  const pk = str(item.PK);
  return {
    id: str(item.id) || str(item.uniqueId) || extractIdFromPk(pk, Prefix.POST),
    author: str(item.author) || "Anónimo",
    authorUuid: str(item.authorUuid) || "",
    role: str(item.role) || "Candidato",
    authorAvatar: str(item.authorAvatar) || str(item.fotoPerfil) || undefined,
    content: str(item.content),
    media: str(item.media) || undefined,
    pdfUrl: str(item.pdfUrl) || undefined,
    pdfName: str(item.pdfName) || undefined,
    createdAt: str(item.createdAt),
    counters: {
      likes: num(item.likesCount ?? item.likes, 0),
      bookmarks: num(item.bookmarksCount ?? item.bookmarks, 0),
      comments: num(item.commentsCount ?? item.comments, 0),
      shares: num(item.sharesCount ?? item.shares, 0),
    },
  };
}

/** Canonical writer with GSI1 (POSTS#<authorUuid> / POST#<id>). */
export function toPostItem(post: Post): DynamoItem {
  return {
    ...Keys.post(post.id),
    ...Keys.postIndex(post.authorUuid || "anonymous", post.id),
    id: post.id,
    author: post.author,
    authorUuid: post.authorUuid,
    role: post.role,
    ...(post.authorAvatar ? { authorAvatar: post.authorAvatar } : {}),
    content: post.content,
    ...(post.media ? { media: post.media } : {}),
    ...(post.pdfUrl ? { pdfUrl: post.pdfUrl } : {}),
    ...(post.pdfName ? { pdfName: post.pdfName } : {}),
    createdAt: post.createdAt,
    likesCount: post.counters.likes,
    bookmarksCount: post.counters.bookmarks,
    commentsCount: post.counters.comments,
    sharesCount: post.counters.shares,
  };
}
