import { logger } from "../../../shared/logging";
import type { ModerationAiResult } from "../domain/ai";
import { getAiApiKey, getAiProvider } from "./ai-config";
import { DeepSeekProvider } from "./deepseek.provider";
import { GeminiProvider } from "./gemini.provider";

const log = logger.child({ module: "ai.providers" });

export type ModerationContext = "VACANCY" | "POST" | "COMMENT";

function safeFallback(confidence: number): ModerationAiResult {
  return {
    safe: true,
    confidence,
    flaggedCategories: [],
    reason: null,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Moderación semántica de texto con fallback transparente entre proveedores
 * (según `AI_MODERATION_PROVIDER`: DeepSeek por defecto, Gemini como alternativo).
 */
export async function moderateTextWithAi(
  text: string,
  context: ModerationContext = "POST",
): Promise<ModerationAiResult> {
  const providerName = getAiProvider("moderation");
  const deepseekKey = getAiApiKey("moderation", "deepseek");
  const geminiKey = getAiApiKey("moderation", "gemini");
  const deepseek = new DeepSeekProvider();
  const gemini = new GeminiProvider();

  if (providerName === "gemini") {
    if (geminiKey) {
      try {
        const geminiResult = await gemini.moderateText(text, context);
        if (!geminiResult.safe || geminiResult.confidence >= 0.7) {
          return geminiResult;
        }
      } catch (error) {
        log.warn("Gemini text moderation error, falling back to DeepSeek", {
          error: errorMessage(error),
        });
      }
    }

    if (deepseekKey) {
      try {
        return await deepseek.moderateText(text, context);
      } catch (error) {
        log.warn("DeepSeek fallback text moderation error", { error: errorMessage(error) });
      }
    }
  } else {
    if (deepseekKey) {
      try {
        const deepseekResult = await deepseek.moderateText(text, context);
        if (!deepseekResult.safe || deepseekResult.confidence >= 0.7) {
          return deepseekResult;
        }
      } catch (error) {
        log.warn("DeepSeek text moderation error, falling back to Gemini", {
          error: errorMessage(error),
        });
      }
    }

    if (geminiKey) {
      try {
        return await gemini.moderateText(text, context);
      } catch (error) {
        log.warn("Gemini fallback text moderation error", { error: errorMessage(error) });
      }
    }
  }

  // Modo de desarrollo o sin keys configuradas: se asume limpio
  return safeFallback(1.0);
}

/**
 * Moderación de imágenes con fallback transparente entre proveedores.
 */
export async function moderateImageWithAi(
  imageInput: Buffer | string,
  mimeType: string = "image/jpeg",
): Promise<ModerationAiResult> {
  const providerName = getAiProvider("moderation");
  const deepseekKey = getAiApiKey("moderation", "deepseek");
  const geminiKey = getAiApiKey("moderation", "gemini");
  const deepseek = new DeepSeekProvider();
  const gemini = new GeminiProvider();

  if (providerName === "gemini") {
    if (geminiKey) {
      try {
        const geminiResult = await gemini.moderateImage(imageInput, mimeType);
        if (!geminiResult.safe || geminiResult.confidence >= 0.7) {
          return geminiResult;
        }
      } catch (error) {
        log.warn("Gemini image moderation error, falling back to DeepSeek", {
          error: errorMessage(error),
        });
      }
    }

    if (deepseekKey) {
      try {
        return await deepseek.moderateImage(imageInput, mimeType);
      } catch (error) {
        log.warn("DeepSeek fallback image moderation error", { error: errorMessage(error) });
      }
    }
  } else {
    if (deepseekKey) {
      try {
        const deepseekResult = await deepseek.moderateImage(imageInput, mimeType);
        if (!deepseekResult.safe || deepseekResult.confidence >= 0.7) {
          return deepseekResult;
        }
      } catch (error) {
        log.warn("DeepSeek image moderation error, falling back to Gemini", {
          error: errorMessage(error),
        });
      }
    }

    if (geminiKey) {
      try {
        return await gemini.moderateImage(imageInput, mimeType);
      } catch (error) {
        log.warn("Gemini fallback image moderation error", { error: errorMessage(error) });
      }
    }
  }

  return safeFallback(1.0);
}

/**
 * Moderación de documentos PDF con fallback transparente entre proveedores.
 */
export async function moderateDocumentWithAi(
  pdfInput: Buffer | string,
  extractedText?: string,
): Promise<ModerationAiResult> {
  // Si tenemos texto extraído, evaluamos vía texto para máxima velocidad
  if (extractedText && extractedText.trim().length > 0) {
    return moderateTextWithAi(
      `Documento adjunto (CV o especificación):\n${extractedText.substring(0, 4000)}`,
      "POST",
    );
  }

  const providerName = getAiProvider("moderation");
  const deepseekKey = getAiApiKey("moderation", "deepseek");
  const geminiKey = getAiApiKey("moderation", "gemini");
  const deepseek = new DeepSeekProvider();
  const gemini = new GeminiProvider();

  if (providerName === "gemini") {
    if (geminiKey) {
      try {
        const geminiResult = await gemini.moderateDocument(
          pdfInput,
          "application/pdf",
          extractedText,
        );
        if (!geminiResult.safe || geminiResult.confidence >= 0.7) {
          return geminiResult;
        }
      } catch (error) {
        log.warn("Gemini document moderation error, falling back to DeepSeek", {
          error: errorMessage(error),
        });
      }
    }

    if (deepseekKey) {
      try {
        return await deepseek.moderateDocument(pdfInput, "application/pdf", extractedText);
      } catch (error) {
        log.warn("DeepSeek fallback document moderation error", { error: errorMessage(error) });
      }
    }
  } else {
    if (deepseekKey) {
      try {
        const deepseekResult = await deepseek.moderateDocument(
          pdfInput,
          "application/pdf",
          extractedText,
        );
        if (!deepseekResult.safe || deepseekResult.confidence >= 0.7) {
          return deepseekResult;
        }
      } catch (error) {
        log.warn("DeepSeek document moderation error, falling back to Gemini", {
          error: errorMessage(error),
        });
      }
    }

    if (geminiKey) {
      try {
        return await gemini.moderateDocument(pdfInput, "application/pdf", extractedText);
      } catch (error) {
        log.warn("Gemini fallback document moderation error", { error: errorMessage(error) });
      }
    }
  }

  return safeFallback(1.0);
}
