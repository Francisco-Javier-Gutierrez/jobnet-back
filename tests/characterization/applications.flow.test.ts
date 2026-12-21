import { describe, it, expect, beforeEach, vi } from "vitest";

type FakeDynamo = import("../fakes/in-memory-dynamo").InMemoryDynamo;

const dynamoHolder = vi.hoisted(() => ({ fake: null as unknown as FakeDynamo }));
const mocks = vi.hoisted(() => ({
  sesSend: vi.fn().mockResolvedValue({}),
  createUserNotification: vi.fn(
    async (params: {
      userId: string;
      type?: string;
      title?: string;
      message?: string;
      url?: string;
      extra?: Record<string, unknown>;
    }) => {
      const now = new Date().toISOString();
      const id = "notif-1";
      dynamoHolder.fake.seed([
        {
          PK: `USER#${params.userId}`,
          SK: `NOTIFICATION#${now}#${id}`,
          id,
          type: params.type,
          title: params.title,
          message: params.message,
          url: params.url,
          createdAt: now,
          read: false,
          ...(params.extra ?? {}),
        },
      ]);
      return id;
    },
  ),
  sendPushToUser: vi.fn().mockResolvedValue({ sent: 0, failed: 0, removed: 0 }),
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
    send = mocks.sesSend;
  },
  SendEmailCommand: class {
    constructor(public params: unknown) {}
  },
}));

vi.mock("../../src/utils/webPushService", () => ({
  createUserNotification: mocks.createUserNotification,
  sendPushToUser: mocks.sendPushToUser,
  savePushSubscription: vi.fn(),
  removePushSubscription: vi.fn(),
  getAllPushSubscribers: vi.fn(),
  configureWebPush: vi.fn(),
  hashEndpoint: vi.fn(),
}));

import { applyToJob } from "../../src/modules/applications/presentation/application-apply.controller";
import { getJobApplicants } from "../../src/modules/applications/presentation/application-query.controller";
import { updateApplicationStatus } from "../../src/modules/applications/presentation/application-command.controller";
import {
  authCandidate,
  authOrganization,
  buildUserProfile,
  buildVacancy,
  makeApiEvent,
} from "../fixtures";

