import { normalizeRole, Role } from "./roles";
import { unauthenticatedContext } from "./auth-context";
import type { AuthContext } from "./auth-context";
import type { JwtPayload } from "./token-verifier";

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null;

const asRecord = (value: unknown): UnknownRecord => (isRecord(value) ? value : {});

const getString = (value: unknown): string => (typeof value === "string" ? value : "");

const getHeaderValue = (headers: UnknownRecord, ...names: string[]): string => {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  for (const [key, value] of Object.entries(headers)) {
    if (wanted.has(key.toLowerCase())) {
      const normalized = Array.isArray(value) ? value[0] : value;
      const text = getString(normalized);
      if (text.trim()) return text.trim();
    }
  }
  return "";
};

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
  _scopes: string[] = [],
): { isAdmin: boolean; isModerator: boolean } {
  const normalizedGroups = groups.map((group) => group.toUpperCase());
  const hasAdminGroup = normalizedGroups.includes("ADMIN");
  const hasModGroup =
    hasAdminGroup ||
    normalizedGroups.includes("MODERATOR") ||
    normalizedGroups.includes("MODERADOR");

  // OAuth scopes from the public app client can be requested by the caller and
  // must never elevate privileges. Only admin-managed Cognito groups and the
  // server-assigned role claim are trusted here.
  const isAdmin = rawRole === Role.ADMIN || hasAdminGroup;
  const isModerator = isAdmin || rawRole === Role.MODERATOR || hasModGroup;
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
      jwtClaims?.["custom:role"] ||
        jwtClaims?.["custom:tipoUsuario"] ||
        jwtClaims?.["custom:groups"] ||
        authorizer.role,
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
  const authHeader = getHeaderValue(headers, "authorization");

  // 2. Bearer token verification
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ") && options.verifyToken) {
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    const payload = await options.verifyToken(token);
    if (payload) {
      const sub = getString(payload.sub);
      const email = getString(payload.email);
      const rawRole = normalizeRole(
        payload["custom:role"] || payload["custom:tipoUsuario"] || payload["custom:groups"],
      );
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
    const headerUserId = getHeaderValue(headers, "x-user-id", "x-userid");
    const headerUserRole = normalizeRole(getHeaderValue(headers, "x-user-role", "x-user-type"));

    if (headerUserId || headerUserRole) {
      const { isAdmin, isModerator } = resolveRoleFlags(headerUserRole, []);
      return {
        userId: headerUserId || "authenticated-user",
        email: getHeaderValue(headers, "x-user-email") || "user@jobnet.com",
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
