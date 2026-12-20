import { z } from "zod";
import { logger } from "../../../shared/logging";
import { parseRankingResponse } from "../domain/ai";
import type { AiProvider, ModerationAiResult, RankingResponse } from "../domain/ai";
import { normalizeModerationPayload } from "../domain/moderation";
import {
  CandidateRankingInputSchema,
  VacancyRankingInputSchema,
  buildRankingPrompts,
} from "../domain/ranking";
import type { CandidateRankingInput, VacancyRankingInput } from "../domain/ranking";
import { getAiApiKey, getAiApiUrl, getAiModel } from "./ai-config";
import type { AiTaskType } from "./ai-config";

const log = logger.child({ module: "ai.gemini" });

const GeminiApiResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        finishReason: z.string().nullable().optional(),
        content: z
          .object({
            parts: z
              .array(
                z.object({
                  text: z.string().nullable().optional(),
                }),
              )
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  promptFeedback: z
    .object({
      blockReason: z.string().nullable().optional(),
    })
    .optional(),
});

const SAFE_NO_KEY: ModerationAiResult = {
  safe: true,
  confidence: 1.0,
  flaggedCategories: [],
  reason: null,
};

const SAFE_ERROR: ModerationAiResult = {
  safe: true,
  confidence: 0.5,
  flaggedCategories: [],
  reason: null,
};

export interface GeminiProviderConfig {
  apiKey?: string;
  model?: string;
  apiUrl?: string;
}

interface ResolvedGeminiConfig {
  apiKey: string | undefined;
  model: string;
  apiUrl: string;
}

interface GeminiPart {
  text?: string;
  inlineData?: {
    mimeType: string;
    data: string;
  };
}

type GeminiSafetyVariant = "TEXT" | "MEDIA";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolveConfig(task: AiTaskType, override?: GeminiProviderConfig): ResolvedGeminiConfig {
  return {
    apiKey: override?.apiKey ?? getAiApiKey(task, "gemini"),
    model: override?.model ?? getAiModel(task, "gemini"),
    apiUrl: override?.apiUrl ?? getAiApiUrl(task, "gemini"),
  };
}

function safetyBlockResult(variant: GeminiSafetyVariant): ModerationAiResult {
  if (variant === "TEXT") {
    return {
      safe: false,
      confidence: 0.99,
      flaggedCategories: ["NSFW", "SEXUAL_CONTENT"],
      reason:
        "El contenido infringe las políticas comunitarias de JobNet sobre contenido para adultos y lenguaje inapropiado.",
    };
  }
  return {
    safe: false,
    confidence: 0.99,
    flaggedCategories: ["NSFW", "SAFETY_VIOLATION"],
    reason: "La imagen ha sido bloqueada automáticamente por los filtros de seguridad de IA.",
  };
}

async function requestModeration(
  parts: GeminiPart[],
  config: ResolvedGeminiConfig,
  variant: GeminiSafetyVariant,
): Promise<ModerationAiResult> {
  if (!config.apiKey) {
    return SAFE_NO_KEY;
  }

  try {
    const url = `${config.apiUrl}/${config.model}:generateContent?key=${config.apiKey}`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.0,
        },
      }),
    });

    if (!response.ok) {
      log.error("Gemini API error", {
        status: response.status,
        body: await response.text(),
      });
      return SAFE_ERROR;
    }

    const parsedEnvelope = GeminiApiResponseSchema.safeParse(await response.json());
    if (!parsedEnvelope.success) {
      return SAFE_ERROR;
    }

    const data = parsedEnvelope.data;
    const candidate = data.candidates?.[0];
    if (candidate?.finishReason === "SAFETY" || data.promptFeedback?.blockReason) {
      return safetyBlockResult(variant);
    }

    const rawContent = candidate?.content?.parts?.[0]?.text;
    if (!rawContent) {
      return SAFE_ERROR;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawContent);
    } catch {
      return SAFE_ERROR;
    }
    return normalizeModerationPayload(parsed, 0.9);
  } catch (error) {
    log.error("Error invoking Gemini moderation", { error: errorMessage(error) });
    return SAFE_ERROR;
  }
}

export class GeminiProvider implements AiProvider {
  constructor(
    private readonly moderationConfig?: GeminiProviderConfig,
    private readonly reasoningConfig?: GeminiProviderConfig,
  ) {}

  async moderateText(
    text: string,
    context: "VACANCY" | "POST" | "COMMENT" = "POST",
  ): Promise<ModerationAiResult> {
    const prompt = `
Eres el motor de moderación de contenido de JobNet (plataforma profesional de empleo y comunidad laboral).
Analiza el siguiente texto en contexto de "${context}".
Políticas estrictas:
1. DISCRIMINACION LABORAL (en vacantes): Rechaza restricciones injustificadas de género ("solo mujeres"), edad máxima arbitraria ("máximo 28 años"), exigencia de "buena presentación/apariencia física", estado civil o embarazo.
2. DISCURSO DE ODIO: Prohibido cualquier ataque o degradación por raza, origen, orientación sexual, religión o discapacidad.
3. ESTAFAS LABORALES: Prohibido ofertas que requieran inversión previa, depósitos para uniformes/exámenes o esquemas piramidales/cripto.
4. ACOSO Y VIOLENCIA: Prohibido hostigamiento o amenazas personales.
5. CONTENIDO SEXUAL O EXPLÍCITO (NSFW): Prohibido terminantemente contenido sexualmente explícito, pornografía, menciones directas a actos sexuales (ej. sexo anal, sexo oral), prostitución, escorts o servicios para adultos en esta plataforma profesional.

Texto a analizar:
"""${text}"""

Responde ÚNICAMENTE con un objeto JSON con este esquema exacto:
{
  "safe": boolean,
  "confidence": number,
  "flaggedCategories": string[],
  "reason": string or null
}
`;
    const config = resolveConfig("moderation", this.moderationConfig);
    return requestModeration([{ text: prompt }], config, "TEXT");
  }

