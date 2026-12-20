import { describe, it, expect } from "vitest";
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { QueryCommandOutput } from "@aws-sdk/lib-dynamodb";
import {
  Keys,
  Prefix,
  assertKeySegment,
  buildUpdateExpression,
  errorInfo,
  extractIdFromPk,
  isConditionalCheckFailedError,
  isGoneError,
  pk,
  queryAllPages,
  sanitizeItem,
  sk,
  withoutNullish,
} from "../../src/shared/db";

describe("shared/db keys", () => {
  it("builds canonical entity keys", () => {
    expect(Keys.profile("u-1")).toEqual({ PK: "USER#u-1", SK: "PROFILE" });
    expect(Keys.user("u-1")).toEqual({ PK: "USER#u-1" });
    expect(Keys.profileRoleIndex("ORGANIZACION", "ACTIVO")).toEqual({
      GSI1PK: "PROFILE",
      GSI1SK: "ROLE#ORGANIZACION#STATUS#ACTIVO",
    });
    expect(Keys.notification("u-1", "2026-01-01T00:00:00.000Z", "n-1")).toEqual({
      PK: "USER#u-1",
      SK: "NOTIFICATION#2026-01-01T00:00:00.000Z#n-1",
    });
    expect(Keys.pushSubscription("u-1", "abc")).toEqual({
      PK: "USER#u-1",
      SK: "PUSH_SUB#abc",
    });
    expect(Keys.wsConnection("c-1")).toEqual({ PK: "WS_CONNECTION#c-1", SK: "METADATA" });
    expect(Keys.userWsConnection("u-1", "c-1")).toEqual({
      PK: "USER#u-1",
      SK: "WS_CONNECTION#c-1",
    });
    expect(Keys.moderatorWsConnection("c-1")).toEqual({
      PK: "ROLE#MODERATOR",
      SK: "WS_CONNECTION#c-1",
    });
    expect(Keys.vacancy("j-1")).toEqual({ PK: "VACANCY#j-1", SK: "METADATA" });
    expect(Keys.vacancyIndex("2026-01-01")).toEqual({
      GSI1PK: "VACANCIES",
      GSI1SK: "2026-01-01",
    });
    expect(Keys.vacancyLike("j-1", "u-1")).toEqual({ PK: "VACANCY#j-1", SK: "LIKE#u-1" });
    expect(Keys.vacancyBookmark("j-1", "u-1")).toEqual({
      PK: "VACANCY#j-1",
      SK: "BOOKMARK#u-1",
      GSI1PK: "BOOKMARK#u-1",
      GSI1SK: "VACANCY#j-1",
    });
    expect(Keys.vacancyComment("j-1", "2026-01-01")).toEqual({
      PK: "VACANCY#j-1",
      SK: "COMMENT#2026-01-01",
    });
    expect(Keys.vacancyComment("j-1", "2026-01-01", "c-1")).toEqual({
      PK: "VACANCY#j-1",
      SK: "COMMENT#2026-01-01#c-1",
    });
    expect(Keys.applicationByJob("j-1", "c-1")).toEqual({
      PK: "VACANCY#j-1",
      SK: "APP#c-1",
    });
    expect(Keys.legacyApplicationByJob("j-1", "c-1")).toEqual({
      PK: "JOB#j-1",
      SK: "APP#c-1",
    });
    expect(Keys.applicationByCandidate("c-1", "j-1")).toEqual({
      PK: "USER#c-1",
      SK: "APP#j-1",
    });
    expect(Keys.aiRanking("j-1")).toEqual({ PK: "VACANCY#j-1", SK: "AI_RANKING" });
    expect(Keys.vacancyAiCooldown("j-1")).toEqual({ PK: "VACANCY#j-1", SK: "AI_COOLDOWN" });
    expect(Keys.userAiCooldown("u-1")).toEqual({ PK: "USER#u-1", SK: "AI_COOLDOWN" });
    expect(Keys.chatMessage("j-1", "c-1", "2026", "m-1")).toEqual({
      PK: "CHAT#j-1#c-1",
      SK: "MSG#2026#m-1",
    });
    expect(Keys.appealMessage("a-1", "2026", "m-1")).toEqual({
      PK: "APPEAL_CHAT#a-1",
      SK: "MSG#2026#m-1",
    });
    expect(Keys.supportTicket("t-1")).toEqual({ PK: "SUPPORT#t-1", SK: "METADATA" });
    expect(Keys.supportMessage("t-1", "2026", "m-1")).toEqual({
      PK: "SUPPORT#t-1",
      SK: "MSG#2026#m-1",
    });
    expect(Keys.post("p-1")).toEqual({ PK: "POST#p-1", SK: "METADATA" });
    expect(Keys.postIndex("u-1", "p-1")).toEqual({
      GSI1PK: "POSTS#u-1",
      GSI1SK: "POST#p-1",
    });
    expect(Keys.postLike("p-1", "u-1")).toEqual({ PK: "POST#p-1", SK: "LIKE#u-1" });
    expect(Keys.postBookmark("p-1", "u-1")).toEqual({
      PK: "POST#p-1",
      SK: "BOOKMARK#u-1",
      GSI1PK: "BOOKMARK#u-1",
      GSI1SK: "POST#p-1",
    });
    expect(Keys.postComment("p-1", "2026", "c-1")).toEqual({
      PK: "POST#p-1",
      SK: "COMMENT#2026#c-1",
    });
    expect(Keys.postComment("p-1", "2026")).toEqual({
      PK: "POST#p-1",
      SK: "COMMENT#2026",
    });
    expect(Keys.catalogItem("s-1")).toEqual({ PK: "CATALOG#s-1", SK: "CATALOG" });
    expect(Keys.catalogIndex("Habilidad")).toEqual({
      GSI1PK: "CATALOG",
      GSI1SK: "CATEGORY#Habilidad",
    });
    expect(Keys.incident("i-1")).toEqual({ PK: "INCIDENT#i-1", SK: "METADATA" });
    expect(Keys.auditLog("a-1")).toEqual({ PK: "AUDIT#a-1", SK: "METADATA" });
    expect(Keys.suspension("org-1")).toEqual({
      PK: "SUSPENSION#org-1",
      SK: "GRACE_PERIOD",
    });
    expect(Keys.vacancySuspension("j-1")).toEqual({
      PK: "VACANCY_SUSPENSION#j-1",
      SK: "GRACE_PERIOD",
    });
    expect(Keys.verification("org-1")).toEqual({
      PK: "VERIFICATION#org-1",
      SK: "METADATA",
    });
    expect(Keys.blockedDomain("evil.test")).toEqual({
      PK: "BLOCKED_DOMAIN#evil.test",
      SK: "METADATA",
    });
    expect(Keys.termsCurrent()).toEqual({ PK: "CONFIG#TERMS", SK: "CURRENT" });
    expect(Keys.termsVersion("2026-01-01")).toEqual({
      PK: "CONFIG#TERMS",
      SK: "VERSION#2026-01-01",
    });
    expect(Prefix.USER).toBe("USER");
  });

  it("rejects empty or delimiter-injected segments", () => {
    expect(() => assertKeySegment("", "id")).toThrow(/empty/);
    expect(() => assertKeySegment("a#b", "id")).toThrow(/delimiter/);
    expect(() => Keys.profile("bad#id")).toThrow();
    expect(() => pk("USER", "")).toThrow();
    expect(() => sk("COMMENT", "x#y")).toThrow();
    expect(sk("METADATA")).toBe("METADATA");
    expect(extractIdFromPk("USER#abc", "USER")).toBe("abc");
    expect(extractIdFromPk("VACANCY#abc", "USER")).toBe("");
  });
});

