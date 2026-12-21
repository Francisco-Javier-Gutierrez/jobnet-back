import type { ZodType } from "zod";
import { jsonResponse } from "./response";
import type { HttpHeaders, LambdaHttpResponse } from "./response";
import { BASE_JSON_HEADERS } from "./response";

export type ParseResult<T> =
  { success: true; data: T } | { success: false; response: LambdaHttpResponse };

export interface FieldIssue {
  field: string;
  message: string;
}

/**
 * Safely parses a raw request body.
 * Returns 400 INVALID_JSON instead of throwing a 500 on malformed JSON.
 */
export function parseJsonBody<T = unknown>(
  rawBody: unknown,
  headers: HttpHeaders = BASE_JSON_HEADERS,
): ParseResult<T> {
  if (rawBody === null || rawBody === undefined) {
    return { success: true, data: {} as T };
  }

  if (typeof rawBody === "object") {
    return { success: true, data: rawBody as T };
  }

  if (typeof rawBody !== "string" || rawBody.trim() === "") {
    return {
      success: false,
      response: jsonResponse(
        400,
        {
          error: "El cuerpo de la solicitud debe ser un objeto JSON válido.",
          code: "INVALID_JSON",
        },
        headers,
      ),
    };
  }

  try {
    const parsed = JSON.parse(rawBody) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        success: false,
        response: jsonResponse(
          400,
          {
            error: "El cuerpo de la solicitud debe ser un objeto JSON válido.",
            code: "INVALID_JSON",
          },
          headers,
        ),
      };
    }
    return { success: true, data: parsed as T };
  } catch {
    return {
      success: false,
      response: jsonResponse(
        400,
        {
          error: "Sintaxis JSON inválida en el cuerpo de la solicitud.",
          code: "INVALID_JSON",
        },
        headers,
      ),
    };
  }
}

/**
 * Validates arbitrary data against a Zod schema.
 * Returns 400 VALIDATION_ERROR with structured field issues on failure.
 */
export function validateSchema<T>(
  data: unknown,
  schema: ZodType<T>,
  headers: HttpHeaders = BASE_JSON_HEADERS,
): ParseResult<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details: FieldIssue[] = result.error.issues.map((issue) => ({
      field: issue.path.join(".") || "root",
      message: issue.message,
    }));
    return {
      success: false,
      response: jsonResponse(
        400,
        {
          error: "Error de validación en los datos enviados.",
          code: "VALIDATION_ERROR",
          details,
        },
        headers,
      ),
    };
  }
  return { success: true, data: result.data };
}

/** Combines safe JSON parsing and Zod validation in a single call. */
export function validateAndParse<T>(
  rawBody: unknown,
  schema: ZodType<T>,
  headers: HttpHeaders = BASE_JSON_HEADERS,
): ParseResult<T> {
  const parsed = parseJsonBody<unknown>(rawBody, headers);
  if (!parsed.success) return parsed;
  return validateSchema(parsed.data, schema, headers);
}

/** Validates path/query parameters (null/undefined treated as empty object). */
export function parseParams<T>(
  params: Record<string, string> | null | undefined,
  schema: ZodType<T>,
  headers: HttpHeaders = BASE_JSON_HEADERS,
): ParseResult<T> {
  return validateSchema(params ?? {}, schema, headers);
}
