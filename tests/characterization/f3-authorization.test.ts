import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

type FakeDynamo = import("../fakes/in-memory-dynamo").InMemoryDynamo;

const dynamoHolder = vi.hoisted(() => ({ fake: null as unknown as FakeDynamo }));

vi.mock("@aws-sdk/client-dynamodb", () => ({
  DynamoDBClient: class {},
}));

vi.mock("@aws-sdk/lib-dynamodb", async () => {
  const { createInMemoryLibDynamoMock } = await import("../fakes/in-memory-dynamo");
  const mod = createInMemoryLibDynamoMock();
  dynamoHolder.fake = mod.__fake;
  return mod;
});

// Never call external AI providers from tests.
vi.mock("../../src/utils/aiModeration", () => ({
  moderateTextWithAi: vi.fn().mockResolvedValue({
    safe: true,
    confidence: 1,
    flaggedCategories: [],
    reason: null,
  }),
  moderateImageWithAi: vi.fn().mockResolvedValue({
    safe: true,
    confidence: 1,
    flaggedCategories: [],
    reason: null,
  }),
  moderateDocumentWithAi: vi.fn().mockResolvedValue({
    safe: true,
    confidence: 1,
    flaggedCategories: [],
    reason: null,
  }),
}));

vi.mock("../../src/utils/s3ModerationHelper", () => ({
  moderateS3Media: vi.fn().mockResolvedValue({
    safe: true,
    confidence: 1,
    flaggedCategories: [],
    reason: null,
  }),
}));

import { createCatalogItem } from "../../src/handlers/catalog";
import { toggleLikeJob, deleteCommentJob } from "../../src/handlers/jobs/interactions";
import { createJob, getJobs } from "../../src/handlers/jobs/vacancies";
import { savePushSubscription } from "../../src/handlers/profile/notifications";
import {
  authAdmin,
  authCandidate,
  authOrganization,
  buildUserProfile,
  buildVacancy,
  makeApiEvent,
} from "../fixtures";

