import type { HttpHeaders } from "./response";

/**
 * Builds the standard JSON/CORS headers for a Lambda response.
 * Defaults to "*" to preserve legacy handler behavior; new controllers should pass
 * the resolved allowlisted origin (or omit CORS headers when API Gateway handles CORS).
 */
export function buildCorsHeaders(origin = "*"): HttpHeaders {
  return {
    "Access-Control-Allow-Origin": origin,
    ...(origin !== "*" ? { "Access-Control-Allow-Credentials": true } : {}),
    "Content-Type": "application/json",
  };
}

export function isOriginAllowed(
  origin: string | null | undefined,
  allowedOrigins: string[],
): boolean {
  if (!origin) return true; // non-browser/server-to-server requests
  return allowedOrigins.includes(origin);
}

export function resolveAllowedOrigin(
  origin: string | null | undefined,
  allowedOrigins: string[],
): string | null {
  if (!origin) return null;
  return allowedOrigins.includes(origin) ? origin : null;
}
