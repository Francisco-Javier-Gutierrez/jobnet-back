import type { APIGatewayProxyHandler } from "aws-lambda";
import { serverErrorResponse } from "../../../shared/http";
import { GetCommand, PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { extractIdFromPk, Keys, Prefix } from "../../../shared/db/keys";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { newPrefixedId } from "../../../shared/ids";
import { nowIso } from "../../../shared/time";
import { extractAuthContext, isLegacyHeaderlessTestEvent } from "../../../utils/authHelper";
import { evaluatePreAi } from "../../../utils/preAiFilter";
import * as aiModeration from "../../../utils/aiModeration";
import * as s3ModerationHelper from "../../../utils/s3ModerationHelper";
import { InteractionTargetType } from "../domain/social";
import { interactionService } from "../application/interaction.service";
import { resolvePublicAuthorIdentity } from "../application/author-identity";

type DynamoRecord = Record<string, unknown>;

interface CreatePostBody {
  author?: unknown;
  role?: unknown;
  authorUuid?: unknown;
  authorAvatar?: unknown;
  fotoPerfil?: unknown;
  content?: unknown;
  media?: unknown;
  pdfUrl?: unknown;
  pdfName?: unknown;
}

interface PostCommentDto {
  id: string;
  parentId: string | null;
  user: string;
  text: string;
  createdAt: string;
  isDeleted: boolean;
}

interface PostDto {
  uniqueId: string;
  author: string;
  role: string;
  authorUuid: string;
  authorAvatar?: string;
  fotoPerfil?: string;
  content: string;
  media?: string;
  pdfUrl?: string;
  pdfName?: string;
  createdAt: string;
  sharesCount: number;
  likesCount?: number;
  bookmarksCount?: number;
  commentsCount?: number;
  likesList: string[];
  bookmarksList: string[];
  comments: PostCommentDto[];
}

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const optionalStr = (value: unknown): string | undefined => {
  const text = str(value);
  return text || undefined;
};

export const getPosts: APIGatewayProxyHandler = async (event) => {
  try {
    const authorUuidParam = event.queryStringParameters?.authorUuid;
    const authorNameParam = event.queryStringParameters?.author;
    const bookmarkedByParam = event.queryStringParameters?.bookmarkedBy;

    const items: DynamoRecord[] = [];
    let scanKey: Record<string, unknown> | undefined;
    let scanPages = 0;
    do {
      if (scanPages >= 10) break;
      scanPages += 1;
      const result = await docClient.send(
        new ScanCommand({
          TableName: tableName,
          FilterExpression: "begins_with(PK, :pkPrefix)",
          ExpressionAttributeValues: {
            ":pkPrefix": `${Prefix.POST}#`,
          },
          ...(scanKey ? { ExclusiveStartKey: scanKey } : {}),
        }),
      );
      if (result.Items?.length) items.push(...(result.Items as DynamoRecord[]));
      scanKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (scanKey);
    const postsMap = new Map<string, PostDto>();
    const postIdFromPk = (pk: unknown): string => extractIdFromPk(str(pk), Prefix.POST) || str(pk);

    for (const item of items) {
      if (item.SK !== "METADATA") continue;
      const postUuid = postIdFromPk(item.PK);
      if (!postUuid) continue;
      const avatar = optionalStr(item.authorAvatar) ?? optionalStr(item.fotoPerfil);
      postsMap.set(postUuid, {
        uniqueId: postUuid,
        author: str(item.author) || "Anónimo",
        role: str(item.role) || "Candidato",
        authorUuid: str(item.authorUuid),
        ...(avatar ? { authorAvatar: avatar, fotoPerfil: avatar } : {}),
        content: str(item.content),
        ...(optionalStr(item.media) ? { media: optionalStr(item.media) } : {}),
        ...(optionalStr(item.pdfUrl) ? { pdfUrl: optionalStr(item.pdfUrl) } : {}),
        ...(optionalStr(item.pdfName) ? { pdfName: optionalStr(item.pdfName) } : {}),
        createdAt: str(item.createdAt) || nowIso(),
        sharesCount: typeof item.sharesCount === "number" ? item.sharesCount : 0,
        ...(typeof item.likesCount === "number" ? { likesCount: item.likesCount } : {}),
        ...(typeof item.bookmarksCount === "number" ? { bookmarksCount: item.bookmarksCount } : {}),
        ...(typeof item.commentsCount === "number" ? { commentsCount: item.commentsCount } : {}),
        likesList: [],
        bookmarksList: [],
        comments: [],
      });
    }

    for (const item of items) {
      const postUuid = postIdFromPk(item.PK);
      const post = postsMap.get(postUuid);
      if (!post) continue;
      const sk = str(item.SK);
      if (sk.startsWith("LIKE#")) {
        post.likesList.push(sk.replace("LIKE#", ""));
      } else if (sk.startsWith("BOOKMARK#")) {
        post.bookmarksList.push(sk.replace("BOOKMARK#", ""));
      } else if (sk.startsWith("COMMENT#")) {
        const rawAuthor = str(item.author);
        post.comments.push({
          id: sk,
          parentId: optionalStr(item.parentId) ?? null,
          // Legacy comments stored the commenter's email as author; never expose it.
          user: rawAuthor && !rawAuthor.includes("@") ? rawAuthor : "Usuario",
          text: str(item.content),
          createdAt: str(item.createdAt) || sk.replace("COMMENT#", ""),
          isDeleted: item.isDeleted === true,
        });
      }
    }

    for (const post of postsMap.values()) {
      post.likesCount = Math.max(post.likesCount ?? 0, post.likesList.length);
      post.bookmarksCount = Math.max(post.bookmarksCount ?? 0, post.bookmarksList.length);
      post.commentsCount = Math.max(post.commentsCount ?? 0, post.comments.length);
    }

    const authorUuids = Array.from(
      new Set(
        Array.from(postsMap.values())
          .filter((post) => !post.authorAvatar && !post.fotoPerfil)
          .map((post) => post.authorUuid)
          .filter((id) => id && id !== "anonymous"),
      ),
    );

    if (authorUuids.length > 0) {
      const profileResults = await Promise.all(
        authorUuids.map((uid) =>
          docClient
            .send(new GetCommand({ TableName: tableName, Key: Keys.profile(uid) }))
            .catch(() => ({ Item: null })),
        ),
      );
      const profileMap = new Map<string, string>();
      profileResults.forEach((res, index) => {
        const item = res.Item as DynamoRecord | undefined;
        if (!item) return;
        const avatar = str(item.fotoPerfil) || str(item.avatarUrl) || str(item.avatar);
        if (avatar) profileMap.set(authorUuids[index], avatar);
      });
      for (const post of postsMap.values()) {
        const avatar = profileMap.get(post.authorUuid);
        if (!post.authorAvatar && avatar) {
          post.authorAvatar = avatar;
          post.fotoPerfil = avatar;
        }
      }
    }

    let posts = Array.from(postsMap.values()).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );

    if (authorUuidParam) {
      posts = posts.filter(
        (post) =>
          post.authorUuid === authorUuidParam ||
          (Boolean(authorNameParam) &&
            post.author.toLowerCase() === (authorNameParam ?? "").toLowerCase()),
      );
    } else if (authorNameParam) {
      posts = posts.filter((post) => post.author.toLowerCase() === authorNameParam.toLowerCase());
    }

    if (bookmarkedByParam) {
      posts = posts.filter((post) => post.bookmarksList.includes(bookmarkedByParam));
    }

    return jsonResponse(200, posts);
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const createPost: APIGatewayProxyHandler = async (event) => {
  try {
    const parseResult = parseJsonBody<CreatePostBody>(event.body);
    if (!parseResult.success) return parseResult.response;
    const body = parseResult.data;

    const auth = await extractAuthContext(event);
    const legacyTestBypass = isLegacyHeaderlessTestEvent(event);
    if ((!auth.isAuthenticated || !auth.userId) && !legacyTestBypass) {
      return jsonResponse(401, { error: "No autorizado. Inicie sesión para publicar." });
    }

    const content = str(body.content);
    const media = str(body.media);
    const pdfUrl = str(body.pdfUrl);
    const pdfName = str(body.pdfName);

    let author = str(body.author);
    let role = str(body.role);
    let authorAvatar = str(body.authorAvatar);
    let fotoPerfil = str(body.fotoPerfil);
    const authorUuid = auth.isAuthenticated && auth.userId ? auth.userId : str(body.authorUuid) || "anonymous";
    if (auth.isAuthenticated && auth.userId) {
      const identity = await resolvePublicAuthorIdentity(auth.userId, auth.role);
      author = identity.name;
      role = identity.role;
      authorAvatar = identity.avatar;
      fotoPerfil = identity.avatar;
    }

    if (!content && !media && !pdfUrl) {
      return jsonResponse(400, { error: "Debe ingresar contenido, imagen o documento PDF." });
    }
    if (media && !/^https:\/\//i.test(media)) {
      return jsonResponse(400, { error: "La URL de la imagen adjunta no es válida." });
    }
    if (pdfUrl && !/^https:\/\//i.test(pdfUrl)) {
      return jsonResponse(400, { error: "La URL del documento PDF no es válida." });
    }
    if (content.length > 5000) {
      return jsonResponse(400, {
        error: "El contenido de la publicación excede el límite máximo de 5000 caracteres.",
      });
    }

    if (content) {
      const filterResult = evaluatePreAi(content);
      if (!filterResult.isClean) {
        return jsonResponse(400, {
          error:
            filterResult.explanation ||
            "El contenido infringe las normas de convivencia de JobNet.",
          details: filterResult.matches,
        });
      }
      const aiModerationResult = await aiModeration.moderateTextWithAi(content, "POST");
      if (!aiModerationResult.safe) {
        return jsonResponse(400, {
          error: aiModerationResult.reason || "La publicación infringe las políticas comunitarias.",
          flaggedCategories: aiModerationResult.flaggedCategories,
        });
      }
    }

    if (media) {
      const mediaMod = await s3ModerationHelper.moderateS3Media(media, "IMAGE");
      if (!mediaMod.safe) {
        return jsonResponse(400, {
          error:
            mediaMod.reason || "La imagen adjunta infringe las políticas de contenido de JobNet.",
          flaggedCategories: mediaMod.flaggedCategories,
        });
      }
    }

    if (pdfUrl) {
      const pdfMod = await s3ModerationHelper.moderateS3Media(pdfUrl, "PDF");
      if (!pdfMod.safe) {
        return jsonResponse(400, {
          error:
            pdfMod.reason || "El documento adjunto infringe las políticas de contenido de JobNet.",
          flaggedCategories: pdfMod.flaggedCategories,
        });
      }
    }

    const postUuid = newPrefixedId("post");
    const createdAt = nowIso();
    const avatar = authorAvatar || fotoPerfil;

    const postItem: DynamoRecord = {
      ...Keys.post(postUuid),
      ...Keys.postIndex(authorUuid, postUuid),
      author: author || "Usuario JobNet",
      role: role || "Candidato",
      authorUuid,
      ...(avatar ? { authorAvatar: avatar, fotoPerfil: avatar } : {}),
      content,
      ...(media ? { media } : {}),
      ...(pdfUrl ? { pdfUrl } : {}),
      ...(pdfName ? { pdfName } : {}),
      createdAt,
      sharesCount: 0,
      likesCount: 0,
      bookmarksCount: 0,
      commentsCount: 0,
    };

    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: postItem,
      }),
    );

    return jsonResponse(201, {
      uniqueId: postUuid,
      likesList: [],
      bookmarksList: [],
      comments: [],
      ...postItem,
    });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const sharePost: APIGatewayProxyHandler = async (event) => {
  try {
    const id = event.pathParameters?.id;
    if (!id) {
      return jsonResponse(400, { error: "Falta el parámetro 'id' de la publicación" });
    }
    const auth = await extractAuthContext(event);
    if ((!auth.isAuthenticated || !auth.userId) && !isLegacyHeaderlessTestEvent(event)) {
      return jsonResponse(401, { error: "No autorizado. Inicie sesión para compartir." });
    }
    const result = await interactionService.shareTarget(InteractionTargetType.POST, id);
    if (!result) {
      return jsonResponse(404, { error: "Publicación no encontrada" });
    }
    return jsonResponse(200, { success: true, id, sharesCount: result.sharesCount });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};