describe("F3 authorization hardening (production semantics)", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = "production";
    const fake = dynamoHolder.fake;
    fake.store.clear();
    fake.calls.length = 0;
    fake.seed([
      buildUserProfile({ id: "org-1", tipoUsuario: "ORGANIZACION" }),
      buildVacancy({ id: "job-1", empresaUuid: "org-1", estado: "Activa" }),
    ]);
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  describe("catalog writes", () => {
    it("rejects unauthenticated (401) and non-admin (403) callers", async () => {
      const body = { name: "React", category: "Habilidad" };
      const anon = await createCatalogItem(
        makeApiEvent({ method: "POST", path: "/catalog", body }) as never,
        {} as never,
        () => {},
      );
      expect(anon?.statusCode).toBe(401);

      const candidate = await createCatalogItem(
        makeApiEvent({
          method: "POST",
          path: "/catalog",
          body,
          auth: authCandidate("cand-1"),
        }) as never,
        {} as never,
        () => {},
      );
      expect(candidate?.statusCode).toBe(403);
    });

    it("allows ADMIN and persists the catalog item", async () => {
      const res = await createCatalogItem(
        makeApiEvent({
          method: "POST",
          path: "/catalog",
          body: { id: "skill-ts", name: "TypeScript", category: "Habilidad" },
          auth: authAdmin("admin-1"),
        }) as never,
        {} as never,
        () => {},
      );
      expect(res?.statusCode).toBe(201);
      expect(dynamoHolder.fake.get("CATALOG#skill-ts", "CATALOG")).toMatchObject({
        name: "TypeScript",
        category: "Habilidad",
      });
    });
  });

  describe("vacancies", () => {
    it("createJob requires authentication and organization role; ignores spoofed empresaUuid", async () => {
      const payload = { title: "Backend Engineer", descripcion: "Build APIs" };

      const anon = await createJob(
        makeApiEvent({ method: "POST", path: "/jobs", body: payload }) as never,
        {} as never,
        () => {},
      );
      expect(anon?.statusCode).toBe(401);

      const candidate = await createJob(
        makeApiEvent({
          method: "POST",
          path: "/jobs",
          body: payload,
          auth: authCandidate("cand-1"),
        }) as never,
        {} as never,
        () => {},
      );
      expect(candidate?.statusCode).toBe(403);

      const org = await createJob(
        makeApiEvent({
          method: "POST",
          path: "/jobs",
          body: { ...payload, empresaUuid: "victim-org", companyId: "victim-org" },
          auth: authOrganization("org-1"),
        }) as never,
        {} as never,
        () => {},
      );
      expect(org?.statusCode).toBe(201);
      const created = JSON.parse(String(org?.body));
      expect(created.empresaUuid).toBe("org-1");
      expect(dynamoHolder.fake.get(`VACANCY#${created.id}`, "METADATA")).toMatchObject({
        empresaUuid: "org-1",
        titulo: "Backend Engineer",
      });
    });

    it("getJobs only shows paused vacancies to the owning organization (not public callers passing companyId)", async () => {
      const fake = dynamoHolder.fake;
      fake.seed([buildVacancy({ id: "job-paused", empresaUuid: "org-1", estado: "PAUSADA" })]);

      const publicRes = await getJobs(
        makeApiEvent({
          path: "/jobs",
          query: { companyId: "org-1" },
        }) as never,
        {} as never,
        () => {},
      );
      expect(publicRes?.statusCode).toBe(200);
      expect(JSON.parse(String(publicRes?.body)).map((j: { id: string }) => j.id)).toEqual([
        "job-1",
      ]);

      const ownerRes = await getJobs(
        makeApiEvent({
          path: "/jobs",
          query: { companyId: "org-1" },
          auth: authOrganization("org-1"),
        }) as never,
        {} as never,
        () => {},
      );
      expect(ownerRes?.statusCode).toBe(200);
      expect(
        JSON.parse(String(ownerRes?.body))
          .map((j: { id: string }) => j.id)
          .sort(),
      ).toEqual(["job-1", "job-paused"]);
    });
  });

  describe("interactions identity & ownership", () => {
    it("toggleLikeJob rejects unauthenticated callers and derives identity from the token, ignoring body.userUuid", async () => {
      const anon = await toggleLikeJob(
        makeApiEvent({
          method: "POST",
          path: "/jobs/job-1/like",
          pathParameters: { id: "job-1" },
          body: { userUuid: "victim" },
        }) as never,
        {} as never,
        () => {},
      );
      expect(anon?.statusCode).toBe(401);

      dynamoHolder.fake.seed([{ PK: "VACANCY#job-1", SK: "METADATA", likesCount: 0 }]);
      const res = await toggleLikeJob(
        makeApiEvent({
          method: "POST",
          path: "/jobs/job-1/like",
          pathParameters: { id: "job-1" },
          body: { userUuid: "victim" },
          auth: authCandidate("cand-real"),
        }) as never,
        {} as never,
        () => {},
      );
      expect(res?.statusCode).toBe(200);
      expect(JSON.parse(String(res?.body)).userUuid).toBe("cand-real");
      expect(dynamoHolder.fake.get("VACANCY#job-1", "LIKE#cand-real")).toBeDefined();
      expect(dynamoHolder.fake.get("VACANCY#job-1", "LIKE#victim")).toBeUndefined();
    });

    it("deleteCommentJob only allows the comment author or moderators", async () => {
      const commentSk = "COMMENT#2026-01-01T00:00:00.000Z";
      dynamoHolder.fake.seed([
        { PK: "VACANCY#job-1", SK: "METADATA", commentsCount: 1 },
        {
          PK: "VACANCY#job-1",
          SK: commentSk,
          author: "owner@test",
          authorUuid: "owner-1",
          content: "Hola",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ]);

      const forbidden = await deleteCommentJob(
        makeApiEvent({
          method: "DELETE",
          path: "/jobs/job-1/comment/x",
          pathParameters: { id: "job-1", commentId: commentSk },
          auth: authCandidate("intruder"),
        }) as never,
        {} as never,
        () => {},
      );
      expect(forbidden?.statusCode).toBe(403);
      expect(dynamoHolder.fake.get("VACANCY#job-1", commentSk)).toBeDefined();

      const allowed = await deleteCommentJob(
        makeApiEvent({
          method: "DELETE",
          path: "/jobs/job-1/comment/x",
          pathParameters: { id: "job-1", commentId: commentSk },
          auth: authCandidate("owner-1"),
        }) as never,
        {} as never,
        () => {},
      );
      expect(allowed?.statusCode).toBe(200);
      expect(dynamoHolder.fake.get("VACANCY#job-1", commentSk)).toBeUndefined();
    });
  });

  describe("push subscriptions", () => {
    const body = {
      subscription: {
        endpoint: "https://push.test/sub/1",
        keys: { p256dh: "k", auth: "a" },
      },
    };

    it("rejects unauthenticated callers (401) and cross-user access (403)", async () => {
      const anon = await savePushSubscription(
        makeApiEvent({
          method: "POST",
          path: "/profile/user-123/push-subscriptions",
          pathParameters: { id: "user-123" },
          body,
        }) as never,
        {} as never,
        () => {},
      );
      expect(anon?.statusCode).toBe(401);

      const otherUser = await savePushSubscription(
        makeApiEvent({
          method: "POST",
          path: "/profile/user-123/push-subscriptions",
          pathParameters: { id: "user-123" },
          body,
          auth: authCandidate("other-user"),
        }) as never,
        {} as never,
        () => {},
      );
      expect(otherUser?.statusCode).toBe(403);
    });

    it("allows the owner to save their subscription", async () => {
      const res = await savePushSubscription(
        makeApiEvent({
          method: "POST",
          path: "/profile/user-123/push-subscriptions",
          pathParameters: { id: "user-123" },
          body,
          auth: authCandidate("user-123"),
        }) as never,
        {} as never,
        () => {},
      );
      expect(res?.statusCode).toBe(200);
      const saved = dynamoHolder.fake
        .all()
        .filter((item) => String(item.SK).startsWith("PUSH_SUB#"));
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({ PK: "USER#user-123" });
    });
  });
});
