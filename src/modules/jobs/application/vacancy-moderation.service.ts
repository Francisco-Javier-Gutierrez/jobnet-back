import { jsonResponse } from "../../../shared/http/response";
import type { LambdaHttpResponse } from "../../../shared/http/response";
import { moderateTextWithAi } from "../../../utils/aiModeration";
import { evaluatePreAi } from "../../../utils/preAiFilter";
import { moderateS3Media } from "../../../utils/s3ModerationHelper";

export interface ModerationDenial {
  statusCode: number;
  body: Record<string, unknown>;
}

/** Deterministic pre-AI filter for a single vacancy field (title/description). */
export function moderateVacancyTextField(
  field: "title" | "description",
  text: string,
): ModerationDenial | null {
  if (!text) return null;
  const filter = evaluatePreAi(text);
  if (filter.isClean) return null;
  return {
    statusCode: 400,
    body: {
      error:
        filter.explanation ||
        (field === "title"
          ? "El título de la vacante contiene términos no permitidos."
          : "La descripción de la vacante contiene términos no permitidos."),
      details: filter.matches,
    },
  };
}

/** Semantic AI moderation over the combined title + description. */
export async function moderateVacancyTextAi(
  title: string,
  description: string,
): Promise<ModerationDenial | null> {
  const combined = `${title}\n${description}`;
  const result = await moderateTextWithAi(combined, "VACANCY");
  if (result.safe) return null;
  return {
    statusCode: 400,
    body: {
      error:
        result.reason ||
        "La vacante infringe las políticas de igualdad laboral y no discriminación de JobNet.",
      flaggedCategories: result.flaggedCategories,
    },
  };
}

/** Multimodal moderation for an attached vacancy PDF. */
export async function moderateVacancyPdf(
  pdfUrl: string | undefined,
): Promise<ModerationDenial | null> {
  if (!pdfUrl) return null;
  const result = await moderateS3Media(pdfUrl, "PDF");
  if (result.safe) return null;
  return {
    statusCode: 400,
    body: {
      error:
        result.reason || "El documento PDF adjunto infringe las políticas de contenido de JobNet.",
      flaggedCategories: result.flaggedCategories,
    },
  };
}

export function toModerationResponse(denial: ModerationDenial): LambdaHttpResponse {
  return jsonResponse(denial.statusCode, denial.body);
}
