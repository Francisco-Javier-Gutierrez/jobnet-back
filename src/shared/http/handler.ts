import { createLogger } from "../logger";
import type { Logger } from "../logger";
import { describeErrorForLog, mapErrorToHttp } from "../errors";
import { BASE_JSON_HEADERS, jsonResponse } from "./response";
import type { LambdaHttpResponse } from "./response";

const internalErrorLogger = createLogger("http.internal-error");

/**
 * Safe 500 response for controller catch blocks: logs the real error
 * server-side and never leaks AWS/DynamoDB/internal messages to the client.
 */
export function serverErrorResponse(error: unknown): LambdaHttpResponse {
  const info = describeErrorForLog(error);
  internalErrorLogger.error("Unhandled handler error", {
    errorName: info.name,
    errorMessage: info.message,
    statusCode: 500,
  });
  return jsonResponse(500, { error: "Error interno del servidor" });
}

export interface HttpEventLike {
  headers?: Record<string, string | undefined> | null;
  pathParameters?: Record<string, string> | null;
  queryStringParameters?: Record<string, string> | null;
  requestContext?: {
    requestId?: string;
    authorizer?: unknown;
  } | null;
}

export interface RequestMeta {
  requestId: string;
}

export function getRequestId(event: HttpEventLike, fallback: string = "unknown"): string {
  const headerId = event.headers?.["x-request-id"] ?? event.headers?.["X-Request-Id"];
  if (headerId) return headerId;
  if (event.requestContext?.requestId) return event.requestContext.requestId;
  return fallback;
}

export interface RunHttpOptions<TEvent extends HttpEventLike> {
  module?: string;
  logger?: Logger;
  /** Optional hook to resolve the requestId (defaults to header/requestContext). */
  requestId?: (event: TEvent) => string;
}

/**
 * Minimal execution wrapper for Lambda proxy handlers:
 * - catches thrown errors and converts them with mapErrorToHttp (no internal leakage)
 * - logs one structured line per failure with requestId
 * - preserves successful responses untouched
 */
export async function runHttpHandler<TEvent extends HttpEventLike>(
  event: TEvent,
  handler: (event: TEvent, meta: RequestMeta) => Promise<LambdaHttpResponse>,
  options: RunHttpOptions<TEvent> = {},
): Promise<LambdaHttpResponse> {
  const requestId = options.requestId ? options.requestId(event) : getRequestId(event);
  const logger = (options.logger ?? createLogger(options.module ?? "http")).child({ requestId });

  try {
    return await handler(event, { requestId });
  } catch (error) {
    const mapped = mapErrorToHttp(error, requestId);
    const errorInfo = describeErrorForLog(error);
    const logMeta = {
      errorName: errorInfo.name,
      errorMessage: errorInfo.message,
      statusCode: mapped.statusCode,
    };
    if (mapped.statusCode >= 500) {
      logger.error("Unhandled request error", logMeta);
    } else {
      logger.warn("Request rejected", logMeta);
    }
    return {
      statusCode: mapped.statusCode,
      headers: { ...BASE_JSON_HEADERS },
      body: JSON.stringify(mapped.body),
    };
  }
}
