import { nowIso } from "./time";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

let minimumLevel: LogLevel = "info";

export function configureLogger(level: LogLevel): void {
  minimumLevel = level;
}

const SENSITIVE_KEY_PATTERN =
  /authorization|password|passwd|secret|token|cookie|api[_-]?key|credential|email|correo|telefono|phone|cvUrl|curriculum/i;

/**
 * Deeply redacts sensitive values (tokens, passwords, authorization headers, cookies, API keys).
 * Keeps logs safe for CloudWatch (no PII/secret leakage).
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[TRUNCATED]";
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redact(entry, depth + 1));
  }
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      result[key] = SENSITIVE_KEY_PATTERN.test(key) ? "[REDACTED]" : redact(entry, depth + 1);
    }
    return result;
  }
  return value;
}

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  child(context: Record<string, unknown>): Logger;
}

function write(
  level: LogLevel,
  module: string,
  context: Record<string, unknown>,
  message: string,
  meta?: Record<string, unknown>,
): void {
  if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[minimumLevel]) return;
  const payload = {
    ...(redact({ ...context, ...meta }) as Record<string, unknown>),
    level,
    time: nowIso(),
    module,
    message,
  };
  const line = JSON.stringify(payload);
  switch (level) {
    case "debug":
      console.debug(line);
      break;
    case "info":
      console.info(line);
      break;
    case "warn":
      console.warn(line);
      break;
    case "error":
      console.error(line);
      break;
  }
}

export function createLogger(module: string, context: Record<string, unknown> = {}): Logger {
  return {
    debug: (message, meta) => write("debug", module, context, message, meta),
    info: (message, meta) => write("info", module, context, message, meta),
    warn: (message, meta) => write("warn", module, context, message, meta),
    error: (message, meta) => write("error", module, context, message, meta),
    child: (extraContext) => createLogger(module, { ...context, ...extraContext }),
  };
}
