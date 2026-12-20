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
import { getAiApiKey, getAiApiUrl, getAiModel, getDeepSeekApiKey } from "./ai-config";
import type { AiTaskType } from "./ai-config";

const log = logger.child({ module: "ai.deepseek" });

const DeepSeekChatResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
        }),
      }),
    )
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

export interface DeepSeekProviderConfig {
  apiKey?: string;
  model?: string;
  apiUrl?: string;
}

interface ResolvedDeepSeekConfig {
  apiKey: string | undefined;
  model: string;
  apiUrl: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolveConfig(
  task: AiTaskType,
  override?: DeepSeekProviderConfig,
): ResolvedDeepSeekConfig {
  const fallbackKey =
    task === "moderation"
      ? getAiApiKey("moderation", "deepseek") || getDeepSeekApiKey()
      : getAiApiKey("reasoning", "deepseek") || getDeepSeekApiKey();
  return {
    apiKey: override?.apiKey ?? fallbackKey,
    model: override?.model ?? getAiModel(task, "deepseek"),
    apiUrl: override?.apiUrl ?? getAiApiUrl(task, "deepseek"),
  };
}

function extractBase64(input: Buffer | string): string {
  return Buffer.isBuffer(input)
    ? input.toString("base64")
    : input.replace(/^data:image\/[a-zA-Z+]+;base64,/, "");
}

async function requestModeration(
  prompt: string,
  systemPrompt: string,
  config: ResolvedDeepSeekConfig,
): Promise<ModerationAiResult> {
  if (!config.apiKey) {
    return SAFE_NO_KEY;
  }

  try {
    const response = await fetch(config.apiUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt },
        ],
        response_format: { type: "json_object" },
        temperature: 0.0,
      }),
    });

    if (!response.ok) {
      log.error("DeepSeek API error", {
        status: response.status,
        body: await response.text(),
      });
      return SAFE_ERROR;
    }

    const parsedEnvelope = DeepSeekChatResponseSchema.safeParse(await response.json());
    const rawContent = parsedEnvelope.success
      ? parsedEnvelope.data.choices?.[0]?.message?.content
      : undefined;
    if (!rawContent) {
      return SAFE_ERROR;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawContent);
    } catch {
      return SAFE_ERROR;
    }
    return normalizeModerationPayload(parsed, 0.95);
  } catch (error) {
    log.error("Error invoking DeepSeek moderation", { error: errorMessage(error) });
    return SAFE_ERROR;
  }
}

async function requestVisionModeration(
  prompt: string,
  systemPrompt: string,
  dataUri: string,
  config: ResolvedDeepSeekConfig,
): Promise<ModerationAiResult> {
  if (!config.apiKey) {
    return SAFE_NO_KEY;
  }

  try {
    const response = await fetch(config.apiUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: dataUri } },
            ],
          },
        ],
        response_format: { type: "json_object" },
        temperature: 0.0,
      }),
    });

    if (!response.ok) {
      log.error("DeepSeek Image API error", {
        status: response.status,
        body: await response.text(),
      });
      return SAFE_ERROR;
    }

    const parsedEnvelope = DeepSeekChatResponseSchema.safeParse(await response.json());
    const rawContent = parsedEnvelope.success
      ? parsedEnvelope.data.choices?.[0]?.message?.content
      : undefined;
    if (!rawContent) {
      return SAFE_ERROR;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawContent);
    } catch {
      return SAFE_ERROR;
    }
    return normalizeModerationPayload(parsed, 0.95);
  } catch (error) {
    log.error("Error invoking DeepSeek image moderation", { error: errorMessage(error) });
    return SAFE_ERROR;
  }
}

export class DeepSeekProvider implements AiProvider {
  constructor(
    private readonly moderationConfig?: DeepSeekProviderConfig,
    private readonly reasoningConfig?: DeepSeekProviderConfig,
  ) {}

