import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import {
  BASE_JSON_HEADERS,
  buildCorsHeaders,
  created,
  fail,
  getRequestId,
  isOriginAllowed,
  jsonResponse,
  noContent,
  ok,
  parseJsonBody,
  parseParams,
  resolveAllowedOrigin,
  runHttpHandler,
  validateAndParse,
  validateSchema,
} from "../../src/shared/http";
import { ForbiddenError, UnauthorizedError } from "../../src/shared/errors";

describe("shared/http response helpers", () => {
  it("builds consistent JSON responses and merges headers", () => {
    const res = ok({ hello: "world" }, { "Access-Control-Allow-Origin": "https://app.test" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["Content-Type"]).toBe("application/json");
    expect(res.headers["Access-Control-Allow-Origin"]).toBe("https://app.test");
    expect(JSON.parse(res.body)).toEqual({ hello: "world" });

    expect(created({ id: 1 }).statusCode).toBe(201);
    expect(noContent()).toMatchObject({ statusCode: 204, body: "" });
    const failed = fail(422, "INVALID", "bad field", [{ field: "a" }]);
    expect(failed.statusCode).toBe(422);
    expect(JSON.parse(failed.body)).toEqual({
      error: "bad field",
      code: "INVALID",
      details: [{ field: "a" }],
    });
    expect(jsonResponse(200, { a: 1 }).headers).toEqual(BASE_JSON_HEADERS);
    expect(fail(400, "X", "y").body).not.toContain("details");
  });
});

describe("shared/http cors helpers", () => {
  it("builds cors headers and evaluates allowlists", () => {
    expect(buildCorsHeaders()).toEqual({
      "Access-Control-Allow-Origin": "*",
      "Content-Type": "application/json",
    });
    expect(buildCorsHeaders("https://app.test")).toEqual({
      "Access-Control-Allow-Origin": "https://app.test",
      "Access-Control-Allow-Credentials": true,
      "Content-Type": "application/json",
    });
    const allowed = ["https://a.test", "https://b.test"];
    expect(isOriginAllowed(null, allowed)).toBe(true);
    expect(isOriginAllowed("https://a.test", allowed)).toBe(true);
    expect(isOriginAllowed("https://evil.test", allowed)).toBe(false);
    expect(resolveAllowedOrigin(undefined, allowed)).toBeNull();
    expect(resolveAllowedOrigin("https://b.test", allowed)).toBe("https://b.test");
    expect(resolveAllowedOrigin("https://evil.test", allowed)).toBeNull();
  });
});

describe("shared/http request parsers", () => {
  it("parseJsonBody handles valid, empty, object and malformed bodies", () => {
    expect(parseJsonBody('{"a":1}')).toEqual({ success: true, data: { a: 1 } });
    expect(parseJsonBody(null)).toEqual({ success: true, data: {} });
    expect(parseJsonBody(undefined)).toEqual({ success: true, data: {} });
    expect(parseJsonBody("")).toMatchObject({ success: false });
    expect(parseJsonBody({ a: 2 })).toEqual({ success: true, data: { a: 2 } });
    expect(parseJsonBody(42)).toMatchObject({ success: false });

    const invalid = parseJsonBody("{broken");
    expect(invalid.success).toBe(false);
    if (!invalid.success) {
      expect(invalid.response.statusCode).toBe(400);
      expect(JSON.parse(invalid.response.body)).toEqual({
        error: "Sintaxis JSON inválida en el cuerpo de la solicitud.",
        code: "INVALID_JSON",
      });
    }
  });

  it("validateSchema / validateAndParse / parseParams validate with Zod", () => {
    const schema = z.object({ name: z.string().min(2), age: z.number().int() });
    const okRes = validateSchema({ name: "Ana", age: 30 }, schema);
    expect(okRes).toEqual({ success: true, data: { name: "Ana", age: 30 } });

    const bad = validateSchema({ name: "A", age: 1.5 }, schema);
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.response.statusCode).toBe(400);
      const payload = JSON.parse(bad.response.body) as {
        code: string;
        details: Array<{ field: string; message: string }>;
      };
      expect(payload.code).toBe("VALIDATION_ERROR");
      expect(payload.details.map((d) => d.field)).toEqual(["name", "age"]);
    }

    const combined = validateAndParse(JSON.stringify({ name: "Luis", age: 22 }), schema);
    expect(combined.success).toBe(true);
    const badJson = validateAndParse("{oops", schema);
    expect(badJson.success).toBe(false);

    const querySchema = z.object({ page: z.coerce.number().int().min(1) });
    expect(parseParams({ page: "2" }, querySchema)).toEqual({ success: true, data: { page: 2 } });
    expect(parseParams(null, querySchema).success).toBe(false);
  });
});

describe("shared/http handler wrapper", () => {
  it("extracts requestId from header or requestContext", () => {
    expect(getRequestId({ headers: { "x-request-id": "hdr-1" } })).toBe("hdr-1");
    expect(getRequestId({ headers: {}, requestContext: { requestId: "ctx-1" } })).toBe("ctx-1");
    expect(getRequestId({})).toBe("unknown");
  });

  it("returns handler response on success", async () => {
    const res = await runHttpHandler({ headers: { "x-request-id": "req-1" } }, async () =>
      ok({ done: true }),
    );
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ done: true });
  });

  it("maps domain errors and unknown errors without leaking internals", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const unauthorized = await runHttpHandler(
        { requestContext: { requestId: "r-401" } },
        async () => {
          throw new UnauthorizedError("Token requerido");
        },
      );
      expect(unauthorized.statusCode).toBe(401);
      expect(JSON.parse(unauthorized.body)).toEqual({
        error: "Token requerido",
        code: "UNAUTHORIZED",
        requestId: "r-401",
      });
      expect(warn).toHaveBeenCalled();

      const forbidden = await runHttpHandler({}, async () => {
        throw new ForbiddenError();
      });
      expect(forbidden.statusCode).toBe(403);

      const crashed = await runHttpHandler({ headers: { "x-request-id": "r-500" } }, async () => {
        throw new Error("internal aws detail");
      });
      expect(crashed.statusCode).toBe(500);
      expect(crashed.body).not.toContain("internal aws detail");
      expect(JSON.parse(crashed.body).code).toBe("INTERNAL_ERROR");
      expect(error).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });
});
