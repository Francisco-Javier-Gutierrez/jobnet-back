import { getFreshEnv } from "../../../config/env";
import type { ModerationAiResult } from "../domain/ai";

const isProduction = (): boolean => getFreshEnv().nodeEnv === "production";

/**
 * Result when no AI moderation provider/key is configured.
 * Production fails closed (content is rejected) to avoid unmoderated content
 * slipping through on misconfiguration; local/test keeps the permissive default.
 */
export function safeNoKeyResult(): ModerationAiResult {
  if (isProduction()) {
    return {
      safe: false,
      confidence: 0,
      flaggedCategories: ["MODERATION_NOT_CONFIGURED"],
      reason:
        "La moderación de contenido no está disponible temporalmente. Inténtalo de nuevo más tarde.",
    };
  }
  return { safe: true, confidence: 1.0, flaggedCategories: [], reason: null };
}

/**
 * Result when the AI provider errors, times out or returns malformed output.
 * Production fails closed; local/test keeps the historical permissive fallback.
 */
export function safeErrorResult(): ModerationAiResult {
  if (isProduction()) {
    return {
      safe: false,
      confidence: 0,
      flaggedCategories: ["MODERATION_UNAVAILABLE"],
      reason:
        "No se pudo validar el contenido en este momento. Inténtalo de nuevo más tarde.",
    };
  }
  return { safe: true, confidence: 0.5, flaggedCategories: [], reason: null };
}
