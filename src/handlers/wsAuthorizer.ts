import { createTokenVerifier, normalizeRole, resolveRoleFlags, Role } from "../shared/auth";
import type { JwtPayload, TokenVerifier } from "../shared/auth";

/**
 * LEGACY ENTRYPOINT: WebSocket Lambda authorizer.
 * Uses the shared Cognito verifier + exact role/scope matching.
 * Local mock authorization is ONLY allowed in explicit offline/local mode
 * (IS_OFFLINE=true or local Cognito pool id), never in production.
 */

let cachedVerifier: TokenVerifier | null = null;
let cachedPoolId: string | null = null;

export const getVerifier = (): TokenVerifier | null => {
  const userPoolId = process.env.COGNITO_USER_POOL_ID?.trim();
  const isLocal = process.env.IS_OFFLINE === "true" || userPoolId === "us-east-1_local";

  if (isLocal || !userPoolId) {
    return null;
  }

  if (!cachedVerifier || cachedPoolId !== userPoolId) {
    cachedVerifier = createTokenVerifier({
      userPoolId,
      tokenUse: null,
      clientId: null,
    });
    cachedPoolId = userPoolId;
  }
  return cachedVerifier;
};

type AuthorizerEvent = {
  queryStringParameters?: { token?: string; role?: string } | null;
  headers?: Record<string, string | undefined> | null;
  methodArn?: string;
};

const generatePolicy = (
  principalId: string,
  effect: "Allow" | "Deny",
  resource: string | undefined,
  context: Record<string, string> = {},
) => ({
  principalId,
  policyDocument: {
    Version: "2012-10-17",
    Statement: [
      {
        Action: "execute-api:Invoke",
        Effect: effect,
        Resource: resource,
      },
    ],
  },
  context,
});

const extractScopes = (raw: unknown): string[] => {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw === "string") return raw.split(" ").filter(Boolean);
  return [];
};

export const handler = async (event: AuthorizerEvent) => {
  let token = event.queryStringParameters?.token;
  if (!token && event.headers?.Authorization) {
    token = event.headers.Authorization.replace(/^Bearer\s+/i, "");
  }

  const verifier = getVerifier();

  if (!verifier) {
    // Explicit local/offline mock authorization only.
    const isExplicitLocal =
      process.env.IS_OFFLINE === "true" || process.env.COGNITO_USER_POOL_ID === "us-east-1_local";
    if (!isExplicitLocal || !token) {
      return generatePolicy("user", "Deny", event.methodArn);
    }

    const customRole = normalizeRole(
      event.queryStringParameters?.role || event.headers?.["x-user-role"],
    );
    const isMod = customRole === Role.ADMIN || customRole === Role.MODERATOR;
    return generatePolicy("mock-user-id", "Allow", event.methodArn, {
      role: isMod ? "MODERATOR" : "USER",
      sub: "mock-user-id",
      email: "mock@example.com",
      scopes: "jobnet/candidate jobnet/organization",
    });
  }

  if (!token) {
    return generatePolicy("user", "Deny", event.methodArn);
  }

  try {
    const payload: JwtPayload = await verifier.verify(token);
    const scopes = extractScopes(payload.scope ?? payload.scp);
    const customRole = normalizeRole(payload["custom:role"] || payload["custom:tipoUsuario"]);
    const groups = Array.isArray(payload["cognito:groups"])
      ? payload["cognito:groups"].map(String)
      : typeof payload["cognito:groups"] === "string"
        ? [payload["cognito:groups"]]
        : [];

    const { isModerator } = resolveRoleFlags(customRole, groups, scopes);
    const principalId = typeof payload.sub === "string" && payload.sub ? payload.sub : "user";

    return generatePolicy(principalId, "Allow", event.methodArn, {
      role: isModerator ? "MODERATOR" : "USER",
      sub: principalId,
      email: typeof payload.email === "string" ? payload.email : "",
      scopes: scopes.join(" "),
    });
  } catch (err) {
    console.error(
      "Token verification failed in wsAuthorizer:",
      err instanceof Error ? err.name : "UnknownError",
    );
    return generatePolicy("user", "Deny", event.methodArn);
  }
};
