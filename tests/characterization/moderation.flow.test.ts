import { describe, it, expect, beforeEach, vi } from "vitest";

type FakeDynamo = import("../fakes/in-memory-dynamo").InMemoryDynamo;

const dynamoHolder = vi.hoisted(() => ({ fake: null as unknown as FakeDynamo }));
const pushMocks = vi.hoisted(() => ({
  sendPushToUser: vi.fn().mockResolvedValue({ sent: 0, failed: 0, removed: 0 }),
  createUserNotification: vi.fn().mockResolvedValue("notif-1"),
}));

vi.mock("@aws-sdk/client-dynamodb", () => ({
  DynamoDBClient: class {},
}));

vi.mock("@aws-sdk/lib-dynamodb", async () => {
  const { createInMemoryLibDynamoMock } = await import("../fakes/in-memory-dynamo");
  const mod = createInMemoryLibDynamoMock();
  dynamoHolder.fake = mod.__fake;
  return mod;
});

vi.mock("@aws-sdk/client-ses", () => ({
  SESClient: class {
    send = vi.fn().mockResolvedValue({});
  },
  SendEmailCommand: class {
    constructor(public params: unknown) {}
  },
}));

vi.mock("@aws-sdk/client-apigatewaymanagementapi", () => ({
  ApiGatewayManagementApiClient: class {
    send = vi.fn().mockResolvedValue({});
  },
  PostToConnectionCommand: class {
    constructor(public params: unknown) {}
  },
}));

vi.mock("../../src/utils/webPushService", () => ({
  sendPushToUser: pushMocks.sendPushToUser,
  createUserNotification: pushMocks.createUserNotification,
  savePushSubscription: vi.fn(),
  removePushSubscription: vi.fn(),
  getAllPushSubscribers: vi.fn(),
  configureWebPush: vi.fn(),
  hashEndpoint: vi.fn(),
}));

import {
  createIncident,
  getIncidents,
  resolveIncident,
} from "../../src/handlers/moderator/incidents";
import {
  authCandidate,
  authModerator,
  buildIncident,
  buildVacancy,
  makeApiEvent,
} from "../fixtures";

describe("characterization: moderation incidents flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const fake = dynamoHolder.fake;
    fake.store.clear();
    fake.calls.length = 0;
    fake.seed([buildVacancy({ id: "job-1", empresaUuid: "org-1" })]);
  });

  it("createIncident persists a report as PENDIENTE with the authenticated reporter", async () => {
    // First scan = existing reports for this job within 12h (none)
    dynamoHolder.fake.queueScan([]);

    const res = await createIncident(
      makeApiEvent({
        method: "POST",
        path: "/moderator/incidents",
        auth: authCandidate("cand-1"),
        body: {
          jobId: "job-1",
          targetType: "VACANTE",
          targetId: "job-1",
          targetTitle: "Backend Engineer",
          companyId: "org-1",
          companyName: "Acme Corp",
          reason: "La vacante solicita un depósito de dinero",
          infraccion: "fraude",
          reporterId: "spoofed-reporter",
        },
      }) as never,
      {} as never,
      () => {},
    );

    expect(res?.statusCode).toBe(201);
    const body = JSON.parse(String(res?.body));
    expect(body.success).toBe(true);
    expect(body.estatus).toBe("PENDIENTE");

    const stored = dynamoHolder.fake
      .all()
      .filter((item) => String(item.PK).startsWith("INCIDENT#"));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      estatus: "PENDIENTE",
      reason: "La vacante solicita un depósito de dinero",
      reporterId: "cand-1",
      companyId: "org-1",
    });
  });

  it("getIncidents returns incidents for moderators (scan result mapping and sort)", async () => {
    dynamoHolder.fake.queueScan([
      buildIncident({ id: "inc-old", fechaCreacion: "2026-01-01T00:00:00.000Z" }),
      buildIncident({ id: "inc-new", fechaCreacion: "2026-01-05T00:00:00.000Z" }),
    ]);

    const res = await getIncidents(
      makeApiEvent({ path: "/moderator/incidents", auth: authModerator() }) as never,
      {} as never,
      () => {},
    );
    expect(res?.statusCode).toBe(200);
    const list = JSON.parse(String(res?.body));
    expect(list).toHaveLength(2);
    expect(list[0].id).toBe("inc-new");
    expect(list[1].id).toBe("inc-old");
    expect(list[0]).toMatchObject({ targetType: "VACANTE", estatus: "PENDIENTE" });
  });

  it("resolveIncident rejects non-privileged callers (403) and validates action (400)", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const forbidden = await resolveIncident(
        makeApiEvent({
          method: "POST",
          path: "/moderator/incidents/inc-1/resolve",
          pathParameters: { incidentId: "inc-1" },
          auth: authCandidate("cand-1"),
          body: { action: "approve" },
        }) as never,
        {} as never,
        () => {},
      );
      expect(forbidden?.statusCode).toBe(403);

      const badAction = await resolveIncident(
        makeApiEvent({
          method: "POST",
          path: "/moderator/incidents/inc-1/resolve",
          pathParameters: { incidentId: "inc-1" },
          auth: authModerator(),
          body: { action: "delete-everything" },
        }) as never,
        {} as never,
        () => {},
      );
      expect(badAction?.statusCode).toBe(400);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });
});