  async moderateImage(
    imageInput: Buffer | string,
    mimeType: string = "image/jpeg",
  ): Promise<ModerationAiResult> {
    const base64Data = Buffer.isBuffer(imageInput)
      ? imageInput.toString("base64")
      : imageInput.replace(/^data:image\/[a-zA-Z+]+;base64,/, "");

    const prompt = `
Analiza esta imagen subida a JobNet (plataforma profesional de empleo).
Políticas de moderación:
1. NSFW / CONTENIDO SEXUAL: Desnudez explícita, lencería no laboral, poses sugerentes de contenido para adultos.
2. VIOLENCIA / GORE: Armas, sangre, agresiones, material gráfico perturbador.
3. SIMBOLOS DE ODIO: Esvásticas, símbolos de supremacía blanca o grupos de odio.
4. MEMES O TEXTO INCORPORADO OFENSIVO: Lee cualquier texto incrustado en la imagen y evalúa si contiene acoso o insultos.

Responde ÚNICAMENTE con este JSON:
{
  "safe": boolean,
  "confidence": number,
  "flaggedCategories": string[],
  "reason": string or null
}
`;
    const config = resolveConfig("moderation", this.moderationConfig);
    return requestModeration(
      [
        { text: prompt },
        {
          inlineData: {
            mimeType,
            data: base64Data,
          },
        },
      ],
      config,
      "MEDIA",
    );
  }

  async moderateDocument(
    documentInput: Buffer | string,
    _mimeType: string,
    text?: string,
  ): Promise<ModerationAiResult> {
    if (text && text.trim().length > 0) {
      return this.moderateText(
        `Documento adjunto (CV o especificación):\n${text.substring(0, 4000)}`,
        "POST",
      );
    }

    const base64Data = Buffer.isBuffer(documentInput)
      ? documentInput.toString("base64")
      : documentInput.replace(/^data:application\/pdf;base64,/, "");

    const prompt = `
Analiza este documento PDF subido a la plataforma laboral JobNet (posible CV o documento de postulación).
Evalúa si contiene:
1. Enlaces maliciosos o intentos de phishing evidente.
2. Contenido explícito no relacionado con un entorno laboral o profesional.
3. Difamación o agresiones explícitas.

Responde ÚNICAMENTE con este JSON:
{
  "safe": boolean,
  "confidence": number,
  "flaggedCategories": string[],
  "reason": string or null
}
`;
    const config = resolveConfig("moderation", this.moderationConfig);
    return requestModeration(
      [
        { text: prompt },
        {
          inlineData: {
            mimeType: "application/pdf",
            data: base64Data,
          },
        },
      ],
      config,
      "MEDIA",
    );
  }

  async requestRanking(
    vacancy: VacancyRankingInput,
    candidates: CandidateRankingInput[],
  ): Promise<RankingResponse> {
    const config = resolveConfig("reasoning", this.reasoningConfig);
    if (!config.apiKey) {
      throw new Error("Gemini API key is not configured.");
    }

    const { systemPrompt, userPrompt } = buildRankingPrompts(vacancy, candidates);
    const url = `${config.apiUrl}/${config.model}:generateContent?key=${config.apiKey}`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }],
          },
        ],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.1,
        },
      }),
    });

    if (!response.ok) {
      log.error("Gemini ATS Ranking error", {
        status: response.status,
        body: await response.text(),
      });
      throw new Error(`Gemini API error status: ${response.status}`);
    }

    const parsedEnvelope = GeminiApiResponseSchema.safeParse(await response.json());
    const rawContent = parsedEnvelope.success
      ? parsedEnvelope.data.candidates?.[0]?.content?.parts?.[0]?.text
      : undefined;
    if (!rawContent) {
      throw new Error("No response content from Gemini ATS ranking.");
    }

    const parsed: unknown = JSON.parse(rawContent);
    return parseRankingResponse(parsed);
  }

  async rankCandidates(vacancy: unknown, candidates: unknown[]): Promise<RankingResponse> {
    const parsedVacancy = VacancyRankingInputSchema.safeParse(vacancy);
    if (!parsedVacancy.success) {
      return { ranking: [], summary: undefined };
    }
    const parsedCandidates: CandidateRankingInput[] = [];
    for (const candidate of candidates) {
      const parsedCandidate = CandidateRankingInputSchema.safeParse(candidate);
      if (parsedCandidate.success) {
        parsedCandidates.push(parsedCandidate.data);
      }
    }

    try {
      return await this.requestRanking(parsedVacancy.data, parsedCandidates);
    } catch (error) {
      log.error("Error generating Gemini ATS ranking", { error: errorMessage(error) });
      return { ranking: [], summary: undefined };
    }
  }
}
