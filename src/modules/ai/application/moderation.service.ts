import { evaluatePreAi } from "../../../utils/preAiFilter";
import type { PreAiFilterResult } from "../../../utils/preAiFilter";
import { moderateS3Media } from "../../../utils/s3ModerationHelper";
import type { ModerationAiResult } from "../domain/ai";
import { moderateTextWithAi } from "../infrastructure/providers";
import type { ModerationContext } from "../infrastructure/providers";

export type ModerationMediaType = "IMAGE" | "PDF";
export type ModerationSource = "PRE_AI" | "AI_TEXT" | "AI_MEDIA" | "NONE";

export interface ModerationDecision {
  safe: boolean;
  source: ModerationSource;
  confidence: number;
  flaggedCategories: string[];
  reason: string | null;
  preAi?: PreAiFilterResult;
}

export interface ModerationMediaInput {
  urlOrKey: string;
  mediaType: ModerationMediaType;
}

export interface ModerateContentInput {
  text?: string;
  context?: ModerationContext;
  media?: ModerationMediaInput[];
}

export interface ModerationServiceDeps {
  textModerator?: (text: string, context: ModerationContext) => Promise<ModerationAiResult>;
  mediaModerator?: (
    urlOrKey: string,
    mediaType: ModerationMediaType,
  ) => Promise<ModerationAiResult>;
}

function preAiDenial(preAi: PreAiFilterResult): ModerationDecision {
  return {
    safe: false,
    source: "PRE_AI",
    confidence: 1,
    flaggedCategories: preAi.categories.length > 0 ? preAi.categories : ["PRE_AI_FILTER"],
    reason: preAi.explanation ?? "Contenido bloqueado por el filtro determinístico de seguridad.",
    preAi,
  };
}

function aiDecision(result: ModerationAiResult, source: ModerationSource): ModerationDecision {
  return {
    safe: result.safe,
    source,
    confidence: result.confidence,
    flaggedCategories: result.flaggedCategories,
    reason: result.reason,
  };
}

/**
 * Pipeline de moderación: filtro determinístico pre-IA → moderación IA de texto →
 * moderación IA de media en S3. Tipado y con dependencias inyectables para tests.
 */
export class ModerationService {
  private readonly textModerator: (
    text: string,
    context: ModerationContext,
  ) => Promise<ModerationAiResult>;
  private readonly mediaModerator: (
    urlOrKey: string,
    mediaType: ModerationMediaType,
  ) => Promise<ModerationAiResult>;

  constructor(deps: ModerationServiceDeps = {}) {
    this.textModerator =
      deps.textModerator ?? ((text, context) => moderateTextWithAi(text, context));
    this.mediaModerator =
      deps.mediaModerator ?? ((urlOrKey, mediaType) => moderateS3Media(urlOrKey, mediaType));
  }

  /** Evalúa un texto con el filtro determinístico pre-IA. */
  preFilter(text: string): PreAiFilterResult {
    return evaluatePreAi(text);
  }

  /** Pipeline completo para un texto: pre-filtro → moderación IA. */
  async moderateText(
    text: string,
    context: ModerationContext = "POST",
  ): Promise<ModerationDecision> {
    const preAi = evaluatePreAi(text);
    if (!preAi.isClean) {
      return preAiDenial(preAi);
    }
    const result = await this.textModerator(text, context);
    return aiDecision(result, "AI_TEXT");
  }

  /** Moderación de media almacenado en S3 (imagen o PDF). */
  async moderateMedia(
    urlOrKey: string,
    mediaType: ModerationMediaType,
  ): Promise<ModerationDecision> {
    const result = await this.mediaModerator(urlOrKey, mediaType);
    return aiDecision(result, "AI_MEDIA");
  }

  /**
   * Pipeline completo para contenido compuesto: pre-filtro y moderación IA de texto,
   * seguido de moderación S3 de cada adjunto. Se detiene en el primer bloqueo.
   */
  async moderateContent(input: ModerateContentInput): Promise<ModerationDecision> {
    const context = input.context ?? "POST";
    let lastSource: ModerationSource = "NONE";
    let confidence = 1;

    if (input.text && input.text.trim().length > 0) {
      const preAi = evaluatePreAi(input.text);
      if (!preAi.isClean) {
        return preAiDenial(preAi);
      }
      const textResult = await this.textModerator(input.text, context);
      if (!textResult.safe) {
        return aiDecision(textResult, "AI_TEXT");
      }
      lastSource = "AI_TEXT";
      confidence = Math.min(confidence, textResult.confidence);
    }

    for (const media of input.media ?? []) {
      const mediaResult = await this.mediaModerator(media.urlOrKey, media.mediaType);
      if (!mediaResult.safe) {
        return aiDecision(mediaResult, "AI_MEDIA");
      }
      lastSource = "AI_MEDIA";
      confidence = Math.min(confidence, mediaResult.confidence);
    }

    return {
      safe: true,
      source: lastSource,
      confidence,
      flaggedCategories: [],
      reason: null,
    };
  }
}
