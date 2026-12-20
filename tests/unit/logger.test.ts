import { describe, it, expect, vi, afterEach } from "vitest";
import { configureLogger, createLogger, redact } from "../../src/shared/logger";

describe("shared/logger", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    configureLogger("info");
  });

  it("writes structured JSON logs scoped by module and child context", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const logger = createLogger("jobs").child({ requestId: "req-1" });
    logger.info("Vacancy created", { jobId: "job-1" });

    expect(info).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(String(info.mock.calls[0][0])) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      level: "info",
      module: "jobs",
      message: "Vacancy created",
      requestId: "req-1",
      jobId: "job-1",
    });
    expect(typeof parsed.time).toBe("string");
  });

  it("redacts sensitive fields recursively", () => {
    expect(
      redact({
        authorization: "Bearer abc",
        nested: { password: "p", apiKey: "k", safe: "ok" },
        list: [{ token: "t", name: "n" }],
        header: "x",
      }),
    ).toEqual({
      authorization: "[REDACTED]",
      nested: { password: "[REDACTED]", apiKey: "[REDACTED]", safe: "ok" },
      list: [{ token: "[REDACTED]", name: "n" }],
      header: "x",
    });

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    createLogger("auth").error("Failure", { authorization: "Bearer secret", code: "E1" });
    const output = String(error.mock.calls[0][0]);
    expect(output).not.toContain("Bearer secret");
    expect(output).toContain("[REDACTED]");
  });

  it("filters messages below the configured level", () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    configureLogger("warn");
    const logger = createLogger("test");
    logger.debug("hidden");
    logger.info("hidden");
    logger.warn("visible");
    expect(debug).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);

    configureLogger("debug");
    logger.debug("now visible");
    expect(debug).toHaveBeenCalledTimes(1);
  });
});
