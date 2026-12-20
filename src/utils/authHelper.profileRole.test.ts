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

  it("resolves the linked canonical profile role for Google federated tokens", async () => {
    mockVerify.mockResolvedValueOnce({
      sub: "google-user-1",
      "cognito:username": "google_user_1",
      "custom:role": "CANDIDATO",
    });
    mockDynamoSend.mockResolvedValueOnce({
      Items: [{ PK: "USER#native-admin-1", tipoUsuario: "ADMIN" }],
    });

    const auth = await extractAuthContext({
      headers: { Authorization: "Bearer valid-google-token" },
    });

    expect(auth.isAuthenticated).toBe(true);
    expect(auth.userId).toBe("native-admin-1");
    expect(auth.role).toBe("ADMIN");
    expect(auth.isAdmin).toBe(true);
    expect(auth.isModerator).toBe(true);
    expect(mockDynamoSend).toHaveBeenCalledTimes(1);
  });

  it("falls back to the token role when no linked profile is found for a federated user", async () => {
    mockVerify.mockResolvedValueOnce({
      sub: "google-candidate-1",
      identities: JSON.stringify([{ providerName: "Google" }]),
      "custom:role": "CANDIDATO",
    });
    mockDynamoSend.mockResolvedValueOnce({ Items: [] });

    const auth = await extractAuthContext({
      headers: { Authorization: "Bearer valid-google-token" },
    });

    expect(auth.userId).toBe("google-candidate-1");
    expect(auth.role).toBe("CANDIDATO");
    expect(auth.isAdmin).toBe(false);
    expect(mockDynamoSend).toHaveBeenCalledTimes(1);
  });
});
