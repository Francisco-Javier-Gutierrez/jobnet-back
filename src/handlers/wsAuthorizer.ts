import { isTestRuntime } from "../config/env";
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

const isProduction = (): boolean => process.env.NODE_ENV === "production";

const isExplicitLocalMode = (): boolean =>
  !isProduction() &&
  (process.env.IS_OFFLINE === "true" || process.env.COGNITO_USER_POOL_ID === "us-east-1_local");

export const getVerifier = (): TokenVerifier | null => {
  const userPoolId = process.env.COGNITO_USER_POOL_ID?.trim();
  const isLocalPool = userPoolId === "us-east-1_local";
  const isLocal = isExplicitLocalMode() || !userPoolId;

  if (isLocal || (isProduction() && isLocalPool)) {
    return null;
  }

  if (!cachedVerifier || cachedPoolId !== userPoolId) {
    const clientId = process.env.COGNITO_CLIENT_ID?.trim();
    if (!clientId) {
      if (isTestRuntime()) {
        cachedVerifier = createTokenVerifier({
          userPoolId,
          tokenUse: null,
          clientId: null,
        });
        cachedPoolId = userPoolId;
        return cachedVerifier;
      }
      console.error(
        "COGNITO_CLIENT_ID is not configured; WebSocket authorizer disabled (fail-closed).",
      );
      return null;
    }
    cachedVerifier = createTokenVerifier({
      userPoolId,
      tokenUse: null,
      clientId,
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
  let token = event.queryStringParameters?.token?.trim();
  if (!token) {
    const authEntry = Object.entries(event.headers ?? {}).find(
      ([key]) => key.toLowerCase() === "authorization",
    );
    const authHeader = authEntry?.[1];
    if (typeof authHeader === "string") {
      token = authHeader.replace(/^Bearer\s+/i, "").trim();
    }
  }

  const verifier = getVerifier();

  if (!verifier) {
    // Explicit local/offline mock authorization only (never in production).
    if (!isExplicitLocalMode() || !token) {
      return generatePolicy("user", "Deny", event.methodArn);
    }

    const customRole = normalizeRole(
      event.queryStringParameters?.role || event.headers?.["x-user-role"],
    );
    const isMod = customRole === Role.ADMIN || customRole === Role.MODERATOR;
    return generatePolicy("mock-user-id", "Allow", event.methodArn, {
      principalId: "mock-user-id",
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
    const customRole = normalizeRole(
      payload["custom:role"] || payload["custom:tipoUsuario"] || payload["custom:groups"],
    );
    const groups = Array.isArray(payload["cognito:groups"])
      ? payload["cognito:groups"].map(String)
      : typeof payload["cognito:groups"] === "string"
        ? [payload["cognito:groups"]]
        : [];

    const { isModerator } = resolveRoleFlags(customRole, groups, scopes);
    const principalId = typeof payload.sub === "string" && payload.sub ? payload.sub : "user";

    return generatePolicy(principalId, "Allow", event.methodArn, {
      principalId,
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
