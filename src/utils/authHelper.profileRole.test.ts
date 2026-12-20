import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockVerify, mockDynamoSend } = vi.hoisted(() => ({
  mockVerify: vi.fn(),
  mockDynamoSend: vi.fn(),
}));

vi.mock("aws-jwt-verify", () => ({
  CognitoJwtVerifier: {
    create: () => ({
      verify: mockVerify,
    }),
  },
}));

vi.mock("../infrastructure/aws/dynamo.client", () => ({
  getDocumentClient: () => ({
    send: mockDynamoSend,
  }),
}));

import { extractAuthContext } from "./authHelper";

describe("authHelper profile role resolution", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = {
      ...originalEnv,
      NODE_ENV: "production",
      IS_OFFLINE: "false",
      VITEST: "false",
      COGNITO_USER_POOL_ID: "us-east-1_testpool",
      COGNITO_CLIENT_ID: "test-client-id",
      DYNAMODB_TABLE: "jobnet-test-table",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("resolves the canonical role from DynamoDB when the Bearer token has no role claim", async () => {
    mockVerify.mockResolvedValueOnce({
      sub: "org-user-1",
      email: "org@example.com",
    });
    mockDynamoSend.mockResolvedValueOnce({
      Item: { tipoUsuario: "ORGANIZACION", estadoCuenta: "ACTIVO" },
    });

    const auth = await extractAuthContext({
      headers: { authorization: "Bearer valid-token" },
    });

    expect(auth.isAuthenticated).toBe(true);
    expect(auth.authSource).toBe("jwt");
    expect(auth.userId).toBe("org-user-1");
    expect(auth.role).toBe("ORGANIZACION");
    expect(auth.isAdmin).toBe(false);
    expect(mockDynamoSend).toHaveBeenCalledTimes(1);
  });

  it("does not query DynamoDB when the token already includes a canonical role", async () => {
    mockVerify.mockResolvedValueOnce({
      sub: "admin-user-1",
      "custom:role": "ADMIN",
    });

    const auth = await extractAuthContext({
      headers: { Authorization: "Bearer valid-token" },
    });

    expect(auth.role).toBe("ADMIN");
    expect(auth.isAdmin).toBe(true);
    expect(mockDynamoSend).not.toHaveBeenCalled();
  });
});
