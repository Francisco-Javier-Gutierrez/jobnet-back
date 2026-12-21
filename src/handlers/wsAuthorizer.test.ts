import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockVerify } = vi.hoisted(() => ({
  mockVerify: vi.fn(),
}));

vi.mock("aws-jwt-verify", () => ({
  CognitoJwtVerifier: {
    create: () => ({
      verify: mockVerify,
    }),
  },
}));

import { handler } from "./wsAuthorizer";

describe("wsAuthorizer handler", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = {
      ...originalEnv,
      COGNITO_USER_POOL_ID: "us-east-1_testpool",
      IS_OFFLINE: "false",
    };
  });

  it("should deny access if no token is provided in query or header", async () => {
    const event = {
      queryStringParameters: null,
      headers: {},
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    };

    const res = await handler(event);
    expect(res.policyDocument.Statement[0].Effect).toBe("Deny");
    expect(res.principalId).toBe("user");
  });

  it("should allow mock user when running in offline or local mode", async () => {
    process.env.COGNITO_USER_POOL_ID = "us-east-1_local";
    const event = {
      queryStringParameters: { token: "dummy-local-token", role: "admin" },
      headers: {},
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    };

    const res = await handler(event);
    expect(res.policyDocument.Statement[0].Effect).toBe("Allow");
    expect(res.principalId).toBe("mock-user-id");
    expect(res.context.role).toBe("MODERATOR");
  });

  it("should allow mock user with USER role when not admin in local mode", async () => {
    process.env.COGNITO_USER_POOL_ID = "us-east-1_local";
    const event = {
      queryStringParameters: { token: "dummy-local-token" },
      headers: { "x-user-role": "candidate" },
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    };

    const res = await handler(event);
    expect(res.policyDocument.Statement[0].Effect).toBe("Allow");
    expect(res.principalId).toBe("mock-user-id");
    expect(res.context.role).toBe("USER");
  });

  it("should extract token from Bearer Authorization header", async () => {
    mockVerify.mockResolvedValueOnce({
      sub: "user-123",
      email: "user@example.com",
      scope: "openid profile jobnet/candidate",
    });

    const event = {
      queryStringParameters: null,
      headers: { Authorization: "Bearer my-valid-access-token" },
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    };

    const res = await handler(event);
    expect(res.policyDocument.Statement[0].Effect).toBe("Allow");
    expect(res.principalId).toBe("user-123");
    expect(res.context.role).toBe("USER");
    expect(res.context.scopes).toBe("openid profile jobnet/candidate");
  });

  it("should NOT grant MODERATOR role from jobnet/admin scope", async () => {
    mockVerify.mockResolvedValueOnce({
      sub: "admin-123",
      email: "admin@example.com",
      scope: "openid jobnet/admin",
    });

    const event = {
      queryStringParameters: { token: "admin-access-token" },
      headers: {},
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    };

    const res = await handler(event);
    expect(res.policyDocument.Statement[0].Effect).toBe("Allow");
    expect(res.principalId).toBe("admin-123");
    expect(res.context.role).toBe("USER");
  });

  it("should NOT grant MODERATOR role from jobnet/moderator scope", async () => {
    mockVerify.mockResolvedValueOnce({
      sub: "mod-123",
      email: "mod@example.com",
      scp: ["openid", "jobnet/moderator"],
    });

    const event = {
      queryStringParameters: { token: "mod-access-token" },
      headers: {},
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    };

    const res = await handler(event);
    expect(res.policyDocument.Statement[0].Effect).toBe("Allow");
    expect(res.principalId).toBe("mod-123");
    expect(res.context.role).toBe("USER");
  });

  it("should grant MODERATOR role when cognito:groups contains MODERATOR or ADMIN", async () => {
    mockVerify.mockResolvedValueOnce({
      sub: "group-mod-123",
      email: "mod@jobnet.com",
      "cognito:groups": ["MODERATOR"],
    });

    const event = {
      queryStringParameters: { token: "group-mod-token" },
      headers: {},
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    };

    const res = await handler(event);
    expect(res.policyDocument.Statement[0].Effect).toBe("Allow");
    expect(res.principalId).toBe("group-mod-123");
    expect(res.context.role).toBe("MODERATOR");
  });

  it("should recognize custom:role or query role fallback", async () => {
    mockVerify.mockResolvedValueOnce({
      sub: "custom-mod-123",
      "custom:role": "MODERATOR",
    });

    const event = {
      queryStringParameters: { token: "custom-token" },
      headers: {},
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    };

    const res = await handler(event);
    expect(res.policyDocument.Statement[0].Effect).toBe("Allow");
    expect(res.principalId).toBe("custom-mod-123");
    expect(res.context.role).toBe("MODERATOR");
  });

  it("should recognize custom:tipoUsuario and handle missing scope/email", async () => {
    mockVerify.mockResolvedValueOnce({
      sub: "org-123",
      "custom:tipoUsuario": "ORGANIZACION",
    });

    const event = {
      queryStringParameters: { token: "org-token" },
      headers: {},
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    };

    const res = await handler(event);
    expect(res.policyDocument.Statement[0].Effect).toBe("Allow");
    expect(res.principalId).toBe("org-123");
    expect(res.context.email).toBe("");
    expect(res.context.scopes).toBe("");
  });

  it("should handle unexpected scope types gracefully", async () => {
    mockVerify.mockResolvedValueOnce({
      sub: "weird-scope-user",
      scope: 12345,
    });

    const event = {
      queryStringParameters: { token: "weird-token" },
      headers: {},
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    };

    const res = await handler(event);
    expect(res.policyDocument.Statement[0].Effect).toBe("Allow");
    expect(res.context.scopes).toBe("");
  });

  it("should handle IS_OFFLINE=true and missing COGNITO_USER_POOL_ID in local mode", async () => {
    delete process.env.COGNITO_USER_POOL_ID;
    process.env.IS_OFFLINE = "true";

    const event = {
      queryStringParameters: { token: "local-token" },
      headers: undefined,
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    };

    const res = await handler(event);
    expect(res.policyDocument.Statement[0].Effect).toBe("Allow");
    expect(res.principalId).toBe("mock-user-id");
  });

  it("should not grant moderator for substring scopes or groups and must deny when pool is missing in prod", async () => {
    mockVerify.mockResolvedValueOnce({
      sub: "substring-user",
      scope: "openid jobnet/administration jobnet/modeling",
      "cognito:groups": ["MODEL_TEAM"],
    });
    const substringRes = await handler({
      queryStringParameters: { token: "token" },
      headers: {},
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    });
    expect(substringRes.policyDocument.Statement[0].Effect).toBe("Allow");
    expect(substringRes.context.role).toBe("USER");

    delete process.env.COGNITO_USER_POOL_ID;
    process.env.IS_OFFLINE = "false";
    const missingPoolRes = await handler({
      queryStringParameters: { token: "local-token" },
      headers: { "x-user-role": "ADMIN" },
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    });
    expect(missingPoolRes.policyDocument.Statement[0].Effect).toBe("Deny");
  });

  it("should fail closed when COGNITO_CLIENT_ID is missing in production", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    delete process.env.COGNITO_CLIENT_ID;
    process.env.COGNITO_USER_POOL_ID = "us-east-1_prodpool_missing_client";
    process.env.IS_OFFLINE = "false";
    try {
      const res = await handler({
        queryStringParameters: { token: "some-token" },
        headers: {},
        methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
      });
      expect(res.policyDocument.Statement[0].Effect).toBe("Deny");
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it("should deny mock authorization in production even when IS_OFFLINE=true or local pool is configured", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevPool = process.env.COGNITO_USER_POOL_ID;
    const prevOffline = process.env.IS_OFFLINE;
    try {
      process.env.NODE_ENV = "production";
      process.env.IS_OFFLINE = "true";
      delete process.env.COGNITO_USER_POOL_ID;
      const offlineRes = await handler({
        queryStringParameters: { token: "local-token", role: "admin" },
        headers: { "x-user-role": "ADMIN" },
        methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
      });
      expect(offlineRes.policyDocument.Statement[0].Effect).toBe("Deny");

      process.env.COGNITO_USER_POOL_ID = "us-east-1_local";
      process.env.IS_OFFLINE = "false";
      const localPoolRes = await handler({
        queryStringParameters: { token: "local-token", role: "admin" },
        headers: {},
        methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
      });
      expect(localPoolRes.policyDocument.Statement[0].Effect).toBe("Deny");
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.COGNITO_USER_POOL_ID = prevPool;
      process.env.IS_OFFLINE = prevOffline;
    }
  });

  it("should deny policy on verification failure", async () => {
    mockVerify.mockRejectedValueOnce(new Error("Invalid token signature"));

    const event = {
      queryStringParameters: { token: "invalid-token" },
      headers: {},
      methodArn: "arn:aws:execute-api:us-east-1:123456789012:api/stage/$connect",
    };

    const res = await handler(event);
    expect(res.policyDocument.Statement[0].Effect).toBe("Deny");
    expect(res.principalId).toBe("user");
  });
});
