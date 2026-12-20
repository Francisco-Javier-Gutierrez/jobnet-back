import { describe, it, expect } from "vitest";
import { newId, newPrefixedId } from "../../src/shared/ids";
import { addDays, addDaysIso, daysBetween, nowIso, toEpochSeconds } from "../../src/shared/time";

describe("shared/ids", () => {
  it("generates UUID v4 identifiers", () => {
    const id = newId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(newId()).not.toBe(id);
  });

  it("generates prefixed identifiers and sanitizes the prefix", () => {
    const id = newPrefixedId("ticket");
    expect(id).toMatch(/^ticket-[0-9a-f-]{36}$/i);
    const sanitized = newPrefixedId("bad prefix!#");
    expect(sanitized).toMatch(/^badprefix-/);
    expect(newPrefixedId("   ")).toMatch(/^[0-9a-f-]{36}$/i);
  });
});

describe("shared/time", () => {
  const fixed = new Date("2026-01-01T00:00:00.000Z");

  it("formats ISO timestamps and epoch seconds", () => {
    expect(nowIso(fixed)).toBe("2026-01-01T00:00:00.000Z");
    expect(toEpochSeconds(fixed)).toBe(Math.floor(fixed.getTime() / 1000));
    expect(toEpochSeconds("2026-01-01T00:00:00.000Z")).toBe(Math.floor(fixed.getTime() / 1000));
    expect(toEpochSeconds(fixed.getTime())).toBe(Math.floor(fixed.getTime() / 1000));
  });

  it("adds days and computes day differences", () => {
    const plus3 = addDays(fixed, 3);
    expect(plus3.toISOString()).toBe("2026-01-04T00:00:00.000Z");
    expect(addDaysIso("2026-01-01T00:00:00.000Z", 30)).toBe("2026-01-31T00:00:00.000Z");
    expect(daysBetween(fixed, "2026-01-04T00:00:00.000Z")).toBe(3);
    expect(daysBetween(fixed, new Date("2026-01-01T12:00:00.000Z"))).toBe(1);
    expect(daysBetween("2026-01-04T00:00:00.000Z", fixed)).toBe(-3);
  });
});
