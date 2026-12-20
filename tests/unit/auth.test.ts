import { describe, it, expect, vi } from "vitest";
import {
  ForbiddenError,
  UnauthorizedError,
  hasAnyRole,
  hasScopeForRole,
  isAdminRole,
  isModeratorRole,
  isOwnerOrPrivileged,
  normalizeRole,
  requireAdmin,
  requireAuth,
  requireModerator,
  requireOwnerOrPrivileged,
  requireRole,
  resolveAuthContext,
  resolveRoleFlags,
  Role,
  unauthenticatedContext,
} from "../../src/shared/auth";
import type { AuthContext } from "../../src/shared/auth";

const makeAuth = (overrides: Partial<AuthContext> = {}): AuthContext => ({
  userId: "user-1",
  email: "user@example.test",
  role: Role.CANDIDATE,
  isAdmin: false,
  isModerator: false,
  isAuthenticated: true,
  authSource: "authorizer",
  ...overrides,
});

describe("shared/auth roles & flags", () => {
  it("normalizes legacy role aliases", () => {
    expect(normalizeRole("candidate")).toBe("CANDIDATO");
    expect(normalizeRole("company")).toBe("ORGANIZACION");
    expect(normalizeRole("EMPRESA")).toBe("ORGANIZACION");
    expect(normalizeRole("moderador")).toBe("MODERATOR");
    expect(normalizeRole("admin")).toBe("ADMIN");
    expect(normalizeRole("USER")).toBe("");
    expect(normalizeRole("blank")).toBe("");
    expect(normalizeRole(undefined)).toBe("");
    expect(isAdminRole("admin")).toBe(true);
    expect(isModeratorRole("MODERADOR")).toBe(true);
    expect(isModeratorRole("CANDIDATO")).toBe(false);
  });

  it("matches scopes by exact segment, never by substring", () => {
    expect(hasScopeForRole(["jobnet/admin"], "ADMIN")).toBe(true);
    expect(hasScopeForRole(["jobnet/administration"], "ADMIN")).toBe(false);
    expect(hasScopeForRole(["jobnet/modeling"], "MODERATOR")).toBe(false);
    expect(hasScopeForRole(["jobnet/moderator"], "MODERATOR")).toBe(true);
    expect(hasScopeForRole(["jobnet:moderador"], "MODERATOR")).toBe(true);
    expect(hasScopeForRole(["jobnet/admin"], "MODERATOR")).toBe(true);

    expect(resolveRoleFlags("ADMIN", [])).toEqual({ isAdmin: true, isModerator: true });
    expect(resolveRoleFlags("", ["MODERATOR"])).toEqual({ isAdmin: false, isModerator: true });
    expect(resolveRoleFlags("", ["MODEL_TEAM", "ADMINISTRATION"])).toEqual({
      isAdmin: false,
      isModerator: false,
    });
  });
});

