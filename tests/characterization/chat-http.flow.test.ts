import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

type FakeDynamo = import("../fakes/in-memory-dynamo").InMemoryDynamo;

const dynamoHolder = vi.hoisted(() => ({ fake: null as unknown as FakeDynamo }));
const apiGwSend = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const pushMocks = vi.hoisted(() => ({
  sendPushToUser: vi.fn().mockResolvedValue({ sent: 0, failed: 0, removed: 0 }),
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

vi.mock("@aws-sdk/client-apigatewaymanagementapi", () => ({
  ApiGatewayManagementApiClient: class {
    send = apiGwSend;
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

import { getChatMessages, sendChatMessageHttp } from "../../src/handlers/ws/chatHttp";
import {
  authCandidate,
  authOrganization,
  buildPost,
  buildVacancy,
  makeApiEvent,
} from "../fixtures";

describe("characterization: HTTP chat flow (1:1 job conversation)", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
    // Exercise production authorization semantics (no NODE_ENV=test bypasses).
    process.env.NODE_ENV = "production";
    const fake = dynamoHolder.fake;
    fake.store.clear();
    fake.calls.length = 0;
    fake.seed([
      buildVacancy({ id: "job-1", empresaUuid: "org-1" }),
      { PK: "VACANCY#job-1", SK: "APP#cand-1", status: "ENVIADO" },
      buildPost({ id: "unused" }),
    ]);
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  it("sendChatMessageHttp stores the message with the authenticated sender and notifies the counterpart", async () => {
    const res = await sendChatMessageHttp(
      makeApiEvent({
        method: "POST",
        path: "/chats/job-1/cand-1/messages",
        pathParameters: { jobId: "job-1", candidateId: "cand-1" },
        auth: authCandidate("cand-1"),
        body: { senderId: "spoofed-user", text: "Hola, me interesa", messageId: "msg-fixed-1" },
      }) as never,
      {} as never,
      () => {},
    );

    expect(res?.statusCode).toBe(200);
    const body = JSON.parse(String(res?.body));
    expect(body.success).toBe(true);
    expect(body.message).toMatchObject({
      messageId: "msg-fixed-1",
      senderId: "cand-1",
      text: "Hola, me interesa",
    });

    const stored = dynamoHolder.fake
      .all()
      .filter((item) => item.PK === "CHAT#job-1#cand-1" && String(item.SK).startsWith("MSG#"));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ senderId: "cand-1", text: "Hola, me interesa" });

    // Counterpart had no live WS connection -> offline notification persisted for the organization
    const notifications = dynamoHolder.fake
      .all()
      .filter((item) => item.PK === "USER#org-1" && String(item.SK).startsWith("NOTIFICATION#"));
    expect(notifications).toHaveLength(1);
    expect(pushMocks.createUserNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "org-1",
        type: "comment",
      }),
      expect.any(Object),
    );
  });

  it("rejects messages from users that are not participants of the conversation", async () => {
    const res = await sendChatMessageHttp(
      makeApiEvent({
        method: "POST",
        path: "/chats/job-1/cand-1/messages",
        pathParameters: { jobId: "job-1", candidateId: "cand-1" },
        auth: authOrganization("org-other"),
        body: { text: "Intruso" },
      }) as never,
      {} as never,
      () => {},
    );
    expect(res?.statusCode).toBe(403);
    expect(dynamoHolder.fake.all().filter((item) => item.PK === "CHAT#job-1#cand-1")).toHaveLength(
      0,
    );
  });

  it("getChatMessages allows candidate and owning organization, and rejects unrelated users", async () => {
    await sendChatMessageHttp(
      makeApiEvent({
        method: "POST",
        path: "/chats/job-1/cand-1/messages",
        pathParameters: { jobId: "job-1", candidateId: "cand-1" },
        auth: authCandidate("cand-1"),
        body: { text: "Mensaje 1" },
      }) as never,
      {} as never,
      () => {},
    );

    const candidateView = await getChatMessages(
      makeApiEvent({
        path: "/chats/job-1/cand-1/messages",
        pathParameters: { jobId: "job-1", candidateId: "cand-1" },
        auth: authCandidate("cand-1"),
      }) as never,
      {} as never,
      () => {},
    );
    expect(candidateView?.statusCode).toBe(200);
    expect(JSON.parse(String(candidateView?.body))).toHaveLength(1);

    const ownerView = await getChatMessages(
      makeApiEvent({
        path: "/chats/job-1/cand-1/messages",
        pathParameters: { jobId: "job-1", candidateId: "cand-1" },
        auth: authOrganization("org-1"),
      }) as never,
      {} as never,
      () => {},
    );
    expect(ownerView?.statusCode).toBe(200);

    const intruderView = await getChatMessages(
      makeApiEvent({
        path: "/chats/job-1/cand-1/messages",
        pathParameters: { jobId: "job-1", candidateId: "cand-1" },
        auth: authCandidate("cand-2"),
      }) as never,
      {} as never,
      () => {},
    );
    expect(intruderView?.statusCode).toBe(403);

    const anon = await getChatMessages(
      makeApiEvent({
        path: "/chats/job-1/cand-1/messages",
        pathParameters: { jobId: "job-1", candidateId: "cand-1" },
      }) as never,
      {} as never,
      () => {},
    );
    expect(anon?.statusCode).toBe(401);
  });
});
