/**
 * Fachada legacy de moderación multimodal con IA.
 * La implementación vive en `src/modules/ai/**`.
 */

import type { ModerationAiResult } from "../modules/ai/domain/ai";
import {
  moderateDocumentWithAi as moderateDocumentWithAiImpl,
  moderateImageWithAi as moderateImageWithAiImpl,
  moderateTextWithAi as moderateTextWithAiImpl,
} from "../modules/ai/infrastructure/providers";

export {
  moderateTextWithDeepSeek,
  moderateImageWithDeepSeek,
  moderateDocumentWithDeepSeek,
  rankCandidatesForVacancyWithAi,
  rankCandidatesForVacancyWithDeepSeek,
  DEFAULT_DEEPSEEK_API_KEY,
} from "./deepseekService";

export type { ModerationAiResult } from "../modules/ai/domain/ai";
export type {
  CandidateRankingInput,
  VacancyRankingInput,
  CandidateAiMatch,
  VacancyAiRankingResult,
} from "../modules/ai/domain/ranking";

/**
 * Moderación semántica de texto para vacantes laborales, publicaciones o comentarios.
 * Utiliza el proveedor configurado (DeepSeek por defecto) con fallback transparente
 * entre DeepSeek y Gemini ante fallos de conexión o cuota.
 */
export async function moderateTextWithAi(
  text: string,
  context: "VACANCY" | "POST" | "COMMENT" = "POST",
): Promise<ModerationAiResult> {
  return moderateTextWithAiImpl(text, context);
}

/**
 * Moderación de imágenes (fotos de perfil, logos corporativos, adjuntos de publicaciones).
 */
export async function moderateImageWithAi(
  imageInput: Buffer | string,
  mimeType: string = "image/jpeg",
): Promise<ModerationAiResult> {
  return moderateImageWithAiImpl(imageInput, mimeType);
}

/**
 * Moderación de documentos PDF (Currículums vitae, especificaciones, constancias RFC).
 */
export async function moderateDocumentWithAi(
  pdfInput: Buffer | string,
  extractedText?: string,
): Promise<ModerationAiResult> {
  return moderateDocumentWithAiImpl(pdfInput, extractedText);
}
