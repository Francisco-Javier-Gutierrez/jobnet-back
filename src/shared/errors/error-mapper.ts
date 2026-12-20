import { ZodError } from "zod";
import { AppError } from "./app-error";

export interface HttpErrorBody {
  error: string;
  code: string;
  details?: unknown;
  requestId?: string;
}

export interface MappedHttpError {
  statusCode: number;
  body: HttpErrorBody;
}

export interface FormattedIssue {
  field: string;
  message: string;
}

const isErrorWithName = (value: unknown, name: string): boolean =>
  typeof value === "object" &&
  value !== null &&
  "name" in value &&
  (value as { name?: unknown }).name === name;

/**
 * Maps any thrown value to a safe HTTP error payload:
 * - AppError -> its status/code/message/details
 * - ZodError -> 400 VALIDATION_ERROR with field issues
 * - ConditionalCheckFailedException -> 409 CONFLICT
 * - Everything else -> 500 INTERNAL_ERROR with a generic message (never leaks internal/AWS details)
 */
export function mapErrorToHttp(error: unknown, requestId?: string): MappedHttpError {
  const withRequestId = (body: HttpErrorBody): HttpErrorBody =>
    requestId ? { ...body, requestId } : body;

  if (error instanceof AppError) {
    return {
      statusCode: error.statusCode,
      body: withRequestId({
        error: error.message,
        code: error.code,
        ...(error.details !== undefined ? { details: error.details } : {}),
      }),
    };
  }

  if (error instanceof ZodError) {
    const details: FormattedIssue[] = error.issues.map((issue) => ({
      field: issue.path.join(".") || "root",
      message: issue.message,
    }));
    return {
      statusCode: 400,
      body: withRequestId({
        error: "Error de validación en los datos enviados.",
        code: "VALIDATION_ERROR",
        details,
      }),
    };
  }

  if (isErrorWithName(error, "ConditionalCheckFailedException")) {
    return {
      statusCode: 409,
      body: withRequestId({
        error: "El recurso ya existe o fue modificado por otra operación.",
        code: "CONFLICT",
      }),
    };
  }

  return {
    statusCode: 500,
    body: withRequestId({
      error: "Error interno del servidor.",
      code: "INTERNAL_ERROR",
    }),
  };
}

/** Returns a safe, non-sensitive summary of an unknown error for structured logging. */
export function describeErrorForLog(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return { name: error.name || "Error", message: error.message };
  }
  return { name: "UnknownError", message: "Non-Error value thrown" };
}
