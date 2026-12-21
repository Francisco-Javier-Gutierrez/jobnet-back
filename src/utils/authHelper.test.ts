import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  extractAuthContext,
  getVerifier,
  isHeaderAuthAllowed,
  isLegacyHeaderlessTestEvent,
  normalizeRole,
} from "./authHelper";

describe("authHelper utility", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = {
      ...originalEnv,
      NODE_ENV: "test",
      IS_OFFLINE: "false",
      COGNITO_USER_POOL_ID: "us-east-1_testpool",
    };
  });

  it("should return empty unauthenticated context when event is null or empty", async () => {
    process.env.NODE_ENV = "production";
    const res = await extractAuthContext(null);
    expect(res.isAuthenticated).toBe(false);
    expect(res.userId).toBe("");
    expect(res.isModerator).toBe(false);
  });

  it("should extract auth from API Gateway JWT claims", async () => {
    process.env.NODE_ENV = "production";
    const event = {
      requestContext: {
        authorizer: {
          jwt: {
            claims: {
              sub: "user-jwt-123",
              email: "jwt@example.com",
              "custom:role": "MODERATOR",
            },
          },
        },
      },
    };

    const res = await extractAuthContext(event);
    expect(res.isAuthenticated).toBe(true);
    expect(res.userId).toBe("user-jwt-123");
    expect(res.email).toBe("jwt@example.com");
    expect(res.role).toBe("MODERATOR");
    expect(res.isModerator).toBe(true);
  });

  it("should extract candidate role correctly from claims", async () => {
    process.env.NODE_ENV = "production";
    const event = {
      requestContext: {
        authorizer: {
          claims: {
            sub: "cand-123",
            "custom:tipoUsuario": "CANDIDATO",
          },
        },
      },
    };

    const res = await extractAuthContext(event);
    expect(res.isAuthenticated).toBe(true);
    expect(res.userId).toBe("cand-123");
    expect(res.role).toBe("CANDIDATO");
    expect(res.isModerator).toBe(false);
  });

  it("should handle test mode fallback headers", async () => {
    process.env.NODE_ENV = "test";
    const event = {
      headers: {
        "x-user-id": "test-mod",
        "x-user-role": "ADMIN",
      },
    };

    const res = await extractAuthContext(event);
    expect(res.isAuthenticated).toBe(true);
    expect(res.userId).toBe("test-mod");
    expect(res.role).toBe("ADMIN");
    expect(res.isModerator).toBe(true);
  });

  it("should ignore x-user-* headers in production (no role spoofing)", async () => {
    process.env.NODE_ENV = "production";
    process.env.VITEST = "false";
    process.env.IS_OFFLINE = "false";
    const event = {
      headers: {
        "x-user-id": "attacker",
        "x-user-role": "ADMIN",
        "x-user-email": "attacker@evil.test",
      },
    };

    try {
      const res = await extractAuthContext(event);
      expect(res.isAuthenticated).toBe(false);
      expect(res.isAdmin).toBe(false);
      expect(res.isModerator).toBe(false);
      expect(res.userId).toBe("");
      expect(res.authSource).toBe("none");
      expect(isHeaderAuthAllowed()).toBe(false);
    } finally {
      process.env.VITEST = "true";
      process.env.NODE_ENV = "test";
    }
  });

  it("should ignore header auth and legacy bypasses when Vitest marker is absent", async () => {
    process.env.NODE_ENV = "test";
    process.env.VITEST = "false";
    process.env.IS_OFFLINE = "false";
    try {
      expect(isHeaderAuthAllowed()).toBe(false);
      expect(isLegacyHeaderlessTestEvent({})).toBe(false);
      const res = await extractAuthContext({
        headers: { "x-user-id": "attacker", "x-user-role": "ADMIN" },
      });
      expect(res.isAuthenticated).toBe(false);
      expect(res.isAdmin).toBe(false);
    } finally {
      process.env.VITEST = "true";
      process.env.NODE_ENV = "test";
    }
  });

  it("should block legacy headerless bypass in production even with IS_OFFLINE=true", async () => {
    process.env.NODE_ENV = "production";
    process.env.IS_OFFLINE = "true";
    process.env.VITEST = "true";
    try {
      expect(isHeaderAuthAllowed()).toBe(false);
      expect(isLegacyHeaderlessTestEvent({})).toBe(false);
      const res = await extractAuthContext({
        headers: { "x-user-id": "attacker", "x-user-role": "ADMIN" },
      });
      expect(res.isAuthenticated).toBe(false);
      expect(res.isAdmin).toBe(false);
    } finally {
      process.env.IS_OFFLINE = "false";
      process.env.NODE_ENV = "test";
    }
  });

  it("should only allow legacy headerless events under the Vitest test runtime", () => {
    process.env.NODE_ENV = "test";
    process.env.IS_OFFLINE = "false";
    process.env.VITEST = "true";
    expect(isLegacyHeaderlessTestEvent({})).toBe(true);
    expect(isLegacyHeaderlessTestEvent({ headers: {} })).toBe(false);
  });

  it("should grant admin only on exact ADMIN group (not substring matches)", async () => {
    process.env.NODE_ENV = "production";
    const event = {
      requestContext: {
        authorizer: {
          jwt: {
            claims: {
              sub: "user-1",
              "cognito:groups": ["MODEL_TEAM", "ADMINISTRATION", "MODERATION"],
            },
          },
        },
      },
    };

    const res = await extractAuthContext(event);
    expect(res.isAuthenticated).toBe(true);
    expect(res.isAdmin).toBe(false);
    expect(res.isModerator).toBe(false);
  });

  it("should grant moderator on exact MODERATOR group and reject substring scopes", async () => {
    process.env.NODE_ENV = "production";
    const modEvent = {
      requestContext: {
        authorizer: {
          jwt: {
            claims: { sub: "mod-1", "cognito:groups": ["MODERATOR"] },
          },
        },
      },
    };
    const modRes = await extractAuthContext(modEvent);
    expect(modRes.isModerator).toBe(true);
    expect(modRes.isAdmin).toBe(false);

    const scopeEvent = {
      requestContext: {
        authorizer: {
          claims: { sub: "user-2", scope: "jobnet/administration jobnet/model-preview" },
        },
      },
    };
    const scopeRes = await extractAuthContext(scopeEvent);
    expect(scopeRes.isAdmin).toBe(false);
    expect(scopeRes.isModerator).toBe(false);

    const adminScopeEvent = {
      requestContext: {
        authorizer: {
          claims: { sub: "admin-2", scope: "jobnet/admin jobnet/candidate" },
        },
      },
    };
    const adminScopeRes = await extractAuthContext(adminScopeEvent);
    expect(adminScopeRes.isAdmin).toBe(false);
    expect(adminScopeRes.isModerator).toBe(false);
  });

  it("should return null verifier when in local or test mode", () => {
    process.env.IS_OFFLINE = "true";
    const v = getVerifier();
    expect(v).toBeNull();
  });

  it("should normalize legacy, English, and placeholder roles correctly", () => {
    expect(normalizeRole("candidate")).toBe("CANDIDATO");
    expect(normalizeRole("CANDIDATO")).toBe("CANDIDATO");
    expect(normalizeRole("company")).toBe("ORGANIZACION");
    expect(normalizeRole("EMPRESA")).toBe("ORGANIZACION");
    expect(normalizeRole("moderador")).toBe("MODERATOR");
    expect(normalizeRole("admin")).toBe("ADMIN");
    expect(normalizeRole("blank")).toBe("");
    expect(normalizeRole("USER")).toBe("");
    expect(normalizeRole("")).toBe("");
  });
});
