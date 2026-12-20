export type HttpHeaders = Record<string, string | boolean | number>;

export interface LambdaHttpResponse {
  statusCode: number;
  headers: HttpHeaders;
  body: string;
}

export const BASE_JSON_HEADERS: HttpHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Credentials": true,
  "Content-Type": "application/json",
};

/**
 * Builds a Lambda proxy JSON response with consistent base headers.
 * `headers` overrides base headers (e.g. an explicit CORS origin).
 */
export function jsonResponse<T>(
  statusCode: number,
  payload: T,
  headers: HttpHeaders = {},
): LambdaHttpResponse {
  return {
    statusCode,
    headers: { ...BASE_JSON_HEADERS, ...headers },
    body: JSON.stringify(payload),
  };
}

export function ok<T>(payload: T, headers?: HttpHeaders): LambdaHttpResponse {
  return jsonResponse(200, payload, headers);
}

export function created<T>(payload: T, headers?: HttpHeaders): LambdaHttpResponse {
  return jsonResponse(201, payload, headers);
}

export function noContent(headers?: HttpHeaders): LambdaHttpResponse {
  return {
    statusCode: 204,
    headers: { ...BASE_JSON_HEADERS, ...headers },
    body: "",
  };
}

export function fail(
  statusCode: number,
  code: string,
  message: string,
  details?: unknown,
  headers?: HttpHeaders,
): LambdaHttpResponse {
  return jsonResponse(
    statusCode,
    {
      error: message,
      code,
      ...(details !== undefined ? { details } : {}),
    },
    headers,
  );
}
