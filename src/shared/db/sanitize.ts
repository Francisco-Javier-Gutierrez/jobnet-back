/**
 * Removes attributes whose value is null, undefined or an empty string.
 * DynamoDB items should omit absent optional attributes (rules.md §5A).
 */
export function sanitizeItem<T extends Record<string, unknown>>(item: T): Partial<T> {
  const entries = Object.entries(item).filter(
    ([, value]) => value !== null && value !== undefined && value !== "",
  );
  return Object.fromEntries(entries) as Partial<T>;
}

/** Same as sanitizeItem but preserves booleans, zero and empty arrays/objects. */
export function withoutNullish<T extends Record<string, unknown>>(item: T): Partial<T> {
  const entries = Object.entries(item).filter(([, value]) => value !== null && value !== undefined);
  return Object.fromEntries(entries) as Partial<T>;
}