describe("shared/db helpers", () => {
  it("sanitizeItem removes null/undefined/empty string but keeps false/0/arrays", () => {
    const input = {
      a: "ok",
      b: null,
      c: undefined,
      d: "",
      e: false,
      f: 0,
      g: [],
      h: {},
    };
    expect(sanitizeItem(input)).toEqual({ a: "ok", e: false, f: 0, g: [], h: {} });
    expect(withoutNullish(input)).toEqual({ a: "ok", d: "", e: false, f: 0, g: [], h: {} });
  });

  it("builds update expressions skipping undefined values", () => {
    const parts = buildUpdateExpression({ status: "RECHAZADO", motivo: undefined, count: 0 });
    expect(parts.UpdateExpression).toBe("SET #f0 = :v0, #f1 = :v1");
    expect(parts.ExpressionAttributeNames).toEqual({ "#f0": "status", "#f1": "count" });
    expect(parts.ExpressionAttributeValues).toEqual({ ":v0": "RECHAZADO", ":v1": 0 });
    expect(() => buildUpdateExpression({ a: undefined })).toThrow("No fields to update");
  });

  it("detects DynamoDB conditional failures and WebSocket gone errors", () => {
    const conditional = new Error("failed");
    conditional.name = "ConditionalCheckFailedException";
    expect(isConditionalCheckFailedError(conditional)).toBe(true);
    expect(isConditionalCheckFailedError(new Error("other"))).toBe(false);
    expect(isConditionalCheckFailedError(null)).toBe(false);

    const gone = new Error("gone");
    gone.name = "GoneException";
    expect(isGoneError(gone)).toBe(true);
    expect(isGoneError({ statusCode: 410 })).toBe(true);
    expect(isGoneError({ statusCode: 500 })).toBe(false);
    expect(isGoneError("x")).toBe(false);

    expect(errorInfo(new Error("x"))).toEqual({ name: "Error", message: "x" });
    expect(errorInfo(5)).toEqual({ name: "UnknownError", message: "Non-Error value thrown" });
  });

  it("queryAllPages follows LastEvaluatedKey and enforces maxPages", async () => {
    const pages: QueryCommandOutput[] = [
      { Items: [{ id: "1" }], LastEvaluatedKey: { PK: "a", SK: "1" } },
      { Items: [{ id: "2" }] },
    ];
    const received: string[] = [];
    const client = {
      send: async (command: QueryCommand): Promise<QueryCommandOutput> => {
        const input = command.input;
        received.push(input.ExclusiveStartKey ? "with-key" : "first");
        const next = pages.shift();
        if (!next) throw new Error("no more pages");
        return next;
      },
    };

    const result = await queryAllPages(client, {
      TableName: "t",
      KeyConditionExpression: "PK = :pk",
    });
    expect(result.items).toEqual([{ id: "1" }, { id: "2" }]);
    expect(result.pages).toBe(2);
    expect(received).toEqual(["first", "with-key"]);

    const endless = {
      send: async (): Promise<QueryCommandOutput> => ({
        Items: [],
        LastEvaluatedKey: { PK: "a", SK: "b" },
      }),
    };
    await expect(queryAllPages(endless, { TableName: "t" }, { maxPages: 2 })).rejects.toThrow(
      /Pagination limit exceeded/,
    );
  });
});
