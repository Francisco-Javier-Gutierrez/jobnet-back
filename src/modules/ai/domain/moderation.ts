import { parseModerationAiResult } from "./ai";
import type { ModerationAiResult } from "./ai";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Normaliza la respuesta cruda de un proveedor y la valida con `ModerationAiResultSchema`
 * (vía `parseModerationAiResult`), conservando los defaults históricos por proveedor.
 */
export function normalizeModerationPayload(
  raw: unknown,
  defaultConfidence: number,
): ModerationAiResult {
  if (!isRecord(raw)) {
    return parseModerationAiResult(raw);
  }

  const normalized = {
    // Strict boolean check: a string like "false" must never be coerced to safe=true.
    safe: raw.safe === true,
    confidence: typeof raw.confidence === "number" ? raw.confidence : defaultConfidence,
    flaggedCategories: Array.isArray(raw.flaggedCategories)
      ? raw.flaggedCategories.filter((category): category is string => typeof category === "string")
      : [],
    reason: typeof raw.reason === "string" && raw.reason.length > 0 ? raw.reason : null,
  };

  return parseModerationAiResult(normalized);
}
