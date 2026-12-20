import { z } from "zod";

/** Zod-validated moderation payload shared by AI providers. */
export const ModerationAiResultSchema = z.object({
  safe: z.boolean(),
  confidence: z.number().min(0).max(1).optional(),
  flaggedCategories: z.array(z.string()).optional(),
  reason: z.string().nullable().optional(),
});

export type ModerationAiResult = {
  safe: boolean;
  confidence: number;
  flaggedCategories: string[];
  reason: string | null;
};

/** Parses a provider text/JSON moderation response with fail-open legacy defaults. */
export function parseModerationAiResult(raw: unknown): ModerationAiResult {
  const parsed = ModerationAiResultSchema.safeParse(raw);
  if (!parsed.success) {
    return { safe: true, confidence: 0.5, flaggedCategories: [], reason: null };
  }
  return {
    safe: parsed.data.safe,
    confidence: parsed.data.confidence ?? 0.95,
    flaggedCategories: parsed.data.flaggedCategories ?? [],
    reason: parsed.data.reason ?? null,
  };
}

export const RankingCandidateSchema = z.object({
  candidateId: z.string(),
  name: z.string().optional(),
  titularProfesional: z.string().optional(),
  matchPercentage: z.number().optional(),
  tier: z.string().optional(),
  strengths: z.array(z.string()).optional(),
  gaps: z.array(z.string()).optional(),
  justification: z.string().optional(),
});

export const RankingResponseSchema = z.object({
  ranking: z.array(RankingCandidateSchema).optional().default([]),
  summary: z.string().optional(),
});

export type RankingResponse = z.infer<typeof RankingResponseSchema>;

/** Parses and normalizes AI ranking output, ignoring malformed entries. */
export function parseRankingResponse(raw: unknown): RankingResponse {
  const parsed = RankingResponseSchema.safeParse(raw);
  if (!parsed.success) return { ranking: [], summary: undefined };
  return parsed.data;
}

/** Provider-agnostic AI capabilities contract (moderation + ATS ranking). */
export interface AiProvider {
  moderateText(text: string, context: "VACANCY" | "POST" | "COMMENT"): Promise<ModerationAiResult>;
  moderateImage(imageInput: Buffer | string, mimeType: string): Promise<ModerationAiResult>;
  moderateDocument(
    documentInput: Buffer | string,
    mimeType: string,
    text?: string,
  ): Promise<ModerationAiResult>;
  rankCandidates(vacancy: unknown, candidates: unknown[]): Promise<RankingResponse>;
}