  async moderateText(
    text: string,
    context: "VACANCY" | "POST" | "COMMENT" = "POST",
  ): Promise<ModerationAiResult> {
    const prompt = `
Eres el motor de moderación y cumplimiento normativo de JobNet (plataforma profesional de empleo y comunidad laboral).
Analiza el siguiente texto en contexto de "${context}".

Políticas estrictas:
1. DISCRIMINACION LABORAL (especialmente en ofertas de empleo / VACANCY): Rechaza restricciones injustificadas de género ("solo mujeres/hombres"), edad máxima arbitraria ("máximo 28 años", "menor de 30"), exigencia de "buena presentación" / "apariencia física", estado civil o embarazo.
2. ESTAFAS LABORALES Y FRAUDES: Rechaza ofertas que requieran inversión previa del candidato, depósitos para uniformes, trámites o exámenes, o esquemas piramidales / cripto.
3. DISCURSO DE ODIO: Prohibido cualquier ataque o degradación por raza, origen, religión, orientación sexual o discapacidad.
4. ACOSO Y VIOLENCIA: Prohibido hostigamiento, amenazas o agresión personal.
5. CONTENIDO SEXUALMENTE EXPLÍCITO (NSFW): Prohibido terminantemente contenido pornográfico, menciones directas a actos sexuales, prostitución o escorts en esta plataforma profesional.

Texto a analizar:
"""${text}"""

Responde ÚNICAMENTE con un objeto JSON válido con este esquema exacto:
{
  "safe": boolean,
  "confidence": number,
  "flaggedCategories": string[],
  "reason": string or null
}
`;
    const systemPrompt =
      "Eres un asistente de moderación de contenido estricto. Siempre respondes únicamente en formato JSON válido.";
    const config = resolveConfig("moderation", this.moderationConfig);
    return requestModeration(prompt, systemPrompt, config);
  }

  async moderateImage(
    imageInput: Buffer | string,
    mimeType: string = "image/jpeg",
  ): Promise<ModerationAiResult> {
    const prompt = `
Analiza esta imagen subida a la plataforma profesional de empleo JobNet.
Políticas estrictas de moderación:
1. NSFW / CONTENIDO SEXUAL: Desnudez explícita, lencería no laboral, poses sugerentes de contenido para adultos.
2. VIOLENCIA / GORE: Armas, sangre, agresiones o material gráfico perturbador.
3. SÍMBOLOS DE ODIO: Esvásticas, símbolos extremistas o grupos de odio.
4. TEXTO INCORPORADO OFENSIVO / MEMES: Lee el texto incrustado y verifica que no contenga insultos, acoso o estafas.

Responde ÚNICAMENTE con este JSON exacto:
{
  "safe": boolean,
  "confidence": number,
  "flaggedCategories": string[],
  "reason": string or null
}
`;
    const config = resolveConfig("moderation", this.moderationConfig);
    const dataUri = `data:${mimeType};base64,${extractBase64(imageInput)}`;
    return requestVisionModeration(
      prompt,
      "Eres un moderador de visión artificial. Responde únicamente en formato JSON.",
      dataUri,
      config,
    );
  }

  async moderateDocument(
    documentInput: Buffer | string,
    _mimeType: string,
    text?: string,
  ): Promise<ModerationAiResult> {
    if (text && text.trim().length > 0) {
      return this.moderateText(
        `Documento adjunto profesional:\n${text.substring(0, 4000)}`,
        "POST",
      );
    }

    const rawText = Buffer.isBuffer(documentInput)
      ? documentInput.toString("utf-8").replace(/[^\x20-\x7E\n]/g, " ")
      : String(documentInput);

    return this.moderateText(`Documento profesional:\n${rawText.substring(0, 3000)}`, "POST");
  }

  async requestRanking(
    vacancy: VacancyRankingInput,
    candidates: CandidateRankingInput[],
  ): Promise<RankingResponse> {
    const config = resolveConfig("reasoning", this.reasoningConfig);
    if (!config.apiKey) {
      throw new Error("DeepSeek API key is not configured.");
    }

    const { systemPrompt, userPrompt } = buildRankingPrompts(vacancy, candidates);
    const response = await fetch(config.apiUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        response_format: { type: "json_object" },
        temperature: 0.1,
      }),
    });

    if (!response.ok) {
      log.error("ATS Ranking error", {
        status: response.status,
        body: await response.text(),
      });
      throw new Error(`AI API error status: ${response.status}`);
    }

    const parsedEnvelope = DeepSeekChatResponseSchema.safeParse(await response.json());
    const content = parsedEnvelope.success
      ? parsedEnvelope.data.choices?.[0]?.message?.content
      : undefined;
    if (!content) {
      throw new Error("No response content from ATS ranking.");
    }

    const parsed: unknown = JSON.parse(content);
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
      log.error("Error generating DeepSeek ATS ranking", { error: errorMessage(error) });
      return { ranking: [], summary: undefined };
    }
  }
}
