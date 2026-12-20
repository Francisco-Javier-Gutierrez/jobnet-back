/**
 * Fachada legacy de DeepSeek / ATS. La implementación vive en `src/modules/ai/**`.
 */

import { DeepSeekProvider } from "../modules/ai/infrastructure/deepseek.provider";
import {
  DEEPSEEK_API_URL,
  DEEPSEEK_MODEL,
  getDeepSeekApiKey,
} from "../modules/ai/infrastructure/ai-config";
import { rankCandidatesForVacancyWithAi } from "../modules/ai/application/ranking.service";
import type { ModerationAiResult } from "../modules/ai/domain/ai";

import { DEFAULT_DEEPSEEK_API_KEY } from "./aiConfig";

export {
  DEFAULT_DEEPSEEK_API_KEY,
  DEEPSEEK_API_URL,
  DEEPSEEK_MODEL,
  getDeepSeekApiKey,
  rankCandidatesForVacancyWithAi,
};

export type { ModerationAiResult } from "../modules/ai/domain/ai";
export type {
  CandidateRankingInput,
  VacancyRankingInput,
  CandidateAiMatch,
  VacancyAiRankingResult,
} from "../modules/ai/domain/ranking";

const deepseekProvider = new DeepSeekProvider();

/**
 * Moderación de texto con DeepSeek / OpenAI API (Vacantes, Publicaciones y Comentarios).
 */
export async function moderateTextWithDeepSeek(
  text: string,
  context: "VACANCY" | "POST" | "COMMENT" = "POST",
): Promise<ModerationAiResult> {
  return deepseekProvider.moderateText(text, context);
}

/**
 * Moderación de imágenes con DeepSeek / OpenAI Multimodal API (base64 data URL).
 */
export async function moderateImageWithDeepSeek(
  imageInput: Buffer | string,
  mimeType: string = "image/jpeg",
): Promise<ModerationAiResult> {
  return deepseekProvider.moderateImage(imageInput, mimeType);
}

/**
 * Moderación de documentos y PDFs con DeepSeek.
 */
export async function moderateDocumentWithDeepSeek(
  pdfInput: Buffer | string,
  extractedText?: string,
): Promise<ModerationAiResult> {
  return deepseekProvider.moderateDocument(pdfInput, "application/pdf", extractedText);
}

/**
 * Alias retrocompatible para rankCandidatesForVacancyWithAi
 */
export const rankCandidatesForVacancyWithDeepSeek = rankCandidatesForVacancyWithAi;