describe("characterization: application lifecycle (apply → list → update status)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const fake = dynamoHolder.fake;
    fake.store.clear();
    fake.calls.length = 0;
    fake.seed([
      buildVacancy({ id: "job-1", empresaUuid: "org-1", estado: "Activa" }),
      buildUserProfile({ id: "org-1", tipoUsuario: "ORGANIZACION", email: "org1@company.test" }),
      buildUserProfile({ id: "cand-1", tipoUsuario: "CANDIDATO", email: "cand1@candidate.test" }),
    ]);
  });

  it("applyToJob persists the application for the authenticated candidate and ignores body.candidateId", async () => {
    const res = await applyToJob(
      makeApiEvent({
        method: "POST",
        path: "/jobs/job-1/apply",
        pathParameters: { id: "job-1" },
        auth: authCandidate("cand-1"),
        body: { candidateId: "victim-cand", coverLetter: "Me interesa el puesto" },
      }) as never,
      {} as never,
      () => {},
    );

    expect(res?.statusCode).toBe(201);
    const body = JSON.parse(String(res?.body));
    expect(body.candidateId).toBe("cand-1");
    expect(body.jobId).toBe("job-1");
    expect(body.status).toBe("PENDIENTE");

    // Employer view + candidate view + initial chat message
    expect(dynamoHolder.fake.get("JOB#job-1", "APP#cand-1")).toMatchObject({
      candidateId: "cand-1",
      status: "PENDIENTE",
    });
    expect(dynamoHolder.fake.get("USER#cand-1", "APP#job-1")).toMatchObject({
      jobId: "job-1",
      status: "PENDIENTE",
    });
    const chatMessages = dynamoHolder.fake
      .all()
      .filter((item) => item.PK === "CHAT#job-1#cand-1" && String(item.SK).startsWith("MSG#"));
    expect(chatMessages).toHaveLength(1);
    expect(chatMessages[0]).toMatchObject({ senderId: "cand-1", text: "Me interesa el puesto" });
    // No application was created for the spoofed body.candidateId
    expect(dynamoHolder.fake.get("JOB#job-1", "APP#victim-cand")).toBeUndefined();
  });

  it("rejects a duplicate application with 409 Conflict", async () => {
    const event = makeApiEvent({
      method: "POST",
      path: "/jobs/job-1/apply",
      pathParameters: { id: "job-1" },
      auth: authCandidate("cand-1"),
      body: { coverLetter: "Primera" },
    }) as never;

    const first = await applyToJob(event, {} as never, () => {});
    expect(first?.statusCode).toBe(201);

    const second = await applyToJob(event, {} as never, () => {});
    expect(second?.statusCode).toBe(409);
    expect(JSON.parse(String(second?.body)).error).toContain("Ya postulaste");
  });

  it("lists applicants only for the owning organization (and moderators), never for candidates", async () => {
    await applyToJob(
      makeApiEvent({
        method: "POST",
        path: "/jobs/job-1/apply",
        pathParameters: { id: "job-1" },
        auth: authCandidate("cand-1"),
        body: { coverLetter: "Hola" },
      }) as never,
      {} as never,
      () => {},
    );

    const ownerRes = await getJobApplicants(
      makeApiEvent({
        path: "/jobs/job-1/applicants",
        pathParameters: { id: "job-1" },
        auth: authOrganization("org-1"),
      }) as never,
      {} as never,
      () => {},
    );
    expect(ownerRes?.statusCode).toBe(200);
    const applicants = JSON.parse(String(ownerRes?.body));
    expect(applicants).toHaveLength(1);
    expect(applicants[0]).toMatchObject({ candidateId: "cand-1", status: "PENDIENTE" });

    const otherOrg = await getJobApplicants(
      makeApiEvent({
        path: "/jobs/job-1/applicants",
        pathParameters: { id: "job-1" },
        auth: authOrganization("org-2"),
      }) as never,
      {} as never,
      () => {},
    );
    expect(otherOrg?.statusCode).toBe(403);

    const candidateRes = await getJobApplicants(
      makeApiEvent({
        path: "/jobs/job-1/applicants",
        pathParameters: { id: "job-1" },
        auth: authCandidate("cand-1"),
      }) as never,
      {} as never,
      () => {},
    );
    expect(candidateRes?.statusCode).toBe(403);
  });

  it("updateApplicationStatus enforces vacancy ownership and updates both application views", async () => {
    await applyToJob(
      makeApiEvent({
        method: "POST",
        path: "/jobs/job-1/apply",
        pathParameters: { id: "job-1" },
        auth: authCandidate("cand-1"),
        body: { coverLetter: "Hola" },
      }) as never,
      {} as never,
      () => {},
    );

    const forbidden = await updateApplicationStatus(
      makeApiEvent({
        method: "PUT",
        path: "/applications/job-1/cand-1/status",
        pathParameters: { jobId: "job-1", candidateId: "cand-1" },
        auth: authOrganization("org-2"),
        body: { status: "RECHAZADO", motivoRechazo: "Sin afinidad" },
      }) as never,
      {} as never,
      () => {},
    );
    expect(forbidden?.statusCode).toBe(403);

    const ok = await updateApplicationStatus(
      makeApiEvent({
        method: "PUT",
        path: "/applications/job-1/cand-1/status",
        pathParameters: { jobId: "job-1", candidateId: "cand-1" },
        auth: authOrganization("org-1"),
        body: { status: "RECHAZADO", motivoRechazo: "Sin afinidad" },
      }) as never,
      {} as never,
      () => {},
    );
    expect(ok?.statusCode).toBe(200);
    expect(dynamoHolder.fake.get("JOB#job-1", "APP#cand-1")).toMatchObject({
      status: "RECHAZADO",
      motivoRechazo: "Sin afinidad",
    });
    expect(dynamoHolder.fake.get("USER#cand-1", "APP#job-1")).toMatchObject({
      status: "RECHAZADO",
      motivoRechazo: "Sin afinidad",
    });
    // Notification persisted for the candidate
    const notifications = dynamoHolder.fake
      .all()
      .filter((item) => item.PK === "USER#cand-1" && String(item.SK).startsWith("NOTIFICATION#"));
    expect(notifications.length).toBeGreaterThan(0);
  });
});
