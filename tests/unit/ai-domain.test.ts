import { describe, it, expect } from "vitest";
import { parseModerationAiResult, parseRankingResponse } from "../../src/modules/ai/domain/ai";

describe("AI domain schemas", () => {
  it("normalizes valid moderation payloads and fails open on invalid ones", () => {
    expect(
      parseModerationAiResult({
        safe: false,
        confidence: 0.9,
        flaggedCategories: ["SCAM"],
        reason: "Fraude",
      }),
    ).toEqual({
      safe: false,
      confidence: 0.9,
      flaggedCategories: ["SCAM"],
      reason: "Fraude",
    });
    expect(parseModerationAiResult({ safe: true })).toEqual({
      safe: true,
      confidence: 0.95,
      flaggedCategories: [],
      reason: null,
    });
    expect(parseModerationAiResult({ nope: true })).toEqual({
      safe: true,
      confidence: 0.5,
      flaggedCategories: [],
      reason: null,
    });
  });

  it("parses ranking payloads with defaults for missing fields", () => {
    const parsed = parseRankingResponse({
      ranking: [{ candidateId: "cand-1", matchPercentage: 88 }],
      summary: "Resumen",
    });
    expect(parsed.summary).toBe("Resumen");
    expect(parsed.ranking).toHaveLength(1);
    expect(parsed.ranking[0]?.candidateId).toBe("cand-1");
    expect(parseRankingResponse("bad")).toEqual({ ranking: [], summary: undefined });
  });
});
