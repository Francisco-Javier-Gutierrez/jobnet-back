/**
 * Typed API Gateway event builders for tests.
 * By default, identity is injected through the API Gateway JWT authorizer (production-like path),
 * so tests do not depend on x-user-* header fallbacks.
 */
export interface AuthClaims {
  sub: string;
  email?: string;
  role?: string;
  groups?: string[];
  scopes?: string[];
}

export interface ApiEventOptions {
  method?: string;
  path?: string;
  pathParameters?: Record<string, string> | null;
  query?: Record<string, string> | null;
  body?: unknown;
  headers?: Record<string, string>;
  auth?: AuthClaims | null;
}

export const authCandidate = (sub: string, email?: string): AuthClaims => ({
  sub,
  email: email ?? `${sub}@candidate.test`,
  role: "CANDIDATO",
});

export const authOrganization = (sub: string, email?: string): AuthClaims => ({
  sub,
  email: email ?? `${sub}@company.test`,
  role: "ORGANIZACION",
});

export const authModerator = (sub = "mod-1"): AuthClaims => ({
  sub,
  email: `${sub}@jobnet.test`,
  role: "MODERATOR",
});

export const authAdmin = (sub = "admin-1"): AuthClaims => ({
  sub,
  email: `${sub}@jobnet.test`,
  role: "ADMIN",
});

export function makeApiEvent(options: ApiEventOptions = {}): Record<string, unknown> {
  const { auth, body, query, pathParameters, headers } = options;
  const rawBody =
    body === undefined || body === null
      ? null
      : typeof body === "string"
        ? body
        : JSON.stringify(body);

  const requestContext: Record<string, unknown> = {
    httpMethod: options.method ?? "GET",
    path: options.path ?? "/",
    stage: "test",
    requestId: "test-request-id",
  };

  if (auth) {
    const claims: Record<string, unknown> = {
      sub: auth.sub,
      email: auth.email ?? `${auth.sub}@jobnet.test`,
    };
    if (auth.role) claims["custom:role"] = auth.role;
    if (auth.groups?.length) claims["cognito:groups"] = auth.groups;
    if (auth.scopes?.length) claims.scope = auth.scopes.join(" ");
    requestContext.authorizer = { jwt: { claims } };
  }

  return {
    body: rawBody,
    headers: headers ?? {},
    multiValueHeaders: {},
    httpMethod: requestContext.httpMethod,
    isBase64Encoded: false,
    path: requestContext.path,
    pathParameters: pathParameters ?? null,
    queryStringParameters: query ?? null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext,
    resource: requestContext.path,
  };
}
