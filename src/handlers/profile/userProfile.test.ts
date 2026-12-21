import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockDynamoSend, mockCognitoSend, mockSendStyledEmail, mockS3Send } = vi.hoisted(() => {
  return {
    mockDynamoSend: vi.fn(),
    mockCognitoSend: vi.fn(),
    mockSendStyledEmail: vi.fn(),
    mockS3Send: vi.fn(),
  };
});

vi.mock("@aws-sdk/client-dynamodb", () => ({
  DynamoDBClient: class {},
}));

vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send = mockS3Send;
  },
  ListObjectsV2Command: class {
    constructor(public params: any) {}
  },
  DeleteObjectsCommand: class {
    constructor(public params: any) {}
  },
}));

vi.mock("@aws-sdk/client-cognito-identity-provider", () => ({
  CognitoIdentityProviderClient: class {
    send = mockCognitoSend;
  },
  ListUsersCommand: class {
    constructor(public params: any) {}
  },
  AdminDeleteUserCommand: class {
    constructor(public params: any) {}
  },
  InitiateAuthCommand: class {
    constructor(public params: any) {}
  },
  RespondToAuthChallengeCommand: class {
    constructor(public params: any) {}
  },
}));

vi.mock("../../utils/emailTemplate", () => ({
  sendStyledJobNetEmail: mockSendStyledEmail,
}));

vi.mock("@aws-sdk/lib-dynamodb", () => ({
  DynamoDBDocumentClient: {
    from: () => ({
      send: mockDynamoSend,
    }),
  },
  GetCommand: class {
    constructor(public params: any) {}
  },
  PutCommand: class {
    constructor(public params: any) {}
  },
  QueryCommand: class {
    constructor(public params: any) {}
  },
  DeleteCommand: class {
    constructor(public params: any) {}
  },
  UpdateCommand: class {
    constructor(public params: any) {}
  },
}));

import * as authHelper from "../../utils/authHelper";
import {
  getProfile,
  updateProfile,
  listProfiles,
  lookupProfilesByEmail,
  getDeleteRequirements,
  deleteAccount,
} from "./userProfile";

