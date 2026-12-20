import type { APIGatewayProxyResult } from "aws-lambda";
import type { ZodType } from "zod";
import { BASE_JSON_HEADERS } from "../shared/http/response";
import type { HttpHeaders } from "../shared/http/response";
import type { ParseResult } from "../shared/http/request-parsers";
import {
  parseJsonBody as sharedParseJsonBody,
  validateSchema as sharedValidateSchema,
  validateAndParse as sharedValidateAndParse,
} from "../shared/http/request-parsers";

/**
 * LEGACY FACADE: parsing/validation logic now lives in
 * `src/shared/http/request-parsers.ts` and `src/shared/validation/schemas.ts`.
 * Public API is preserved so existing handlers/tests keep working during F1-F9.
 */

export {
  safeIdSchema,
  safeText,
  nonNegativeNumber,
  positiveInteger,
  modalidadEnum,
  estadoVacanteEnum,
  userRoleEnum,
} from "../shared/validation/schemas";

export const defaultCorsHeaders = BASE_JSON_HEADERS;

type LegacyParseResult<T> =
  { success: true; data: T } | { success: false; response: APIGatewayProxyResult };

const asLegacy = <T>(result: ParseResult<T>): LegacyParseResult<T> =>
  result as LegacyParseResult<T>;

/**
 * Parses raw Lambda body string safely.
 * Returns 400 Bad Request if syntax is malformed instead of throwing a 500.
 */
export function parseJsonBody<T = any>(
  rawBody: string | null | undefined,
  headers: Record<string, any> = defaultCorsHeaders,
): LegacyParseResult<T> {
  return asLegacy(sharedParseJsonBody<T>(rawBody, headers as HttpHeaders));
}

/**
 * Validates arbitrary data against a Zod schema.
 * Formats validation issues clearly and returns a 400 Bad Request response on failure.
 */
export function validateSchema<T>(
  data: unknown,
  schema: ZodType<T>,
  headers: Record<string, any> = defaultCorsHeaders,
): LegacyParseResult<T> {
  return asLegacy(sharedValidateSchema(data, schema, headers as HttpHeaders));
}

/** Combines safe JSON parsing and Zod schema validation in a single call. */
export function validateAndParse<T>(
  rawBody: string | null | undefined,
  schema: ZodType<T>,
  headers: Record<string, any> = defaultCorsHeaders,
): LegacyParseResult<T> {
  return asLegacy(sharedValidateAndParse(rawBody, schema, headers as HttpHeaders));
}
