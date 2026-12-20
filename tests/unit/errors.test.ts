import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  TooManyRequestsError,
  UnauthorizedError,
  UpstreamError,
  ValidationError,
  describeErrorForLog,
  isAppError,
  mapErrorToHttp,
} from "../../src/shared/errors";

describe("shared/errors", () => {
  it("constructs typed AppError subclasses with expected status and code", () => {
    expect(new ValidationError("bad", [{ field: "x" }])).toMatchObject({
      statusCode: 400,
      code: "VALIDATION_ERROR",
      message: "bad",
      details: [{ field: "x" }],
    });
    expect(new UnauthorizedError().statusCode).toBe(401);
    expect(new ForbiddenError().statusCode).toBe(403);
    const notFound = new NotFoundError("VACANCY_NOT_FOUND", "Vacante no encontrada");
    expect(notFound).toMatchObject({ statusCode: 404, code: "VACANCY_NOT_FOUND" });
    expect(new ConflictError().statusCode).toBe(409);
    expect(new TooManyRequestsError("slow down", 30).details).toEqual({ retryAfterSeconds: 30 });
    expect(new UpstreamError().statusCode).toBe(502);
    expect(new InternalError().statusCode).toBe(500);
    expect(isAppError(notFound)).toBe(true);
    expect(isAppError(new Error("plain"))).toBe(false);
  });

  it("maps AppError to HTTP with requestId and details", () => {
    const mapped = mapErrorToHttp(
      new ValidationError("Datos inválidos", [{ field: "email", message: "requerido" }]),
      "req-123",
    );
    expect(mapped.statusCode).toBe(400);
    expect(mapped.body).toEqual({
      error: "Datos inválidos",
      code: "VALIDATION_ERROR",
      details: [{ field: "email", message: "requerido" }],
      requestId: "req-123",
    });
  });

  it("maps ZodError to 400 VALIDATION_ERROR with field issues", () => {
    const schema = z.object({ name: z.string().min(2), age: z.number() });
    const parsed = schema.safeParse({ name: "A", age: "x" });
    expect(parsed.success).toBe(false);
    const mapped = mapErrorToHttp(parsed.error);
    expect(mapped.statusCode).toBe(400);
    expect(mapped.body.code).toBe("VALIDATION_ERROR");
    expect(Array.isArray(mapped.body.details)).toBe(true);
    expect((mapped.body.details as Array<{ field: string }>)[0].field).toBe("name");
  });

  it("maps DynamoDB ConditionalCheckFailedException to 409 CONFLICT", () => {
    const err = new Error("conditional");
    err.name = "ConditionalCheckFailedException";
    const mapped = mapErrorToHttp(err, "req-9");
    expect(mapped.statusCode).toBe(409);
    expect(mapped.body).toEqual({
      error: "El recurso ya existe o fue modificado por otra operación.",
      code: "CONFLICT",
      requestId: "req-9",
    });
  });

  it("maps unknown errors to a generic 500 without leaking internal messages", () => {
    const mapped = mapErrorToHttp(new Error("secret AWS table name"), "req-500");
    expect(mapped.statusCode).toBe(500);
    expect(mapped.body).toEqual({
      error: "Error interno del servidor.",
      code: "INTERNAL_ERROR",
      requestId: "req-500",
    });
    expect(JSON.stringify(mapped.body)).not.toContain("secret AWS");
    expect(mapErrorToHttp("boom").statusCode).toBe(500);
  });

  it("describes errors safely for logs", () => {
    expect(describeErrorForLog(new TypeError("oops"))).toEqual({
      name: "TypeError",
      message: "oops",
    });
    expect(describeErrorForLog("string-throw")).toEqual({
      name: "UnknownError",
      message: "Non-Error value thrown",
    });
  });
});