describe("user profile handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDynamoSend.mockReset();
    mockDynamoSend.mockResolvedValue({});
  });

  describe("getProfile", () => {
    it("should return 400 if id is missing", async () => {
      const res = await getProfile({ pathParameters: {} } as any, {} as any, () => {});
      expect(res.statusCode).toBe(400);
    });

    it("should return 404 if profile not found", async () => {
      mockDynamoSend.mockResolvedValueOnce({ Item: null });
      const res = await getProfile({ pathParameters: { id: "u-999" } } as any, {} as any, () => {});
      expect(res.statusCode).toBe(404);
    });

    it("should return enriched profile on success", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: {
          PK: "USER#u-1",
          SK: "PROFILE",
          nombre: "Alice",
          tipoUsuario: "CANDIDATO",
        },
      });

      const res = await getProfile({ pathParameters: { id: "u-1" } } as any, {} as any, () => {});
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.nombre).toBe("Alice");
      expect(data.completenessPercentage).toBeDefined();
    });

    it("should strip MFA metadata from public profiles", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: {
          PK: "USER#u-1",
          SK: "PROFILE",
          nombre: "Alice",
          tipoUsuario: "CANDIDATO",
          mfaEnabled: true,
          mfaConfigured: true,
        },
      });

      const res = await getProfile({ pathParameters: { id: "u-1" } } as any, {} as any, () => {});
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.mfaEnabled).toBeUndefined();
      expect(data.mfaConfigured).toBeUndefined();
    });

    it("should return 500 on database error", async () => {
      mockDynamoSend.mockRejectedValueOnce(new Error("Profile DB error"));
      const res = await getProfile({ pathParameters: { id: "u-1" } } as any, {} as any, () => {});
      expect(res.statusCode).toBe(500);
    });
  });

  describe("updateProfile", () => {
    it("should return 400 if id is missing", async () => {
      const res = await updateProfile({ pathParameters: {} } as any, {} as any, () => {});
      expect(res.statusCode).toBe(400);
    });

    it("should return 400 on malformed JSON body", async () => {
      const res = await updateProfile(
        { pathParameters: { id: "u-1" }, body: "invalid{json" } as any,
        {} as any,
        () => {},
      );
      expect(res.statusCode).toBe(400);
      const parsed = JSON.parse(res.body);
      expect(parsed.code).toBe("INVALID_JSON");
    });

    it("should return 400 if id contains invalid characters like #", async () => {
      const res = await updateProfile(
        { pathParameters: { id: "u#1" }, body: "{}" } as any,
        {} as any,
        () => {},
      );
      expect(res.statusCode).toBe(400);
    });

    it("should return 403 if caller is unauthenticated (no callerId)", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "USER#u-1", SK: "PROFILE" },
      });

      const event = {
        pathParameters: { id: "u-1" },
        headers: {},
        body: JSON.stringify({ nombre: "Hacked" }),
      } as any;

      const res = await updateProfile(event, {} as any, () => {});
      expect(res.statusCode).toBe(403);
    });

    it("should return 403 if caller is not owner and not privileged", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "USER#u-1", SK: "PROFILE" },
      });

      const event = {
        pathParameters: { id: "u-1" },
        headers: { "x-user-id": "hacker-user", "x-user-role": "CANDIDATE" },
        body: JSON.stringify({ nombre: "Hacked" }),
      } as any;

      const res = await updateProfile(event, {} as any, () => {});
      expect(res.statusCode).toBe(403);
    });

    it("should deny update based on matching email alone when callerId differs", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: {
          PK: "USER#u-1",
          SK: "PROFILE",
          email: "candidate@jobnet.com",
          tipoUsuario: "CANDIDATO",
        },
      });

      const event = {
        pathParameters: { id: "u-1" },
        headers: {
          "x-user-id": "cognito-sub-uuid-999",
          "x-user-email": "candidate@jobnet.com",
          "x-user-role": "CANDIDATO",
        },
        body: JSON.stringify({
          nombre: "Alice Candidate",
        }),
      } as any;

      const res = await updateProfile(event, {} as any, () => {});
      expect(res.statusCode).toBe(403);
    });

    it("should allow update if callerId matches existing profile usuarioUuid", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: {
          PK: "USER#custom-handle",
          SK: "PROFILE",
          usuarioUuid: "sub-12345",
          tipoUsuario: "CANDIDATO",
        },
      });
      mockDynamoSend.mockResolvedValueOnce({});

      const event = {
        pathParameters: { id: "custom-handle" },
        headers: {
          "x-user-id": "sub-12345",
          "x-user-role": "CANDIDATO",
        },
        body: JSON.stringify({
          nombre: "Handle User",
        }),
      } as any;

      const res = await updateProfile(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.nombre).toBe("Handle User");
    });

    it("should return 400 if duplicate verification request in progress", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: {
          PK: "USER#u-1",
          estatusVerificacion: "En revisión",
        },
      });

      const event = {
        pathParameters: { id: "u-1" },
        headers: { "x-user-id": "u-1" },
        body: JSON.stringify({ estatusVerificacion: "En revisión" }),
      } as any;

      const res = await updateProfile(event, {} as any, () => {});
      expect(res.statusCode).toBe(400);
    });

    it("should update profile successfully and strip privileged fields if unprivileged", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: {
          PK: "USER#u-1",
          SK: "PROFILE",
          tipoUsuario: "CANDIDATO",
        },
      });
      mockDynamoSend.mockResolvedValueOnce({});

      const event = {
        pathParameters: { id: "u-1" },
        headers: { "x-user-id": "u-1" },
        body: JSON.stringify({
          nombre: "Alice Smith",
          tipoUsuario: "ADMIN", // Should be stripped
          estadoCuenta: "ACTIVO",
        }),
      } as any;

      const res = await updateProfile(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.nombre).toBe("Alice Smith");
      expect(data.tipoUsuario).toBe("CANDIDATO"); // Stripped back to baseItem
    });

    it("should strip verification, linkage and identity fields for owners", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: {
          PK: "USER#u-1",
          SK: "PROFILE",
          tipoUsuario: "CANDIDATO",
          email: "candidate@jobnet.com",
          linkedGoogleSub: "legit-google-sub",
        },
      });
      mockDynamoSend.mockResolvedValueOnce({});

      const event = {
        pathParameters: { id: "u-1" },
        headers: { "x-user-id": "u-1", "x-user-email": "candidate@jobnet.com" },
        body: JSON.stringify({
          nombre: "Alice Smith",
          estatusVerificacion: "Verificada",
          organizacionVerificada: true,
          linkedGoogleSub: "victim-google-sub",
          usuarioUuid: "victim-uuid",
          email: "victim@jobnet.com",
        }),
      } as any;

      const res = await updateProfile(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.nombre).toBe("Alice Smith");
      expect(data.estatusVerificacion).toBeUndefined();
      expect(data.organizacionVerificada).toBeUndefined();
      expect(data.linkedGoogleSub).toBe("legit-google-sub");
      expect(data.email).toBe("candidate@jobnet.com");
      expect(data.PK).toBe("USER#u-1");
    });

    it("should allow the owner to persist MFA metadata on their profile", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: {
          PK: "USER#u-1",
          SK: "PROFILE",
          tipoUsuario: "CANDIDATO",
        },
      });
      mockDynamoSend.mockResolvedValueOnce({});

      const event = {
        pathParameters: { id: "u-1" },
        headers: { "x-user-id": "u-1" },
        body: JSON.stringify({ mfaConfigured: true, mfaEnabled: true }),
      } as any;

      const res = await updateProfile(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.mfaConfigured).toBe(true);
      expect(data.mfaEnabled).toBe(true);
    });

    it("should deny moderators updating profiles outside their purpose-specific endpoints", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: {
          PK: "USER#u-1",
          SK: "PROFILE",
          tipoUsuario: "CANDIDATO",
        },
      });

      const event = {
        pathParameters: { id: "u-1" },
        headers: { "x-user-id": "mod-1", "x-user-role": "MODERATOR" },
        body: JSON.stringify({ nombre: "Promoted", tipoUsuario: "ADMIN" }),
      } as any;

      const res = await updateProfile(event, {} as any, () => {});
      expect(res.statusCode).toBe(403);
    });

    it("should return 500 on database error", async () => {
      mockDynamoSend.mockRejectedValueOnce(new Error("Update error"));
      const res = await updateProfile(
        { pathParameters: { id: "u-1" } } as any,
        {} as any,
        () => {},
      );
      expect(res.statusCode).toBe(500);
    });
  });

  describe("listProfiles", () => {
    it("should list and filter profiles by role and query text", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Items: [
          {
            PK: "USER#u-1",
            nombre: "Acme Corp",
            sector: "Tecnología",
          },
          {
            PK: "USER#u-2",
            nombre: "Beta Inc",
            sector: "Educación",
          },
        ],
      });

      const event = {
        queryStringParameters: { tipoUsuario: "ORGANIZACION", q: "Acme" },
      } as any;

      const res = await listProfiles(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);
      const list = JSON.parse(res.body);
      expect(list).toHaveLength(1);
      expect(list[0].nombre).toBe("Acme Corp");
    });

    it("should return public sanitized fields to unauthenticated callers", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Items: [
          {
            PK: "USER#org-1",
            tipoUsuario: "ORGANIZACION",
            nombreComercial: "Acme",
            email: "hr@acme.com",
            cvUrl: "https://bucket/uploads/resumes/org-1/cv.pdf",
            telefono: "5555555555",
            linkedGoogleSub: "google-sub",
            suspensionReason: "privado",
            mfaEnabled: true,
            mfaConfigured: true,
          },
        ],
      });

      const res = await listProfiles(
        { headers: {}, queryStringParameters: { tipoUsuario: "ORGANIZACION" } } as any,
        {} as any,
        () => {},
      );
      expect(res.statusCode).toBe(200);
      const list = JSON.parse(res.body);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: "org-1", nombreComercial: "Acme" });
      expect(list[0].email).toBeUndefined();
      expect(list[0].cvUrl).toBeUndefined();
      expect(list[0].telefono).toBeUndefined();
      expect(list[0].linkedGoogleSub).toBeUndefined();
      expect(list[0].suspensionReason).toBeUndefined();
      expect(list[0].mfaEnabled).toBeUndefined();
      expect(list[0].mfaConfigured).toBeUndefined();
    });

    it("should return 500 on database error", async () => {
      mockDynamoSend.mockRejectedValueOnce(new Error("List error"));
      const res = await listProfiles({} as any, {} as any, () => {});
      expect(res.statusCode).toBe(500);
    });
  });

  describe("lookupProfilesByEmail", () => {
    it("should return only minimal auth-flow fields for an exact email match", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Items: [
          {
            PK: "USER#native-1",
            id: "native-1",
            nombre: "Ana",
            tipoUsuario: "ORGANIZACION",
            email: "Ana@Empresa.com",
            origenRegistro: "DIRECTO",
            linkedGoogleSub: "",
            cvUrl: "https://bucket/cv.pdf",
            telefono: "555",
          },
          {
            PK: "USER#other",
            id: "other",
            email: "otro@empresa.com",
            tipoUsuario: "CANDIDATO",
          },
        ],
      });

      const res = await lookupProfilesByEmail(
        { body: JSON.stringify({ email: "ana@empresa.com" }) } as any,
        {} as any,
        () => {},
      );
      expect(res.statusCode).toBe(200);
      const matches = JSON.parse(res.body);
      expect(matches).toHaveLength(1);
      expect(matches[0]).toEqual({
        id: "native-1",
        PK: "USER#native-1",
        nombre: "Ana",
        tipoUsuario: "ORGANIZACION",
        email: "Ana@Empresa.com",
        origenRegistro: "DIRECTO",
        linkedGoogleSub: "",
      });
    });

    it("should return 400 when neither email nor googleSub is provided", async () => {
      const res = await lookupProfilesByEmail(
        { body: JSON.stringify({}) } as any,
        {} as any,
        () => {},
      );
      expect(res.statusCode).toBe(400);
    });
  });

  describe("deleteAccount", () => {
    it("should return 400 on invalid id", async () => {
      const event = {
        pathParameters: { id: "bad#id" },
        headers: { "x-user-id": "u-1" },
      } as any;
      const res = await deleteAccount(event, {} as any, () => {});
      expect(res.statusCode).toBe(400);
    });

    it("should return 401 when unauthenticated", async () => {
      const event = {
        pathParameters: { id: "u-1" },
        headers: {},
      } as any;
      const res = await deleteAccount(event, {} as any, () => {});
      expect(res.statusCode).toBe(401);
    });

    it("should reject header-only callers with 401 when JWT verifier is configured", async () => {
      const spy = vi.spyOn(authHelper, "getVerifier").mockReturnValue({ verify: vi.fn() } as any);
      try {
        const event = {
          pathParameters: { id: "u-1" },
          headers: { "x-user-id": "u-1" },
        } as any;
        const res = await deleteAccount(event, {} as any, () => {});
        expect(res.statusCode).toBe(401);
        expect(mockDynamoSend).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    it("should return 403 when non-owner non-admin tries to delete another user", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: {
          PK: "USER#u-1",
          SK: "METADATA",
          usuarioUuid: "u-1",
          email: "owner@example.com",
        },
      });
      const event = {
        pathParameters: { id: "u-1" },
        headers: { "x-user-id": "attacker-1" },
      } as any;
      const res = await deleteAccount(event, {} as any, () => {});
      expect(res.statusCode).toBe(403);
    });

    it("should delete Cognito users, S3 objects, DynamoDB residual records, and send farewell email for candidate owner", async () => {
      mockCognitoSend.mockReset();
      mockSendStyledEmail.mockReset();
      mockS3Send.mockReset();
      mockSendStyledEmail.mockResolvedValueOnce({});
      mockS3Send.mockImplementation(async (cmd: any) => {
        if (cmd.constructor.name === "ListObjectsV2Command") {
          if (cmd.params.Prefix === "uploads/resumes/u-1/") {
            return { Contents: [{ Key: "uploads/resumes/u-1/old-cv.pdf" }], IsTruncated: false };
          }
          return { Contents: [], IsTruncated: false };
        }
        return {};
      });

      const prevPool = process.env.COGNITO_USER_POOL_ID;
      const prevClient = process.env.COGNITO_CLIENT_ID;
      process.env.COGNITO_USER_POOL_ID = "us-east-1_TestPool";
      process.env.COGNITO_CLIENT_ID = "client-123";
      const spy = vi.spyOn(authHelper, "getVerifier").mockReturnValue(null);

      try {
        // Cognito ListUsers responses (sub u-1, sub google-sub, email), InitiateAuth, then AdminDeleteUser
        mockCognitoSend
          .mockResolvedValueOnce({ Users: [{ Username: "native-u-1", UserStatus: "CONFIRMED" }] })
          .mockResolvedValueOnce({
            Users: [{ Username: "Google_123", UserStatus: "EXTERNAL_PROVIDER" }],
          })
          .mockResolvedValueOnce({ Users: [{ Username: "native-u-1", UserStatus: "CONFIRMED" }] })
          .mockResolvedValueOnce({ AuthenticationResult: { AccessToken: "token" } })
          .mockResolvedValueOnce({})
          .mockResolvedValueOnce({});

        mockDynamoSend.mockImplementation(async (cmd: any) => {
          const name = cmd.constructor.name;
          if (name === "GetCommand") {
            return {
              Item: {
                PK: "USER#u-1",
                SK: "PROFILE",
                usuarioUuid: "u-1",
                nombre: "Ana López",
                linkedGoogleSub: "Google_123",
                origenRegistro: "LINKED_GOOGLE",
                email: "user@example.com",
                fotoPerfil:
                  "https://jobnet-uploads-prod.s3.us-east-1.amazonaws.com/uploads/avatars/u-1/pic.png",
                cvUrl:
                  "https://jobnet-uploads-prod.s3.us-east-1.amazonaws.com/uploads/resumes/u-1/cv.pdf",
                documentosAdicionales: [
                  {
                    url: "https://jobnet-uploads-prod.s3.us-east-1.amazonaws.com/uploads/documents/u-1/cert.pdf",
                  },
                ],
              },
            };
          }
          if (name === "QueryCommand") {
            const { KeyConditionExpression, ExpressionAttributeValues } = cmd.params;
            if (
              KeyConditionExpression === "PK = :pk" &&
              ExpressionAttributeValues[":pk"] === "USER#u-1"
            ) {
              return {
                Items: [
                  { PK: "USER#u-1", SK: "PROFILE" },
                  { PK: "USER#u-1", SK: "NOTIF#1" },
                  { PK: "USER#u-1", SK: "APP#job-9" },
                  { PK: "USER#u-1", SK: "WS_CONNECTION#conn-1" },
                ],
              };
            }
            if (
              KeyConditionExpression === "PK = :pk" &&
              ExpressionAttributeValues[":pk"] === "USER#Google_123"
            ) {
              return { Items: [{ PK: "USER#Google_123", SK: "PROFILE" }] };
            }
            if (
              KeyConditionExpression === "PK = :pk" &&
              ExpressionAttributeValues[":pk"] === "CHAT#job-9#u-1"
            ) {
              return {
                Items: [
                  {
                    PK: "CHAT#job-9#u-1",
                    SK: "MSG#1",
                    attachmentUrl:
                      "https://jobnet-uploads-prod.s3.us-east-1.amazonaws.com/uploads/chat/u-1/portafolio.pdf",
                  },
                ],
              };
            }
            if (
              KeyConditionExpression === "GSI1PK = :pk" &&
              ExpressionAttributeValues[":pk"] === "BOOKMARK#u-1"
            ) {
              return {
                Items: [{ PK: "USER#u-1", SK: "BOOKMARK#post-99" }],
              };
            }
            if (
              KeyConditionExpression === "GSI1PK = :pk" &&
              ExpressionAttributeValues[":pk"] === "POSTS#u-1"
            ) {
              return { Items: [{ PK: "POST#p-1", SK: "METADATA" }] };
            }
            if (
              KeyConditionExpression === "PK = :pk" &&
              ExpressionAttributeValues[":pk"] === "POST#p-1"
            ) {
              return {
                Items: [
                  {
                    PK: "POST#p-1",
                    SK: "METADATA",
                    imageUrl:
                      "https://jobnet-uploads-prod.s3.us-east-1.amazonaws.com/uploads/posts/u-1/post.jpg",
                  },
                  { PK: "POST#p-1", SK: "COMMENT#c-1" },
                ],
              };
            }
            if (
              KeyConditionExpression === "GSI1PK = :pk" &&
              ExpressionAttributeValues[":pk"] === "SUPPORT_TICKETS"
            ) {
              return { Items: [{ PK: "SUPPORT#tk-1", SK: "METADATA", userId: "u-1" }] };
            }
            if (
              KeyConditionExpression === "PK = :pk" &&
              ExpressionAttributeValues[":pk"] === "SUPPORT#tk-1"
            ) {
              return {
                Items: [
                  { PK: "SUPPORT#tk-1", SK: "METADATA" },
                  { PK: "SUPPORT#tk-1", SK: "MSG#1" },
                ],
              };
            }
            return { Items: [] };
          }
          if (name === "DeleteCommand") {
            return {};
          }
          return {};
        });

        const event = {
          pathParameters: { id: "u-1" },
          headers: { "x-user-id": "u-1", "x-user-email": "user@example.com" },
          body: JSON.stringify({ password: "CorrectPassword!" }),
        } as any;

        const res = await deleteAccount(event, {} as any, () => {});
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.message).toContain("eliminada");
        expect(body.farewellEmailSent).toBe(true);
        expect(body.deletedS3ObjectsCount).toBe(6);

        const cognitoDeleted = mockCognitoSend.mock.calls
          .filter((c) => c[0].constructor.name === "AdminDeleteUserCommand")
          .map((c) => c[0].params.Username);
        expect(cognitoDeleted).toEqual(["native-u-1", "Google_123"]);

        const deletedKeys = mockDynamoSend.mock.calls
          .filter((c) => c[0].constructor.name === "DeleteCommand")
          .map((c) => `${c[0].params.Key.PK}|${c[0].params.Key.SK}`);
        expect(deletedKeys).toContain("USER#u-1|PROFILE");
        expect(deletedKeys).toContain("USER#u-1|NOTIF#1");
        expect(deletedKeys).toContain("USER#u-1|APP#job-9");
        expect(deletedKeys).toContain("JOB#job-9|APP#u-1");
        expect(deletedKeys).toContain("CHAT#job-9#u-1|MSG#1");
        expect(deletedKeys).toContain("WS_CONNECTION#conn-1|METADATA");
        expect(deletedKeys).toContain("USER#Google_123|PROFILE");
        expect(deletedKeys).toContain("USER#u-1|BOOKMARK#post-99");
        expect(deletedKeys).toContain("POST#p-1|METADATA");
        expect(deletedKeys).toContain("POST#p-1|COMMENT#c-1");
        expect(deletedKeys).toContain("SUPPORT#tk-1|METADATA");
        expect(deletedKeys).toContain("SUPPORT#tk-1|MSG#1");

        const s3DeleteCall = mockS3Send.mock.calls.find(
          (c) => c[0].constructor.name === "DeleteObjectsCommand",
        );
        expect(s3DeleteCall).toBeDefined();
        const deletedS3Keys = s3DeleteCall![0].params.Delete.Objects.map((o: any) => o.Key);
        expect(deletedS3Keys).toEqual(
          expect.arrayContaining([
            "uploads/avatars/u-1/pic.png",
            "uploads/resumes/u-1/cv.pdf",
            "uploads/resumes/u-1/old-cv.pdf",
            "uploads/documents/u-1/cert.pdf",
            "uploads/chat/u-1/portafolio.pdf",
            "uploads/posts/u-1/post.jpg",
          ]),
        );

        expect(mockSendStyledEmail).toHaveBeenCalledTimes(1);
        expect(mockSendStyledEmail).toHaveBeenCalledWith(
          expect.objectContaining({
            to: "user@example.com",
            source: "contacto@franciscojgh.com",
            subject: expect.stringContaining("eliminación de tu cuenta"),
            templateOptions: expect.objectContaining({
              recipientName: "Ana López",
              badgeText: "Despedida de JobNet",
            }),
          }),
        );
      } finally {
        spy.mockRestore();
        if (prevPool === undefined) delete process.env.COGNITO_USER_POOL_ID;
        else process.env.COGNITO_USER_POOL_ID = prevPool;
        if (prevClient === undefined) delete process.env.COGNITO_CLIENT_ID;
        else process.env.COGNITO_CLIENT_ID = prevClient;
      }
    });

    it("should enforce password for linked accounts and allow strictly-Google without password", async () => {
      mockCognitoSend.mockReset();
      mockSendStyledEmail.mockReset();
      mockSendStyledEmail.mockResolvedValue({});
      const prevPool = process.env.COGNITO_USER_POOL_ID;
      const prevClient = process.env.COGNITO_CLIENT_ID;
      process.env.COGNITO_USER_POOL_ID = "us-east-1_TestPool";
      process.env.COGNITO_CLIENT_ID = "client-123";
      const spy = vi.spyOn(authHelper, "getVerifier").mockReturnValue(null);

      try {
        // 1) Linked account missing password -> 400
        mockDynamoSend.mockResolvedValueOnce({
          Item: {
            PK: "USER#u-linked",
            SK: "PROFILE",
            usuarioUuid: "u-linked",
            linkedGoogleSub: "Google_55",
            origenRegistro: "LINKED_GOOGLE",
            isFederated: true,
            email: "linked@example.com",
          },
        });
        mockCognitoSend.mockResolvedValueOnce({
          Users: [{ Username: "linked@example.com", UserStatus: "CONFIRMED" }],
        });
        mockCognitoSend.mockResolvedValueOnce({
          Users: [{ Username: "Google_55", UserStatus: "EXTERNAL_PROVIDER" }],
        });
        mockCognitoSend.mockResolvedValueOnce({
          Users: [{ Username: "linked@example.com", UserStatus: "CONFIRMED" }],
        });

        const missingPwdRes = await deleteAccount(
          {
            pathParameters: { id: "u-linked" },
            headers: { "x-user-id": "u-linked", "x-user-email": "linked@example.com" },
          } as any,
          {} as any,
          () => {},
        );
        expect(missingPwdRes.statusCode).toBe(400);

        // 2) Linked account wrong password -> 401
        mockCognitoSend.mockReset();
        mockDynamoSend.mockResolvedValueOnce({
          Item: {
            PK: "USER#u-linked",
            SK: "PROFILE",
            usuarioUuid: "u-linked",
            linkedGoogleSub: "Google_55",
            origenRegistro: "LINKED_GOOGLE",
            isFederated: true,
            email: "linked@example.com",
          },
        });
        mockCognitoSend
          .mockResolvedValueOnce({
            Users: [{ Username: "linked@example.com", UserStatus: "CONFIRMED" }],
          })
          .mockResolvedValueOnce({ Users: [] })
          .mockResolvedValueOnce({ Users: [] })
          .mockRejectedValueOnce(
            Object.assign(new Error("Invalid password"), { name: "NotAuthorizedException" }),
          );

        const wrongPwdRes = await deleteAccount(
          {
            pathParameters: { id: "u-linked" },
            headers: { "x-user-id": "u-linked", "x-user-email": "linked@example.com" },
            body: JSON.stringify({ password: "WrongPassword!" }),
          } as any,
          {} as any,
          () => {},
        );
        expect(wrongPwdRes.statusCode).toBe(401);

        // 3) Strictly Google account without password -> 200 and sends farewell email even if SES fails
        mockCognitoSend.mockReset();
        mockSendStyledEmail.mockRejectedValueOnce(new Error("SES sandbox"));
        mockDynamoSend.mockImplementation(async (cmd: any) => {
          if (cmd.constructor.name === "GetCommand") {
            return {
              Item: {
                PK: "USER#Google_only",
                SK: "PROFILE",
                tipoUsuario: "CANDIDATO",
                origenRegistro: "GOOGLE_OAUTH",
                isFederated: true,
                email: "gonly@example.com",
              },
            };
          }
          if (cmd.constructor.name === "QueryCommand") return { Items: [] };
          return {};
        });
        mockCognitoSend
          .mockResolvedValueOnce({
            Users: [{ Username: "Google_only", UserStatus: "EXTERNAL_PROVIDER" }],
          })
          .mockResolvedValueOnce({ Users: [] })
          .mockResolvedValueOnce({});

        const googleOnlyRes = await deleteAccount(
          {
            pathParameters: { id: "Google_only" },
            headers: { "x-user-id": "Google_only", "x-user-email": "gonly@example.com" },
          } as any,
          {} as any,
          () => {},
        );
        expect(googleOnlyRes.statusCode).toBe(200);
        const googleBody = JSON.parse(googleOnlyRes.body);
        expect(googleBody.farewellEmailSent).toBe(false);
        expect(googleBody.farewellEmailWarning).toContain("SES sandbox");
        expect(mockSendStyledEmail).toHaveBeenCalledWith(
          expect.objectContaining({ to: "gonly@example.com" }),
        );
      } finally {
        spy.mockRestore();
        if (prevPool === undefined) delete process.env.COGNITO_USER_POOL_ID;
        else process.env.COGNITO_USER_POOL_ID = prevPool;
        if (prevClient === undefined) delete process.env.COGNITO_CLIENT_ID;
        else process.env.COGNITO_CLIENT_ID = prevClient;
      }
    });

    it("should support MFA challenge when deleting an account with TOTP enabled", async () => {
      mockCognitoSend.mockReset();
      mockSendStyledEmail.mockReset();
      mockSendStyledEmail.mockResolvedValue({});
      mockS3Send.mockReset();
      mockS3Send.mockResolvedValue({ Contents: [], IsTruncated: false });
      const prevPool = process.env.COGNITO_USER_POOL_ID;
      const prevClient = process.env.COGNITO_CLIENT_ID;
      process.env.COGNITO_USER_POOL_ID = "us-east-1_TestPool";
      process.env.COGNITO_CLIENT_ID = "client-123";
      const spy = vi.spyOn(authHelper, "getVerifier").mockReturnValue(null);

      mockCognitoSend.mockImplementation(async (cmd: any) => {
        const name = cmd.constructor.name;
        if (name === "ListUsersCommand") {
          return { Users: [{ Username: "mfa@example.com", UserStatus: "CONFIRMED" }] };
        }
        if (name === "InitiateAuthCommand") {
          return { ChallengeName: "SOFTWARE_TOKEN_MFA", Session: "session-1" };
        }
        if (name === "RespondToAuthChallengeCommand") {
          return { AuthenticationResult: { AccessToken: "ok" } };
        }
        return {};
      });
      mockDynamoSend.mockImplementation(async (cmd: any) => {
        const name = cmd.constructor.name;
        if (name === "GetCommand") {
          return {
            Item: {
              PK: "USER#u-mfa",
              SK: "PROFILE",
              usuarioUuid: "u-mfa",
              tipoUsuario: "CANDIDATO",
              origenRegistro: "DIRECTO",
              email: "mfa@example.com",
            },
          };
        }
        if (name === "QueryCommand") return { Items: [] };
        return {};
      });

      try {
        const baseEvent = {
          pathParameters: { id: "u-mfa" },
          headers: { "x-user-id": "u-mfa", "x-user-email": "mfa@example.com" },
        };
        const missingCode = await deleteAccount(
          { ...baseEvent, body: JSON.stringify({ password: "CorrectPassword!" }) } as any,
          {} as any,
          () => {},
        );
        expect(missingCode.statusCode).toBe(401);
        const missingBody = JSON.parse(missingCode.body);
        expect(missingBody.code).toBe("MFA_REQUIRED");

        const withCode = await deleteAccount(
          {
            ...baseEvent,
            body: JSON.stringify({ password: "CorrectPassword!", mfaCode: "123456" }),
          } as any,
          {} as any,
          () => {},
        );
        expect(withCode.statusCode).toBe(200);
        const respondCall = mockCognitoSend.mock.calls.find(
          (call) => call[0].constructor.name === "RespondToAuthChallengeCommand",
        );
        expect(respondCall).toBeDefined();
        expect(respondCall![0].params.ChallengeResponses.SOFTWARE_TOKEN_MFA_CODE).toBe("123456");
      } finally {
        spy.mockRestore();
        if (prevPool === undefined) delete process.env.COGNITO_USER_POOL_ID;
        else process.env.COGNITO_USER_POOL_ID = prevPool;
        if (prevClient === undefined) delete process.env.COGNITO_CLIENT_ID;
        else process.env.COGNITO_CLIENT_ID = prevClient;
      }
    });

    it("should delete organization vacancies and jobs while leaving other companies untouched", async () => {
      mockSendStyledEmail.mockReset();
      mockSendStyledEmail.mockResolvedValue({});
      const deletedKeys: string[] = [];
      mockDynamoSend.mockImplementation(async (cmd: any) => {
        const name = cmd.constructor.name;
        if (name === "GetCommand") {
          return {
            Item: {
              PK: "USER#org-1",
              SK: "PROFILE",
              usuarioUuid: "org-1",
              tipoUsuario: "organizacion",
              email: "hr@org1.com",
            },
          };
        }
        if (name === "QueryCommand") {
          const { KeyConditionExpression, ExpressionAttributeValues } = cmd.params;
          if (
            KeyConditionExpression === "GSI1PK = :pk" &&
            ExpressionAttributeValues[":pk"] === "VACANCIES"
          ) {
            return {
              Items: [
                {
                  PK: "VACANCY#v-1",
                  SK: "METADATA",
                  uuid: "v-1",
                  empresaUuid: "org-1",
                },
                {
                  PK: "VACANCY#v-other",
                  SK: "METADATA",
                  uuid: "v-other",
                  empresaUuid: "org-2",
                },
              ],
            };
          }
          if (
            KeyConditionExpression === "PK = :pk" &&
            ExpressionAttributeValues[":pk"] === "VACANCY#v-1"
          ) {
            return { Items: [{ PK: "VACANCY#v-1", SK: "METADATA" }] };
          }
          if (
            KeyConditionExpression === "PK = :pk" &&
            ExpressionAttributeValues[":pk"] === "JOB#v-1"
          ) {
            return { Items: [{ PK: "JOB#v-1", SK: "APP#u-9" }] };
          }
          if (
            KeyConditionExpression === "PK = :pk" &&
            ExpressionAttributeValues[":pk"] === "CHAT#v-1#u-9"
          ) {
            return { Items: [{ PK: "CHAT#v-1#u-9", SK: "MSG#1" }] };
          }
          if (
            KeyConditionExpression === "PK = :pk" &&
            ExpressionAttributeValues[":pk"] === "SUSPENSION#org-1"
          ) {
            return { Items: [{ PK: "SUSPENSION#org-1", SK: "GRACE_PERIOD" }] };
          }
          if (
            KeyConditionExpression === "PK = :pk" &&
            ExpressionAttributeValues[":pk"] === "APPEAL_CHAT#org-1"
          ) {
            return { Items: [{ PK: "APPEAL_CHAT#org-1", SK: "MSG#1" }] };
          }
          if (
            KeyConditionExpression === "PK = :pk" &&
            ExpressionAttributeValues[":pk"] === "VACANCY_SUSPENSION#v-1"
          ) {
            return { Items: [{ PK: "VACANCY_SUSPENSION#v-1", SK: "GRACE_PERIOD" }] };
          }
          return { Items: [] };
        }
        if (name === "DeleteCommand") {
          deletedKeys.push(`${cmd.params.Key.PK}|${cmd.params.Key.SK}`);
          return {};
        }
        return {};
      });

      const event = {
        pathParameters: { id: "org-1" },
        headers: { "x-user-id": "org-1" },
      } as any;
      const res = await deleteAccount(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);
      expect(deletedKeys).toContain("VACANCY#v-1|METADATA");
      expect(deletedKeys).toContain("JOB#v-1|APP#u-9");
      expect(deletedKeys).toContain("USER#u-9|APP#v-1");
      expect(deletedKeys).toContain("CHAT#v-1#u-9|MSG#1");
      expect(deletedKeys).toContain("SUSPENSION#org-1|GRACE_PERIOD");
      expect(deletedKeys).toContain("APPEAL_CHAT#org-1|MSG#1");
      expect(deletedKeys).toContain("VACANCY_SUSPENSION#v-1|GRACE_PERIOD");
      expect(deletedKeys).not.toContain("VACANCY#v-other|METADATA");
      expect(mockSendStyledEmail).toHaveBeenCalledWith(
        expect.objectContaining({ to: "hr@org1.com" }),
      );
    });

    it("should report requiresPassword=true for linked Google and false for strictly Google via getDeleteRequirements", async () => {
      mockCognitoSend.mockReset();
      const prevPool = process.env.COGNITO_USER_POOL_ID;
      process.env.COGNITO_USER_POOL_ID = "us-east-1_TestPool";
      const spy = vi.spyOn(authHelper, "getVerifier").mockReturnValue(null);

      try {
        mockDynamoSend.mockResolvedValueOnce({
          Item: {
            PK: "USER#u-1",
            SK: "PROFILE",
            linkedGoogleSub: "Google_123",
            origenRegistro: "LINKED_GOOGLE",
            isFederated: true,
            email: "user@example.com",
          },
        });
        mockCognitoSend
          .mockResolvedValueOnce({
            Users: [{ Username: "user@example.com", UserStatus: "CONFIRMED" }],
          })
          .mockResolvedValueOnce({
            Users: [{ Username: "Google_123", UserStatus: "EXTERNAL_PROVIDER" }],
          })
          .mockResolvedValueOnce({ Users: [] });

        const linkedRes = await getDeleteRequirements(
          {
            pathParameters: { id: "u-1" },
            headers: { "x-user-id": "u-1", "x-user-email": "user@example.com" },
          } as any,
          {} as any,
          () => {},
        );
        expect(linkedRes.statusCode).toBe(200);
        expect(JSON.parse(linkedRes.body)).toEqual({
          requiresPassword: true,
          isFederated: true,
          isLinkedAccount: true,
        });

        mockCognitoSend.mockReset();
        mockDynamoSend.mockResolvedValueOnce({
          Item: {
            PK: "USER#Google_77",
            SK: "PROFILE",
            tipoUsuario: "CANDIDATO",
            origenRegistro: "GOOGLE_OAUTH",
            isFederated: true,
            email: "strict@example.com",
          },
        });
        mockCognitoSend
          .mockResolvedValueOnce({
            Users: [{ Username: "Google_77", UserStatus: "EXTERNAL_PROVIDER" }],
          })
          .mockResolvedValueOnce({ Users: [] });

        const googleRes = await getDeleteRequirements(
          {
            pathParameters: { id: "Google_77" },
            headers: { "x-user-id": "Google_77", "x-user-email": "strict@example.com" },
          } as any,
          {} as any,
          () => {},
        );
        expect(googleRes.statusCode).toBe(200);
        expect(JSON.parse(googleRes.body)).toEqual({
          requiresPassword: false,
          isFederated: true,
          isLinkedAccount: false,
        });
      } finally {
        spy.mockRestore();
        if (prevPool === undefined) delete process.env.COGNITO_USER_POOL_ID;
        else process.env.COGNITO_USER_POOL_ID = prevPool;
      }
    });

    it("should return 500 without deleting DynamoDB items if Cognito deletion fails", async () => {
      mockCognitoSend.mockReset();
      const prevPool = process.env.COGNITO_USER_POOL_ID;
      process.env.COGNITO_USER_POOL_ID = "us-east-1_TestPool";
      const spy = vi.spyOn(authHelper, "getVerifier").mockReturnValue(null);

      try {
        mockDynamoSend.mockResolvedValueOnce({
          Item: { PK: "USER#u-1", SK: "PROFILE", usuarioUuid: "u-1" },
        });
        mockCognitoSend.mockRejectedValueOnce(new Error("Cognito failure"));

        const event = {
          pathParameters: { id: "u-1" },
          headers: { "x-user-id": "u-1" },
        } as any;
        const res = await deleteAccount(event, {} as any, () => {});
        expect(res.statusCode).toBe(500);
        const deleteCalls = mockDynamoSend.mock.calls.filter(
          (c) => c[0].constructor.name === "DeleteCommand",
        );
        expect(deleteCalls).toHaveLength(0);
      } finally {
        spy.mockRestore();
        if (prevPool === undefined) delete process.env.COGNITO_USER_POOL_ID;
        else process.env.COGNITO_USER_POOL_ID = prevPool;
      }
    });
  });
});
