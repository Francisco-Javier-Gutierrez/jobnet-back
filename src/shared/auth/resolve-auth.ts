import { normalizeRole, Role } from "./roles";
import { unauthenticatedContext } from "./auth-context";
import type { AuthContext } from "./auth-context";
import type { JwtPayload } from "./token-verifier";

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null;

const asRecord = (value: unknown): UnknownRecord => (isRecord(value) ? value : {});

const getString = (value: unknown): string => (typeof value === "string" ? value : "");

const getGroups = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? [raw] : [];

const getScopes = (raw: unknown): string[] => {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string") return raw.split(/\s+/).filter(Boolean);
  return [];
};

/**
 * Exact-match scope evaluation to avoid privilege escalation via substrings
 * (e.g. "jobnet/administration" must NOT grant ADMIN, "jobnet/modeling" must NOT grant MODERATOR).
 */
export function hasScopeForRole(scopes: string[], role: "ADMIN" | "MODERATOR"): boolean {
  const allowedSegments = role === "ADMIN" ? ["admin"] : ["moderator", "moderador", "admin"];
  return scopes.some((scope) => {
    const segments = String(scope)
      .toLowerCase()
      .split(/[/:.\s]+/)
      .filter(Boolean);
    const lastSegment = segments[segments.length - 1];
    return Boolean(lastSegment && allowedSegments.includes(lastSegment));
  });
}

export function resolveRoleFlags(
  rawRole: string,
  groups: string[],
  scopes: string[] = [],
): { isAdmin: boolean; isModerator: boolean } {
  const normalizedGroups = groups.map((group) => group.toUpperCase());
  const hasAdminGroup = normalizedGroups.includes("ADMIN");
  const hasModGroup =
    hasAdminGroup ||
    normalizedGroups.includes("MODERATOR") ||
    normalizedGroups.includes("MODERADOR");
  const hasAdminScope = hasScopeForRole(scopes, "ADMIN");
  const hasModScope = hasScopeForRole(scopes, "MODERATOR");

  const isAdmin = rawRole === Role.ADMIN || hasAdminGroup || hasAdminScope;
  const isModerator = isAdmin || rawRole === Role.MODERATOR || hasModGroup || hasModScope;
  return { isAdmin, isModerator };
}

export interface ResolveAuthOptions {
  /**
   * Whether to accept x-user-id / x-user-role / x-user-email headers.
   * MUST be false in production (only local offline development / tests).
   */
  allowHeaderAuth: boolean;
  /** Optional Cognito JWT verifier used for `Authorization: Bearer <token>` headers. */
  verifyToken?: (token: string) => Promise<JwtPayload | null>;
}

/**
 * Resolves AuthContext from (in priority order):
 * 1. API Gateway authorizer claims (HTTP API JWT authorizer or REST/Lambda authorizer)
 * 2. Bearer token verified through the injected Cognito verifier
 * 3. x-user-* headers, ONLY when allowHeaderAuth is explicitly true (offline/tests)
 * 4. Unauthenticated context
 */
export async function resolveAuthContext(
  event: unknown,
  options: ResolveAuthOptions,
): Promise<AuthContext> {
  if (!event || !isRecord(event)) {
    return unauthenticatedContext();
  }

  const requestContext = asRecord(event.requestContext);
  const authorizer = asRecord(requestContext.authorizer);
  const jwt = asRecord(authorizer.jwt);
  const jwtClaims = isRecord(jwt.claims)
    ? jwt.claims
    : isRecord(authorizer.claims)
      ? authorizer.claims
      : null;
  const lambdaAuthorizer = asRecord(authorizer.lambda);
  const principalId = getString(authorizer.principalId) || getString(lambdaAuthorizer.principalId);

  // 1. Authorizer claims (already verified by API Gateway)
  if (jwtClaims || principalId) {
    const sub = getString(jwtClaims?.sub) || principalId || "";
    const email = getString(jwtClaims?.email);
    const rawRole = normalizeRole(
      jwtClaims?.["custom:role"] || jwtClaims?.["custom:tipoUsuario"] || authorizer.role,
    );
    const groups = getGroups(jwtClaims?.["cognito:groups"] ?? authorizer.groups);
    const scopes = getScopes(authorizer.scopes ?? jwtClaims?.scope ?? jwtClaims?.scp);
    const { isAdmin, isModerator } = resolveRoleFlags(rawRole, groups, scopes);

    return {
      userId: sub,
      email,
      role: rawRole || (isAdmin ? Role.ADMIN : isModerator ? Role.MODERATOR : ""),
      isAdmin,
      isModerator,
      isAuthenticated: Boolean(sub),
      authSource: "authorizer",
    };
  }

  const headers = asRecord(event.headers);
  const authHeader = getString(headers.Authorization) || getString(headers.authorization);

  // 2. Bearer token verification
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ") && options.verifyToken) {
    const token = authHeader.replace(/^Bearer\s+/i, "");
    const payload = await options.verifyToken(token);
    if (payload) {
      const sub = getString(payload.sub);
      const email = getString(payload.email);
      const rawRole = normalizeRole(payload["custom:role"] || payload["custom:tipoUsuario"]);
      const groups = getGroups(payload["cognito:groups"]);
      const scopes = getScopes(payload.scope ?? payload.scp);
      const { isAdmin, isModerator } = resolveRoleFlags(rawRole, groups, scopes);

      return {
        userId: sub,
        email,
        role: rawRole || (isAdmin ? Role.ADMIN : isModerator ? Role.MODERATOR : ""),
        isAdmin,
        isModerator,
        isAuthenticated: true,
        authSource: "jwt",
      };
    }
  }

  // 3. Header-based identity fallback: ONLY for local offline development and tests.
  if (options.allowHeaderAuth) {
    const headerUserId =
      getString(headers["x-user-id"]) ||
      getString(headers["X-User-Id"]) ||
      getString(headers["x-userid"]) ||
      getString(headers["X-UserId"]);
    const headerUserRole = normalizeRole(
      headers["x-user-role"] ||
        headers["X-User-Role"] ||
        headers["x-user-type"] ||
        headers["X-User-Type"],
    );

    if (headerUserId || headerUserRole) {
      const { isAdmin, isModerator } = resolveRoleFlags(headerUserRole, []);
      return {
        userId: headerUserId || "authenticated-user",
        email:
          getString(headers["x-user-email"]) ||
          getString(headers["X-User-Email"]) ||
          "user@jobnet.com",
        role: headerUserRole || (isAdmin ? Role.ADMIN : isModerator ? Role.MODERATOR : ""),
        isAdmin,
        isModerator,
        isAuthenticated: true,
        authSource: "header",
      };
    }
  }

  // 4. No identity
  return unauthenticatedContext();
}
