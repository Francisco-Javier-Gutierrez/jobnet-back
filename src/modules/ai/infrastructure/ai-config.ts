import { getFreshAiEnv } from "../../../config/env";
import type { AiEnv } from "../../../config/env";

export type AiProvider = "deepseek" | "gemini" | "openai" | string;
export type AiTaskType = "moderation" | "reasoning";

export const DEFAULT_DEEPSEEK_API_KEY = getFreshAiEnv().deepseekApiKey ?? "";
export const DEFAULT_DEEPSEEK_API_URL = "https://api.deepseek.com/chat/completions";
export const DEFAULT_GEMINI_API_URL = "https://generativelanguage.googleapis.com/v1beta/models";

const readAiEnv = (): AiEnv => getFreshAiEnv();

/**
 * Obtiene el proveedor de IA configurado para una tarea específica.
 * Prioridad de resolución:
 * 1. AI_MODERATION_PROVIDER o AI_REASONING_PROVIDER (según tipo de tarea)
 * 2. AI_PROVIDER (global)
 * 3. Si sólo GEMINI_API_KEY está definida en el entorno (y no DEEPSEEK_API_KEY), infiere "gemini"
 * 4. Por defecto: "deepseek"
 */
export function getAiProvider(task: AiTaskType = "moderation"): AiProvider {
  const env = readAiEnv();
  if (task === "moderation" && env.moderationProvider) {
    return env.moderationProvider.toLowerCase().trim();
  }
  if (task === "reasoning" && env.reasoningProvider) {
    return env.reasoningProvider.toLowerCase().trim();
  }
  if (env.provider) {
    return env.provider.toLowerCase().trim();
  }
  if (env.geminiApiKey && !env.deepseekApiKey) {
    return "gemini";
  }
  return "deepseek";
}

/**
 * Obtiene el modelo de IA específico para la tarea solicitada.
 */
export function getAiModel(task: AiTaskType = "moderation", providerOverride?: AiProvider): string {
  const env = readAiEnv();
  const provider = providerOverride || getAiProvider(task);

  if (task === "moderation") {
    if (env.moderationModel) {
      return env.moderationModel;
    }
    if (provider === "gemini") {
      return env.geminiModerationModel || env.geminiModel || "gemini-flash-latest";
    }
    return env.deepseekModerationModel || env.deepseekModel || "deepseek-chat";
  }

  // task === "reasoning" (ATS Candidate Ranking & Summaries)
  if (env.reasoningModel) {
    return env.reasoningModel;
  }
  if (env.rankingModel) {
    return env.rankingModel;
  }
  if (provider === "gemini") {
    return env.geminiReasoningModel || env.geminiModel || "gemini-2.0-flash";
  }
  return env.deepseekReasoningModel || env.deepseekModel || "deepseek-chat";
}

/**
 * Obtiene la API Key para la tarea y proveedor solicitado.
 * NUNCA tiene claves quemadas en código fuente; lee estrictamente de configuración de entorno.
 */
export function getAiApiKey(
  task: AiTaskType = "moderation",
  providerOverride?: AiProvider,
): string | undefined {
  const env = readAiEnv();
  const provider = providerOverride || getAiProvider(task);

  if (task === "moderation" && env.moderationApiKey) {
    return env.moderationApiKey;
  }
  if (task === "reasoning" && env.reasoningApiKey) {
    return env.reasoningApiKey;
  }
  if (env.apiKey) {
    return env.apiKey;
  }

  if (provider === "gemini") {
    return env.geminiApiKey || env.googleAiKey || undefined;
  }

  // deepseek o compatible openai
  return env.deepseekApiKey || env.apiKey || undefined;
}

/**
 * Obtiene la URL del endpoint para la tarea y proveedor solicitado.
 */
export function getAiApiUrl(
  task: AiTaskType = "moderation",
  providerOverride?: AiProvider,
): string {
  const env = readAiEnv();
  const provider = providerOverride || getAiProvider(task);

  if (task === "moderation" && env.moderationApiUrl) {
    return env.moderationApiUrl;
  }
  if (task === "reasoning" && env.reasoningApiUrl) {
    return env.reasoningApiUrl;
  }
  if (env.apiUrl) {
    return env.apiUrl;
  }

  if (provider === "gemini") {
    return env.geminiApiUrl || DEFAULT_GEMINI_API_URL;
  }

  return env.deepseekApiUrl || DEFAULT_DEEPSEEK_API_URL;
}

/** API key específica de DeepSeek (sin resolución por tarea). */
export function getDeepSeekApiKey(): string | undefined {
  return readAiEnv().deepseekApiKey;
}

export const DEEPSEEK_API_URL = getFreshAiEnv().deepseekApiUrl || DEFAULT_DEEPSEEK_API_URL;
export const DEEPSEEK_MODEL = getFreshAiEnv().deepseekModel || "deepseek-chat";
