const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Returns an ISO-8601 UTC timestamp for the given date (defaults to now). */
export function nowIso(date: Date = new Date()): string {
  return date.toISOString();
}

/** Converts a Date or ISO string to Unix epoch seconds (DynamoDB TTL format). */
export function toEpochSeconds(value: Date | string | number = new Date()): number {
  if (typeof value === "number") return Math.floor(value / 1000);
  const date = value instanceof Date ? value : new Date(value);
  return Math.floor(date.getTime() / 1000);
}

/** Adds days to a base date/ISO string and returns a new Date. */
export function addDays(base: Date | string, days: number): Date {
  const date = base instanceof Date ? new Date(base.getTime()) : new Date(base);
  return new Date(date.getTime() + days * MS_PER_DAY);
}

/** Adds days to a base date/ISO string and returns an ISO-8601 UTC string. */
export function addDaysIso(base: Date | string, days: number): string {
  return addDays(base, days).toISOString();
}

/** Whole days between two dates (b - a), rounded up (same semantics used for expiry alerts). */
export function daysBetween(a: Date | string, b: Date | string): number {
  const start = a instanceof Date ? a.getTime() : new Date(a).getTime();
  const end = b instanceof Date ? b.getTime() : new Date(b).getTime();
  return Math.ceil((end - start) / MS_PER_DAY);
}