describe("shared/auth resolveAuthContext", () => {
  it("returns unauthenticated context for null/invalid events", async () => {
    expect(await resolveAuthContext(null, { allowHeaderAuth: false })).toEqual(
      unauthenticatedContext(),
    );
    expect(await resolveAuthContext("x", { allowHeaderAuth: false })).toEqual(
      unauthenticatedContext(),
    );
  });

  it("resolves identity from API Gateway authorizer JWT claims", async () => {
    const event = {
      requestContext: {
        authorizer: {
          jwt: {
            claims: {
              sub: "user-jwt-1",
              email: "jwt@example.test",
              "custom:role": "MODERATOR",
              "cognito:groups": ["OPS"],
            },
          },
        },
      },
    };
    const auth = await resolveAuthContext(event, { allowHeaderAuth: false });
    expect(auth).toMatchObject({
      userId: "user-jwt-1",
      email: "jwt@example.test",
      role: "MODERATOR",
      isAdmin: false,
      isModerator: true,
      isAuthenticated: true,
      authSource: "authorizer",
    });
  });

  it("resolves identity from REST authorizer claims and principalId", async () => {
    const event = {
      requestContext: {
        authorizer: {
          principalId: "principal-1",
          claims: { "custom:tipoUsuario": "CANDIDATO" },
        },
      },
    };
    const auth = await resolveAuthContext(event, { allowHeaderAuth: false });
    expect(auth).toMatchObject({
      userId: "principal-1",
      role: "CANDIDATO",
      authSource: "authorizer",
      isAuthenticated: true,
    });

    const lambdaAuth = {
      requestContext: { authorizer: { lambda: { principalId: "lambda-user" } } },
    };
    const auth2 = await resolveAuthContext(lambdaAuth, { allowHeaderAuth: false });
    expect(auth2.userId).toBe("lambda-user");
    expect(auth2.isAuthenticated).toBe(true);
  });

  it("resolves identity from a verified Bearer token", async () => {
    const verifyToken = vi.fn().mockResolvedValue({
      sub: "jwt-user",
      email: "jwt@example.test",
      "custom:role": "ADMIN",
      scope: "jobnet/candidate jobnet/admin",
    });
    const event = { headers: { Authorization: "Bearer token-123" } };
    const auth = await resolveAuthContext(event, { allowHeaderAuth: false, verifyToken });
    expect(verifyToken).toHaveBeenCalledWith("token-123");
    expect(auth).toMatchObject({
      userId: "jwt-user",
      role: "ADMIN",
      isAdmin: true,
      isModerator: true,
      isAuthenticated: true,
      authSource: "jwt",
    });
  });

  it("falls through when token verification returns null and headers are disallowed", async () => {
    const verifyToken = vi.fn().mockResolvedValue(null);
    const event = {
      headers: {
        authorization: "bearer bad-token",
        "x-user-id": "attacker",
        "x-user-role": "ADMIN",
      },
    };
    const auth = await resolveAuthContext(event, { allowHeaderAuth: false, verifyToken });
    expect(auth.isAuthenticated).toBe(false);
    expect(auth.isAdmin).toBe(false);
    expect(auth.authSource).toBe("none");
  });

  it("accepts x-user-* headers only when allowHeaderAuth is true", async () => {
    const event = {
      headers: {
        "x-user-id": "offline-user",
        "x-user-role": "ADMIN",
        "x-user-email": "offline@example.test",
      },
    };
    const auth = await resolveAuthContext(event, { allowHeaderAuth: true });
    expect(auth).toMatchObject({
      userId: "offline-user",
      email: "offline@example.test",
      role: "ADMIN",
      isAdmin: true,
      isModerator: true,
      isAuthenticated: true,
      authSource: "header",
    });

    const headerOnlyRole = await resolveAuthContext(
      { headers: { "X-User-Type": "MODERADOR" } },
      { allowHeaderAuth: true },
    );
    expect(headerOnlyRole).toMatchObject({
      userId: "authenticated-user",
      role: "MODERATOR",
      isModerator: true,
    });
  });
});

describe("shared/auth guards", () => {
  it("requireAuth throws UnauthorizedError when unauthenticated", () => {
    expect(() => requireAuth(unauthenticatedContext())).toThrow(UnauthorizedError);
    expect(() => requireAuth(makeAuth())).not.toThrow();
  });

  it("requireRole / requireAdmin / requireModerator enforce canonical roles", () => {
    expect(() => requireRole(makeAuth({ role: Role.CANDIDATE }), [Role.ORGANIZATION])).toThrow(
      ForbiddenError,
    );
    expect(() =>
      requireRole(makeAuth({ role: Role.ORGANIZATION }), [Role.ORGANIZATION]),
    ).not.toThrow();
    expect(() => requireAdmin(makeAuth({ role: Role.ADMIN, isAdmin: true }))).not.toThrow();
    expect(() => requireAdmin(makeAuth({ role: Role.MODERATOR, isModerator: true }))).toThrow(
      ForbiddenError,
    );
    expect(() =>
      requireModerator(makeAuth({ role: Role.MODERATOR, isModerator: true })),
    ).not.toThrow();
    expect(() => requireModerator(makeAuth({ role: Role.CANDIDATE }))).toThrow(ForbiddenError);
    expect(hasAnyRole(makeAuth({ role: Role.ORGANIZATION }), [Role.ORGANIZATION])).toBe(true);
    expect(hasAnyRole(makeAuth({ role: Role.CANDIDATE }), [Role.ORGANIZATION])).toBe(false);
  });

  it("owner/privileged checks", () => {
    const owner = makeAuth({ userId: "u-1" });
    const other = makeAuth({ userId: "u-2" });
    const mod = makeAuth({ userId: "mod-1", role: Role.MODERATOR, isModerator: true });
    expect(isOwnerOrPrivileged(owner, "u-1")).toBe(true);
    expect(isOwnerOrPrivileged(other, "u-1")).toBe(false);
    expect(isOwnerOrPrivileged(mod, "u-1")).toBe(true);
    expect(isOwnerOrPrivileged(unauthenticatedContext(), "u-1")).toBe(false);
    expect(() => requireOwnerOrPrivileged(owner, "u-1")).not.toThrow();
    expect(() => requireOwnerOrPrivileged(other, "u-1")).toThrow(ForbiddenError);
    expect(() => requireOwnerOrPrivileged(unauthenticatedContext(), "u-1")).toThrow(
      UnauthorizedError,
    );
  });
});
