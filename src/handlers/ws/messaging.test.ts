import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockDynamoSend, mockApiGwSend } = vi.hoisted(() => {
  return {
    mockDynamoSend: vi.fn(),
    mockApiGwSend: vi.fn(),
  };
});

vi.mock("@aws-sdk/client-dynamodb", () => ({
  DynamoDBClient: class {},
}));

vi.mock("@aws-sdk/client-apigatewaymanagementapi", () => ({
  ApiGatewayManagementApiClient: class {
    send = mockApiGwSend;
  },
  PostToConnectionCommand: class {
    constructor(public params: any) {}
  },
}));

vi.mock("@aws-sdk/lib-dynamodb", () => ({
  DynamoDBDocumentClient: {
    from: () => ({
      send: mockDynamoSend,
    }),
  },
  PutCommand: class {
    constructor(public params: any) {}
  },
  GetCommand: class {
    constructor(public params: any) {}
  },
  DeleteCommand: class {
    constructor(public params: any) {}
  },
  QueryCommand: class {
    constructor(public params: any) {}
  },
}));

import { sendMessage } from "./messaging";

describe("ws messaging engine", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDynamoSend.mockReset();
    mockDynamoSend.mockResolvedValue({});
    mockApiGwSend.mockReset();
    mockApiGwSend.mockResolvedValue({});
  });

  describe("sendMessage - Appeal Chat", () => {
    it("should return 400 if appeal message is missing text and attachment", async () => {
      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "comp-1", role: "USER" },
        },
        body: JSON.stringify({ appealId: "comp-1", appealCompanyId: "comp-1" }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(400);
    });

    it("should return 403 if appeal is closed via verification request check", async () => {
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // Profile check (org thread)
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // Incident check
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VERIFICATION_REQUEST#comp-1", estado: "APROBADO" },
      }); // Verification check

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "comp-1", role: "USER" },
        },
        body: JSON.stringify({
          appealId: "comp-1",
          appealCompanyId: "comp-1",
          text: "Hola",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(403);
    });

    it("should return 403 if appeal is closed", async () => {
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // Profile check
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "INCIDENT#comp-1", estado: "RESUELTO" },
      });

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "comp-1", role: "USER" },
        },
        body: JSON.stringify({
          appealId: "comp-1",
          appealCompanyId: "comp-1",
          text: "Hola",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(403);
    });

    it("should send appeal message with idempotency duplicate check", async () => {
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // Profile check
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // Incident check
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // Verification check
      mockDynamoSend.mockResolvedValueOnce({
        Items: [{ messageId: "msg-1", text: "Prev msg" }],
      }); // Duplicate check

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "comp-1", role: "USER" },
        },
        body: JSON.stringify({
          appealId: "comp-1",
          appealCompanyId: "comp-1",
          messageId: "msg-1",
          text: "Hola",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).duplicate).toBe(true);
    });

    it("should route appeal message to target connection IDs and ignore sender connection", async () => {
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // Profile check
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // Incident check
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // Verification check
      mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Duplicate check
      mockDynamoSend.mockResolvedValueOnce({}); // PutCommand message
      mockDynamoSend.mockResolvedValueOnce({
        Item: { sub: "sub-1" },
      }); // Company profile lookup
      mockDynamoSend.mockResolvedValueOnce({
        Items: [
          { SK: "WS_CONNECTION#conn-sender", userId: "sender-1" },
          { SK: "WS_CONNECTION#conn-other", userId: "other-user" },
        ],
      }); // Target connections for company
      mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Target connections for moderator
      mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Target connections for owner sub

      const event = {
        requestContext: {
          connectionId: "conn-sender",
          authorizer: { principalId: "comp-1", role: "USER" },
        },
        body: JSON.stringify({
          appealId: "comp-1",
          appealCompanyId: "comp-1",
          text: "Pruebas adjuntas",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(200);
      expect(mockApiGwSend).toHaveBeenCalledTimes(1);
    });

    it("should handle error in appeal status check and handle GoneException on appeal push with attachment", async () => {
      mockDynamoSend.mockRejectedValueOnce(new Error("Appeal check DB error")); // Error at profile check
      mockDynamoSend.mockResolvedValueOnce({}); // PutCommand message with attachment
      mockDynamoSend.mockResolvedValueOnce({
        Item: { sub: "different-owner-sub" },
      }); // Company profile lookup
      mockDynamoSend.mockResolvedValueOnce({
        Items: [{ SK: "WS_CONNECTION#conn-target" }],
      }); // Target connections for company
      mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Target connections for moderator
      mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Target connections for owner sub

      const goneErr = new Error("Gone");
      (goneErr as any).statusCode = 410;
      mockApiGwSend.mockRejectedValueOnce(goneErr);

      mockDynamoSend.mockResolvedValueOnce({}); // DeleteCommand stale connection

      const event = {
        requestContext: {
          connectionId: "conn-sender",
          authorizer: { principalId: "comp-1", role: "USER" },
        },
        body: JSON.stringify({
          appealId: "comp-1",
          appealCompanyId: "comp-1",
          text: "Documento adjunto",
          attachmentUrl: "https://s3/evidence.png",
          attachmentType: "image",
          attachmentName: "evidence.png",
          attachmentKey: "k2",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(200);
    });
  });

  describe("sendMessage - Job Chat", () => {
    it("should return 400 if required parameters are missing", async () => {
      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "cand-1" },
        },
        body: JSON.stringify({}),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(400);
    });

    it("should return 404 if vacancy is not found", async () => {
      mockDynamoSend.mockResolvedValueOnce({ Item: null });

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "cand-1" },
        },
        body: JSON.stringify({
          jobId: "job-1",
          candidateId: "cand-1",
          text: "Hola",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(404);
    });

    it("should return 403 if sender is neither candidate nor employer", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VACANCY#job-1", empresaUuid: "comp-1" },
      });

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "intruder" },
        },
        body: JSON.stringify({
          jobId: "job-1",
          candidateId: "cand-1",
          text: "Hola",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(403);
    });

    it("should return 403 if application is closed (RECHAZADO/CONTRATADO/CERRADO)", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VACANCY#job-1", empresaUuid: "comp-1" },
      }); // Vacancy get
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "JOB#job-1", SK: "APP#cand-1", status: "RECHAZADO" },
      }); // Application check

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "cand-1" },
        },
        body: JSON.stringify({
          jobId: "job-1",
          candidateId: "cand-1",
          text: "Hola",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(403);
    });

    it("should send chat message with attachment and push to recipient connection IDs", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VACANCY#job-1", empresaUuid: "comp-1" },
      }); // Vacancy get
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VACANCY#job-1", SK: "APP#cand-1", status: "ENVIADO" },
      }); // Application check (canonical)
      mockDynamoSend.mockResolvedValueOnce({}); // PutCommand message
      mockDynamoSend.mockResolvedValueOnce({
        Items: [{ SK: "WS_CONNECTION#conn-recipient" }],
      }); // Query connections

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "cand-1" },
        },
        body: JSON.stringify({
          jobId: "job-1",
          candidateId: "cand-1",
          text: "Buenas tardes",
          attachmentUrl: "https://s3/file.pdf",
          attachmentType: "pdf",
          attachmentName: "file.pdf",
          attachmentKey: "k1",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(200);
      expect(mockApiGwSend).toHaveBeenCalledTimes(1);
    });

    it("should handle error in application status check and non-410 PostToConnection error gracefully", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VACANCY#job-1", empresaUuid: "comp-1" },
      }); // Vacancy get
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VACANCY#job-1", SK: "APP#cand-1", status: "ENVIADO" },
      }); // Application check
      mockDynamoSend.mockResolvedValueOnce({}); // PutCommand message
      mockDynamoSend.mockResolvedValueOnce({
        Items: [{ SK: "WS_CONNECTION#conn-500" }],
      }); // Query connections

      mockApiGwSend.mockRejectedValueOnce(new Error("Generic APIGW error 500")); // Line 396
      mockDynamoSend.mockResolvedValueOnce({}); // createOfflineNotification

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "cand-1" },
        },
        body: JSON.stringify({
          jobId: "job-1",
          candidateId: "cand-1",
          text: "Hola tolerante a fallos",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(200);
    });

    it("should fail closed when the application lookup errors", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VACANCY#job-1", empresaUuid: "comp-1" },
      }); // Vacancy get
      mockDynamoSend.mockRejectedValueOnce(new Error("App check DB error"));

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "cand-1" },
        },
        body: JSON.stringify({
          jobId: "job-1",
          candidateId: "cand-1",
          text: "Hola",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(403);
    });

    it("should reject sending without an existing application", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VACANCY#job-1", empresaUuid: "comp-1" },
      }); // Vacancy get
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // canonical app
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // legacy app

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "cand-1" },
        },
        body: JSON.stringify({
          jobId: "job-1",
          candidateId: "cand-1",
          text: "Hola",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(403);
    });

    it("should cleanup stale connection if PostToConnection throws 410", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VACANCY#job-1", empresaUuid: "comp-1" },
      });
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VACANCY#job-1", SK: "APP#cand-1", status: "ENVIADO" },
      });
      mockDynamoSend.mockResolvedValueOnce({});
      mockDynamoSend.mockResolvedValueOnce({
        Items: [{ SK: "WS_CONNECTION#stale-conn" }],
      });

      const goneError = new Error("Gone");
      (goneError as any).statusCode = 410;
      mockApiGwSend.mockRejectedValueOnce(goneError);

      mockDynamoSend.mockResolvedValueOnce({}); // Delete user mapping
      mockDynamoSend.mockResolvedValueOnce({}); // Delete connection metadata
      mockDynamoSend.mockResolvedValueOnce({}); // createOfflineNotification

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "cand-1" },
        },
        body: JSON.stringify({
          jobId: "job-1",
          candidateId: "cand-1",
          text: "Hola",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(200);
    });

    it("should resolve sender identity from the stored connection when authorizer context is absent", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: { userId: "cand-1", role: "CANDIDATO" },
      }); // WS connection lookup
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VACANCY#job-1", empresaUuid: "comp-1" },
      }); // Vacancy get
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "VACANCY#job-1", SK: "APP#cand-1", status: "ENVIADO" },
      }); // Application check
      mockDynamoSend.mockResolvedValueOnce({}); // PutCommand message
      mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Recipient connections
      mockDynamoSend.mockResolvedValueOnce({}); // Offline notification

      const event = {
        requestContext: { connectionId: "conn-1" },
        body: JSON.stringify({
          jobId: "job-1",
          candidateId: "cand-1",
          text: "Hola sin authorizer",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(200);
      const putCall = mockDynamoSend.mock.calls
        .map(([cmd]) => cmd?.params)
        .find((params) => params?.Item?.PK === "CHAT#job-1#cand-1");
      expect(putCall?.Item?.senderId).toBe("cand-1");
    });

    it("should reject sendMessage when no authenticated connection identity is available", async () => {
      const event = {
        requestContext: { connectionId: "conn-unknown" },
        body: JSON.stringify({ jobId: "job-1", candidateId: "cand-1", text: "Hola" }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(401);
      expect(mockDynamoSend).toHaveBeenCalled();
    });

    it("should return 500 on unexpected runtime error", async () => {
      mockDynamoSend.mockRejectedValueOnce(new Error("Internal error"));

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "cand-1" },
        },
        body: JSON.stringify({
          jobId: "job-1",
          candidateId: "cand-1",
          text: "Hola",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(500);
    });
  });

  describe("sendMessage - Support Ticket Chat Lock", () => {
    it("should return 403 if support ticket is closed (RESUELTO)", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: {
          PK: "SUPPORT#ticket-1",
          SK: "METADATA",
          ticketId: "ticket-1",
          userId: "user-1",
          status: "RESUELTO",
          assignedModeratorId: "mod-1",
        },
      });

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "user-1", role: "CANDIDATO" },
        },
        body: JSON.stringify({
          ticketId: "ticket-1",
          text: "Mensaje tras cierre",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(403);
      expect(JSON.parse(res.body).error).toContain("solo lectura");
    });

    it("should return 403 if support ticket chatBlocked is true", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: {
          PK: "SUPPORT#ticket-2",
          SK: "METADATA",
          ticketId: "ticket-2",
          userId: "user-2",
          status: "EN_ATENCION",
          chatBlocked: true,
          assignedModeratorId: "mod-1",
        },
      });

      const event = {
        requestContext: {
          connectionId: "conn-1",
          authorizer: { principalId: "mod-1", role: "MODERADOR" },
        },
        body: JSON.stringify({
          ticketId: "ticket-2",
          text: "Mensaje bloqueado",
        }),
      } as any;

      const res = await sendMessage(event);
      expect(res.statusCode).toBe(403);
      expect(JSON.parse(res.body).error).toContain("bloqueada por moderación");
    });
  });
});
