import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockDynamoSend, mockCreateUserNotification, mockGetAllPushSubscribers, mockSaveAuditLog } =
  vi.hoisted(() => ({
    mockDynamoSend: vi.fn(),
    mockCreateUserNotification: vi.fn(),
    mockGetAllPushSubscribers: vi.fn(),
    mockSaveAuditLog: vi.fn(),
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
  TransactWriteCommand: class {
    constructor(public params: any) {}
  },
  UpdateCommand: class {
    constructor(public params: any) {}
  },
}));

vi.mock("../../utils/webPushService", () => ({
  createUserNotification: mockCreateUserNotification,
  getAllPushSubscribers: mockGetAllPushSubscribers,
}));

vi.mock("../moderator/common", () => ({
  saveAuditLog: mockSaveAuditLog,
}));

import {
  getTermsVersion,
  getTermsHistory,
  updateTermsAndBroadcast,
  syncPublishedTerms,
  processPendingTermsBroadcasts,
  compareSemver,
  DEFAULT_TERMS,
} from "./terms";

describe("Admin Terms & Conditions Handler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("getTermsVersion", () => {
    it("should return DEFAULT_TERMS when no item exists in DynamoDB", async () => {
      mockDynamoSend.mockResolvedValueOnce({});

      const res = await getTermsVersion({} as any, {} as any, () => {});
      expect(res.statusCode).toBe(200);

      const body = JSON.parse(res.body);
      expect(body.version).toBe(DEFAULT_TERMS.version);
      expect(body.title).toBe(DEFAULT_TERMS.title);
    });

    it("should return the stored terms version when present", async () => {
      const stored = {
        PK: "CONFIG#TERMS",
        SK: "CURRENT",
        version: "1.2.0",
        title: "Términos Actualizados",
        summary: "Políticas de mediación y privacidad reforzadas.",
        effectiveDate: "2026-11-09",
      };
      mockDynamoSend.mockResolvedValueOnce({ Item: stored });

      const res = await getTermsVersion({} as any, {} as any, () => {});
      expect(res.statusCode).toBe(200);

      const body = JSON.parse(res.body);
      expect(body.version).toBe("1.2.0");
      expect(body.summary).toContain("mediación");
    });

    it("should return 500 on database error", async () => {
      mockDynamoSend.mockRejectedValueOnce(new Error("DynamoDB error"));

      const res = await getTermsVersion({} as any, {} as any, () => {});
      expect(res.statusCode).toBe(500);
      expect(JSON.parse(res.body).error).toBe("Error interno del servidor");
    });
  });

  describe("getTermsHistory", () => {
    it("should return 403 when non-admin requests history", async () => {
      const event = {
        headers: { "x-user-role": "CANDIDATO" },
      } as any;

      const res = await getTermsHistory(event, {} as any, () => {});
      expect(res.statusCode).toBe(403);
    });

    it("should return history list when admin requests it", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Items: [
          { version: "1.1.0", effectiveDate: "2026-11-09" },
          { version: "1.0.0", effectiveDate: "2026-08-13" },
        ],
      });

      const event = {
        headers: { "x-user-role": "ADMIN" },
      } as any;

      const res = await getTermsHistory(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);

      const body = JSON.parse(res.body);
      expect(body.total).toBe(2);
      expect(body.history[0].version).toBe("1.1.0");
    });

    it("should return 500 on database error", async () => {
      mockDynamoSend.mockRejectedValueOnce(new Error("History fetch error"));

      const event = {
        headers: { "x-user-role": "ADMIN" },
      } as any;

      const res = await getTermsHistory(event, {} as any, () => {});
      expect(res.statusCode).toBe(500);
    });
  });

  describe("updateTermsAndBroadcast", () => {
    it("should return 403 when non-admin attempts to update", async () => {
      const event = {
        headers: { "x-user-role": "MODERATOR" },
        body: JSON.stringify({ version: "2.0.0", summary: "Test", effectiveDate: "2026-11-09" }),
      } as any;

      const res = await updateTermsAndBroadcast(event, {} as any, () => {});
      expect(res.statusCode).toBe(403);
    });

    it("should return 400 when request body is invalid", async () => {
      const event = {
        headers: { "x-user-role": "ADMIN" },
        body: JSON.stringify({ version: "" }),
      } as any;

      const res = await updateTermsAndBroadcast(event, {} as any, () => {});
      expect(res.statusCode).toBe(400);
    });

    it("should update terms and enqueue the asynchronous notification broadcast", async () => {
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // Get CURRENT
      mockDynamoSend.mockResolvedValueOnce({}); // TransactWrite CURRENT + VERSION + BROADCAST
      mockSaveAuditLog.mockResolvedValueOnce({});

      const event = {
        headers: { "x-user-role": "ADMIN", "x-user-id": "admin-1" },
        body: JSON.stringify({
          version: "1.2.0",
          title: "Términos y Condiciones 2026",
          summary: "Actualización de cláusula de mediación y protección de datos.",
          effectiveDate: "2026-11-09",
          notifyUsers: true,
        }),
      } as any;

      const res = await updateTermsAndBroadcast(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);

      const body = JSON.parse(res.body);
      expect(body.success).toBe(true);
      expect(body.version).toBe("1.2.0");
      expect(body.notifiedCount).toBe(0);
      expect(body.queued).toBe(true);

      const transaction = mockDynamoSend.mock.calls[1][0].params;
      expect(transaction.TransactItems).toHaveLength(3);
      expect(transaction.TransactItems[2].Put.Item).toEqual(
        expect.objectContaining({
          PK: "TERMS_BROADCAST#1.2.0",
          status: "PENDING",
          version: "1.2.0",
        }),
      );
      expect(mockCreateUserNotification).not.toHaveBeenCalled();
      expect(mockSaveAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "ACTUALIZACION_TERMINOS_Y_CONDICIONES",
        }),
      );
    });

    it("should update terms without broadcasting when notifyUsers is false", async () => {
      mockDynamoSend.mockResolvedValueOnce({ Item: null }); // Get CURRENT
      mockDynamoSend.mockResolvedValueOnce({}); // TransactWrite CURRENT + VERSION
      mockSaveAuditLog.mockResolvedValueOnce({});

      const event = {
        headers: { "x-user-role": "ADMIN", "x-user-id": "admin-1" },
        body: JSON.stringify({
          version: "1.1.0",
          summary: "Corrección menor de sintaxis",
          effectiveDate: "2026-11-09",
          notifyUsers: false,
        }),
      } as any;

      const res = await updateTermsAndBroadcast(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);

      const body = JSON.parse(res.body);
      expect(body.notifiedCount).toBe(0);
      expect(body.queued).toBe(false);
      expect(mockDynamoSend.mock.calls[1][0].params.TransactItems).toHaveLength(2);
      expect(mockCreateUserNotification).not.toHaveBeenCalled();
    });

    it("should reject publishing a version that is not newer than the current one", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "CONFIG#TERMS", SK: "CURRENT", version: "2.0.0" },
      });
      const event = {
        headers: { "x-user-role": "ADMIN" },
        body: JSON.stringify({
          version: "1.2.0",
          summary: "Intento de downgrade",
          effectiveDate: "2026-11-09",
          notifyUsers: false,
        }),
      } as any;
      const res = await updateTermsAndBroadcast(event, {} as any, () => {});
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body).code).toBe("TERMS_VERSION_CONFLICT");
      expect(mockDynamoSend).toHaveBeenCalledTimes(1);
    });

    it("should return 500 on database error during put", async () => {
      mockDynamoSend.mockRejectedValueOnce(new Error("Dynamo write error"));

      const event = {
        headers: { "x-user-role": "ADMIN" },
        body: JSON.stringify({
          version: "1.1.0",
          summary: "Actualización de prueba",
          effectiveDate: "2026-11-09",
        }),
      } as any;

      const res = await updateTermsAndBroadcast(event, {} as any, () => {});
      expect(res.statusCode).toBe(500);
      expect(JSON.parse(res.body).error).toBe("Error interno del servidor");
    });
  });

  describe("syncPublishedTerms & compareSemver", () => {
    it("should compare semantic versions accurately", () => {
      expect(compareSemver("1.1.0", "1.0.0")).toBe(1);
      expect(compareSemver("1.0.0", "1.1.0")).toBe(-1);
      expect(compareSemver("1.1.0", "1.1.0")).toBe(0);
    });

    it("should skip publishing when DynamoDB already has current or newer version", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: "CONFIG#TERMS", SK: "CURRENT", version: DEFAULT_TERMS.version },
      });

      const res = await syncPublishedTerms();
      expect(res).toEqual({
        synced: false,
        alreadyUpToDate: true,
        version: DEFAULT_TERMS.version,
        notifiedCount: 0,
        queued: false,
      });
      expect(mockCreateUserNotification).not.toHaveBeenCalled();
    });

    it("should auto-publish and enqueue the asynchronous broadcast when newer", async () => {
      mockDynamoSend
        .mockResolvedValueOnce({
          Item: { PK: "CONFIG#TERMS", SK: "CURRENT", version: "1.0.0" },
        })
        .mockResolvedValueOnce({ Items: [{ version: "1.0.0" }] }) // VERSION history check
        .mockResolvedValueOnce({}); // TransactWrite CURRENT + VERSION + BROADCAST
      mockSaveAuditLog.mockResolvedValueOnce({});

      const res = await syncPublishedTerms();
      expect(res).toEqual({
        synced: true,
        alreadyUpToDate: false,
        version: DEFAULT_TERMS.version,
        notifiedCount: 0,
        queued: true,
      });
      expect(mockCreateUserNotification).not.toHaveBeenCalled();
      expect(mockSaveAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          executorId: "SYSTEM_AUTO_DEPLOY",
          action: "ACTUALIZACION_TERMINOS_Y_CONDICIONES",
        }),
      );
    });
  });

  describe("processPendingTermsBroadcasts", () => {
    const pendingJob = {
      PK: "TERMS_BROADCAST#1.2.0",
      SK: "METADATA",
      version: "1.2.0",
      summary: "Nueva versión",
      effectiveDate: "2026-12-01",
      status: "PENDING",
      notifiedCount: 0,
    };

    it("claims a pending job, notifies all profile users and marks it completed", async () => {
      mockDynamoSend
        .mockResolvedValueOnce({ Items: [pendingJob] }) // GSI1 jobs
        .mockResolvedValueOnce({}) // claim Update
        .mockResolvedValueOnce({
          Item: { ...pendingJob, status: "PROCESSING" },
        }) // fresh job Get
        .mockResolvedValueOnce({ Items: [{ PK: "USER#u-1" }, { PK: "USER#u-2" }] }) // profiles page
        .mockResolvedValueOnce({}); // complete Update
      mockCreateUserNotification.mockResolvedValue("notif-1");

      const result = await processPendingTermsBroadcasts();

      expect(result).toEqual({ processedJobs: 1, notifiedCount: 2, pending: false });
      expect(mockCreateUserNotification).toHaveBeenCalledTimes(2);
      expect(mockCreateUserNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "u-1",
          type: "TERMS_UPDATE",
          extra: { version: "1.2.0", effectiveDate: "2026-12-01" },
        }),
      );
      const completion = mockDynamoSend.mock.calls[4][0].params;
      expect(completion.UpdateExpression).toContain("#status = :status");
      expect(completion.ExpressionAttributeValues[":status"]).toBe("COMPLETED");
      expect(completion.ExpressionAttributeValues[":count"]).toBe(2);
    });

    it("persists the cursor between pages and resumes from it", async () => {
      const cursor = { PK: "USER#u-1", SK: "PROFILE", GSI1PK: "PROFILE", GSI1SK: "u-1" };
      mockDynamoSend
        .mockResolvedValueOnce({ Items: [pendingJob] })
        .mockResolvedValueOnce({}) // claim
        .mockResolvedValueOnce({ Item: { ...pendingJob, status: "PROCESSING" } }) // fresh Get
        .mockResolvedValueOnce({ Items: [{ PK: "USER#u-1" }], LastEvaluatedKey: cursor })
        .mockResolvedValueOnce({}) // save cursor
        .mockResolvedValueOnce({ Items: [{ PK: "USER#u-2" }] })
        .mockResolvedValueOnce({}); // complete
      mockCreateUserNotification.mockResolvedValue("notif-1");

      const result = await processPendingTermsBroadcasts();

      expect(result).toEqual({ processedJobs: 1, notifiedCount: 2, pending: false });
      const cursorUpdate = mockDynamoSend.mock.calls[4][0].params;
      expect(cursorUpdate.ExpressionAttributeValues[":cursor"]).toBe(JSON.stringify(cursor));
      const secondPageQuery = mockDynamoSend.mock.calls[5][0].params;
      expect(secondPageQuery.ExclusiveStartKey).toEqual(cursor);
    });

    it("skips a job whose lease is held by another worker", async () => {
      const conditionalError = Object.assign(new Error("conditional"), {
        name: "ConditionalCheckFailedException",
      });
      mockDynamoSend
        .mockResolvedValueOnce({ Items: [pendingJob] })
        .mockRejectedValueOnce(conditionalError);

      const result = await processPendingTermsBroadcasts();

      expect(result).toEqual({ processedJobs: 0, notifiedCount: 0, pending: false });
      expect(mockCreateUserNotification).not.toHaveBeenCalled();
    });

    it("ignores completed jobs and reports pending work when the time budget is exhausted", async () => {
      mockDynamoSend.mockResolvedValueOnce({
        Items: [{ ...pendingJob, status: "COMPLETED" }],
      });
      const completed = await processPendingTermsBroadcasts();
      expect(completed).toEqual({ processedJobs: 0, notifiedCount: 0, pending: false });

      mockDynamoSend.mockResolvedValueOnce({ Items: [pendingJob] });
      const exhausted = await processPendingTermsBroadcasts({ timeBudgetMs: 0 });
      expect(exhausted).toEqual({ processedJobs: 0, notifiedCount: 0, pending: true });
      expect(mockCreateUserNotification).not.toHaveBeenCalled();
    });
  });
});
