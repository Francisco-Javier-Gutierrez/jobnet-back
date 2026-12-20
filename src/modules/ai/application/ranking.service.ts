import { logger } from "../../../shared/logging";
import { formatRankingResponse, generateFallbackRanking } from "../domain/ranking";
import type {
  CandidateRankingInput,
  VacancyAiRankingResult,
  VacancyRankingInput,
} from "../domain/ranking";
import {
  getAiApiKey,
  getAiApiUrl,
  getAiModel,
  getAiProvider,
  getDeepSeekApiKey,
} from "../infrastructure/ai-config";
import { DeepSeekProvider } from "../infrastructure/deepseek.provider";
import { GeminiProvider } from "../infrastructure/gemini.provider";

const log = logger.child({ module: "ai.ranking" });

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Motor ATS con IA: genera la tabla comparativa de candidatos para una vacante,
 * calculando afinidad y justificación técnica con DeepSeek/OpenAI-compatible o Gemini.
 */
export async function rankCandidatesForVacancyWithAi(
  vacancy: VacancyRankingInput,
  candidates: CandidateRankingInput[],
): Promise<VacancyAiRankingResult> {
  const now = new Date().toISOString();

  if (!candidates || candidates.length === 0) {
    return {
      jobId: vacancy.id,
      jobTitle: vacancy.title,
      totalEvaluated: 0,
      evaluatedAt: now,
      ranking: [],
      summary: "No hay candidatos postulados actualmente para esta vacante.",
    };
  }

  const providerName = getAiProvider("reasoning");
  const apiKey = getAiApiKey("reasoning", providerName) || getDeepSeekApiKey();
  const model = getAiModel("reasoning", providerName);
  const apiUrl = getAiApiUrl("reasoning", providerName);

  if (!apiKey) {
    return generateFallbackRanking(vacancy, candidates, now, "Evaluación básica completada.");
  }

  const provider =
    providerName === "gemini"
      ? new GeminiProvider(undefined, { apiKey, model, apiUrl })
      : new DeepSeekProvider(undefined, { apiKey, model, apiUrl });

  try {
    const parsed = await provider.requestRanking(vacancy, candidates);
    return formatRankingResponse(vacancy, parsed, now);
  } catch (error) {
    log.error("Error generating ATS ranking", { error: errorMessage(error) });
    return generateFallbackRanking(vacancy, candidates, now);
  }
}
