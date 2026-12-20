import { randomUUID } from "node:crypto";

/**
 * Generates a UUID v4 identifier. Use this instead of Math.random()-based IDs.
 */
export function newId(): string {
  return randomUUID();
}

/**
 * Generates an opaque ID with an optional prefix, e.g. `newPrefixedId("ticket")`.
 */
export function newPrefixedId(prefix: string): string {
  const cleanPrefix = prefix.trim().replace(/[^a-zA-Z0-9_-]/g, "");
  return cleanPrefix ? `${cleanPrefix}-${randomUUID()}` : randomUUID();
}
