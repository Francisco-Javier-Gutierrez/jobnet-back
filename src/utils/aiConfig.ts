/**
 * Fachada legacy de configuración de IA.
 * La implementación vive en `src/modules/ai/infrastructure/ai-config.ts`.
 */

import dotenv from "dotenv";
import * as aiConfigModule from "../modules/ai/infrastructure/ai-config";

if (process.env.NODE_ENV !== "test") {
  dotenv.config();
}

export type { AiProvider, AiTaskType } from "../modules/ai/infrastructure/ai-config";

export const DEFAULT_DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || "";
export const DEFAULT_DEEPSEEK_API_URL = aiConfigModule.DEFAULT_DEEPSEEK_API_URL;
export const DEFAULT_GEMINI_API_URL = aiConfigModule.DEFAULT_GEMINI_API_URL;

export const getAiProvider = aiConfigModule.getAiProvider;
export const getAiModel = aiConfigModule.getAiModel;
export const getAiApiKey = aiConfigModule.getAiApiKey;
export const getAiApiUrl = aiConfigModule.getAiApiUrl;
