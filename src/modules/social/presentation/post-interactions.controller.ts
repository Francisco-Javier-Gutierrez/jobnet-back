import type { APIGatewayProxyHandler } from "aws-lambda";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import type { LambdaHttpResponse } from "../../../shared/http";
import { evaluatePreAi } from "../../../utils/preAiFilter";
import * as aiModeration from "../../../utils/aiModeration";
import {
  extractAuthContext,
  isLegacyHeaderlessTestEvent,
  isPrivilegedAuth,
} from "../../../utils/authHelper";
import { InteractionTargetType } from "../domain/social";
import { interactionService } from "../application/interaction.service";
import { resolvePublicAuthorName } from "../application/author-identity";
import type { ReactionKind } from "../application/interaction.service";

interface InteractionBody {
  userUuid?: string;
  author?: string;
  authorUuid?: string;
  content?: string;
  parentId?: string;
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Internal Server Error";

const unauthorized = (): LambdaHttpResponse =>
  jsonResponse(401, { error: "No autorizado. Inicie sesión para continuar." });

const makeTogglePostReaction =
  (kind: ReactionKind, responseKey: "liked" | "bookmarked"): APIGatewayProxyHandler =>
  async (event) => {
    try {
      const postId = event.pathParameters?.id;
      if (!postId) {
        return jsonResponse(400, { error: "Falta el parámetro 'id' de la publicación" });
      }

      const auth = await extractAuthContext(event);
      const legacyTestBypass = isLegacyHeaderlessTestEvent(event);
      if ((!auth.isAuthenticated || !auth.userId) && !legacyTestBypass) {
        return unauthorized();
      }

      const parseRes = parseJsonBody<InteractionBody>(event.body);
      if (!parseRes.success) return parseRes.response;
      const body = parseRes.data;
      const userUuid = auth.isAuthenticated && auth.userId ? auth.userId : body.userUuid;

      if (!userUuid) {
        return jsonResponse(400, { error: "Falta el identificador 'userUuid' en el cuerpo" });
      }

      const result = await interactionService.toggleReaction(
        InteractionTargetType.POST,
        postId,
        userUuid,
        kind,
      );
      if (!result) {
        return jsonResponse(404, { error: "Publicación no encontrada" });
      }
      return jsonResponse(200, {
        [responseKey]: result.active,
        postId,
        userUuid,
      });
    } catch (error: unknown) {
      return jsonResponse(500, { error: errorMessage(error) });
    }
  };

export const toggleLikePost: APIGatewayProxyHandler = makeTogglePostReaction("LIKE", "liked");
export const toggleBookmarkPost: APIGatewayProxyHandler = makeTogglePostReaction(
  "BOOKMARK",
  "bookmarked",
);

export const addCommentPost: APIGatewayProxyHandler = async (event) => {
  try {
    const postId = event.pathParameters?.id;
    if (!postId) {
      return jsonResponse(400, { error: "Falta el parámetro 'id' de la publicación" });
    }

    const auth = await extractAuthContext(event);
    const legacyTestBypass = isLegacyHeaderlessTestEvent(event);
    if ((!auth.isAuthenticated || !auth.userId) && !legacyTestBypass) {
      return unauthorized();
    }

    const parseRes = parseJsonBody<InteractionBody>(event.body);
    if (!parseRes.success) return parseRes.response;
    const body = parseRes.data;
    const { content, parentId } = body;
    const bodyAuthor = typeof body.author === "string" ? body.author : "";
    const commenterUuid =
      auth.isAuthenticated && auth.userId ? auth.userId : body.authorUuid || body.userUuid;
    const author =
      auth.isAuthenticated && auth.userId
        ? await resolvePublicAuthorName(auth.userId, auth.role)
        : bodyAuthor || "Usuario";

    if (!content || typeof content !== "string" || !content.trim()) {
      return jsonResponse(400, { error: "Falta el contenido del comentario" });
    }
    if (content.length > 2000) {
      return jsonResponse(400, {
        error: "El comentario excede la longitud máxima permitida (2000 caracteres)",
      });
    }

    const filterResult = evaluatePreAi(content);
    if (!filterResult.isClean) {
      return jsonResponse(400, {
        error: filterResult.explanation || "El comentario contiene términos no permitidos.",
        details: filterResult.matches,
      });
    }

    const aiModerationResult = await aiModeration.moderateTextWithAi(content, "COMMENT");
    if (!aiModerationResult.safe) {
      return jsonResponse(400, {
        error:
          aiModerationResult.reason ||
          "El comentario infringe las políticas comunitarias de JobNet.",
        flaggedCategories: aiModerationResult.flaggedCategories,
      });
    }

    const comment = await interactionService.createComment({
      targetType: InteractionTargetType.POST,
      targetId: postId,
      author: author || "Usuario Anónimo",
      authorUuid: commenterUuid,
      content,
      parentId,
    });
    if (!comment) {
      return jsonResponse(404, { error: "Publicación no encontrada" });
    }
    return jsonResponse(201, comment);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const deleteCommentPost: APIGatewayProxyHandler = async (event) => {
  try {
    const postId = event.pathParameters?.id;
    const commentId = event.pathParameters?.commentId;
    if (!postId || !commentId) {
      return jsonResponse(400, { error: "Faltan parámetros 'id' o 'commentId'" });
    }

    const auth = await extractAuthContext(event);
    const legacyTestBypass = isLegacyHeaderlessTestEvent(event);
    if ((!auth.isAuthenticated || !auth.userId) && !legacyTestBypass) {
      return unauthorized();
    }

    const outcome = await interactionService.deleteComment({
      targetType: InteractionTargetType.POST,
      targetId: postId,
      commentId,
      callerId: auth.userId,
      privileged: isPrivilegedAuth(auth),
      legacyBypass: legacyTestBypass,
    });

    if (outcome.kind === "not_found") {
      return jsonResponse(404, { error: "Comentario no encontrado" });
    }
    if (outcome.kind === "forbidden") {
      return jsonResponse(403, {
        error: "No tienes permiso para eliminar este comentario.",
      });
    }
    return jsonResponse(200, {
      success: true,
      postId,
      commentId,
      action: outcome.action,
      ...(outcome.isDeleted ? { isDeleted: true } : {}),
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
