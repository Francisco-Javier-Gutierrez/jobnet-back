import { describe, it, expect, beforeEach } from "vitest";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { createInMemoryDynamo } from "../fakes/in-memory-dynamo";
import type { InMemoryDynamo } from "../fakes/in-memory-dynamo";
import { ApplicationRepository } from "../../src/modules/applications/infrastructure/application.repository";
import { CooldownRepository } from "../../src/modules/applications/infrastructure/cooldown.repository";
import type { Application } from "../../src/modules/applications/domain/application";
import { PostRepository } from "../../src/modules/social/infrastructure/post.repository";
import { InteractionRepository } from "../../src/modules/social/infrastructure/interaction.repository";
import { InteractionTargetType } from "../../src/modules/social/domain/social";
import type { Post } from "../../src/modules/social/domain/social";
import { fromPostItem } from "../../src/modules/social/infrastructure/post.mapper";

const TABLE = "TestTable";
const depsFor = (fake: InMemoryDynamo) => ({
  client: fake as unknown as DynamoDBDocumentClient,
  tableName: TABLE,
});

const sampleApplication = (overrides: Partial<Application> = {}): Application => ({
  jobId: "job-1",
  candidateId: "cand-1",
  status: "PENDIENTE",
  coverLetter: "Me interesa",
  cvUrl: "https://cdn.test/cv.pdf",
  screeningAnswers: [{ pregunta: "Q1", respuesta: "A1" }],
  appliedAt: "2026-01-02T00:00:00.000Z",
  ...overrides,
});

describe("applications: ApplicationRepository", () => {
  let fake: InMemoryDynamo;
  let repo: ApplicationRepository;

  beforeEach(() => {
    fake = createInMemoryDynamo();
    repo = new ApplicationRepository(depsFor(fake));
  });

  it("creates canonical employer view + candidate mirror and rejects duplicates (409 semantics)", async () => {
    await repo.createApplication(sampleApplication());

    const primaryRaw = fake.get("VACANCY#job-1", "APP#cand-1");
    expect(primaryRaw).toMatchObject({
      jobId: "job-1",
      candidateId: "cand-1",
      status: "PENDIENTE",
      coverLetter: "Me interesa",
      screeningAnswers: [{ pregunta: "Q1", respuesta: "A1" }],
    });
    const candidateRaw = fake.get("USER#cand-1", "APP#job-1");
    expect(candidateRaw).toMatchObject({ jobId: "job-1", candidateId: "cand-1" });

    await expect(repo.createApplication(sampleApplication())).rejects.toMatchObject({
      name: "ConditionalCheckFailedException",
    });

    const loaded = await repo.getByJobAndCandidate("job-1", "cand-1");
    expect(loaded).toMatchObject({
      jobId: "job-1",
      candidateId: "cand-1",
      status: "PENDIENTE",
      coverLetter: "Me interesa",
    });
    expect(await repo.getCandidateView("cand-1", "job-1")).toMatchObject({ jobId: "job-1" });
  });

  it("reads legacy JOB# applications and lists by candidate", async () => {
    fake.seed([
      {
        PK: "JOB#old-job",
        SK: "APP#cand-2",
        jobId: "old-job",
        candidateId: "cand-2",
        status: "EN_CONTACTO",
        motivoRechazo: "legacy reason",
        fechaPostulacion: "2025-12-01T00:00:00.000Z",
      },
      {
        PK: "USER#cand-2",
        SK: "APP#old-job",
        jobId: "old-job",
        candidateId: "cand-2",
        status: "EN_CONTACTO",
        appliedAt: "2025-12-01T00:00:00.000Z",
      },
    ]);

    const legacy = await repo.getByJobAndCandidate("old-job", "cand-2");
    expect(legacy).toMatchObject({
      jobId: "old-job",
      status: "EN_CONTACTO",
      rejectionReason: "legacy reason",
      appliedAt: "2025-12-01T00:00:00.000Z",
    });
    expect(await repo.listByJob("old-job")).toHaveLength(1);
    expect((await repo.listByCandidate("cand-2")).map((a) => a.jobId)).toEqual(["old-job"]);
  });

  it("updates employer view + candidate mirror and returns null for missing applications", async () => {
    await repo.createApplication(sampleApplication());
    const updated = await repo.updateStatus("job-1", "cand-1", {
      status: "RECHAZADO",
      updatedAt: "2026-01-05T00:00:00.000Z",
      rejectionReason: "Sin afinidad",
    });
    expect(updated).toMatchObject({
      status: "RECHAZADO",
      rejectionReason: "Sin afinidad",
      updatedAt: "2026-01-05T00:00:00.000Z",
    });
    expect(fake.get("VACANCY#job-1", "APP#cand-1")).toMatchObject({
      status: "RECHAZADO",
      rejectionReason: "Sin afinidad",
    });
    expect(fake.get("USER#cand-1", "APP#job-1")).toMatchObject({
      status: "RECHAZADO",
      rejectionReason: "Sin afinidad",
    });
    expect(
      await repo.updateStatus("missing", "cand-1", { status: "RECHAZADO", updatedAt: "x" }),
    ).toBeNull();
  });

  it("putLegacyMirror writes a legacy JOB# copy for backfills", async () => {
    await repo.putLegacyMirror(sampleApplication());
    expect(fake.get("JOB#job-1", "APP#cand-1")).toMatchObject({
      jobId: "job-1",
      candidateId: "cand-1",
      status: "PENDIENTE",
    });
  });
});

describe("applications: CooldownRepository", () => {
  let fake: InMemoryDynamo;
  let repo: CooldownRepository;

  beforeEach(() => {
    fake = createInMemoryDynamo();
    repo = new CooldownRepository(depsFor(fake));
  });

  it("sets, checks and deletes job/user cooldowns with TTL semantics", async () => {
    expect(await repo.checkJobCooldown("job-1")).toMatchObject({ isBlocked: false });

    const set = await repo.setJobCooldown("job-1", {
      userId: "org-1",
      companyId: "org-1",
      cooldownSeconds: 3600,
    });
    expect(set.isBlocked).toBe(true);
    expect(set.remainingSeconds).toBe(3600);
    expect(fake.get("VACANCY#job-1", "AI_COOLDOWN")).toMatchObject({
      action: "ATS_CANDIDATE_RANKING",
      userId: "org-1",
      companyId: "org-1",
    });

    const check = await repo.checkJobCooldown("job-1");
    expect(check.isBlocked).toBe(true);
    expect(check.remainingSeconds).toBeGreaterThan(0);
    expect(check.remainingMs).toBe(check.remainingSeconds * 1000);
    expect(check.expiresAt).toBeDefined();

    await repo.deleteJobCooldown("job-1");
    expect(await repo.checkJobCooldown("job-1")).toMatchObject({ isBlocked: false });

    // Expired TTL is treated as not blocked even before DynamoDB sweeps it
    const past = Math.floor(Date.now() / 1000) - 10;
    fake.seed([
      {
        PK: "USER#u-expired",
        SK: "AI_COOLDOWN",
        ttl: past,
        action: "AI_CANDIDATE_RANKING",
        createdAt: "2025-01-01T00:00:00.000Z",
        expiresAt: "2025-01-01T00:00:00.000Z",
      },
    ]);
    expect(await repo.checkUserCooldown("u-expired")).toMatchObject({ isBlocked: false });

    const userSet = await repo.setUserCooldown("u-1", { cooldownSeconds: 60 });
    expect(userSet.isBlocked).toBe(true);
    expect(await repo.checkUserCooldown("u-1")).toMatchObject({ isBlocked: true });
    await repo.deleteUserCooldown("u-1");
    expect(await repo.checkUserCooldown("u-1")).toMatchObject({ isBlocked: false });
    expect(await repo.checkUserCooldown("")).toMatchObject({ isBlocked: false });
  });
});

describe("social: PostRepository & InteractionRepository", () => {
  let fake: InMemoryDynamo;
  let posts: PostRepository;
  let interactions: InteractionRepository;

  const samplePost = (overrides: Partial<Post> = {}): Post => ({
    id: "post-1",
    author: "Ana",
    authorUuid: "u-1",
    role: "Candidato",
    authorAvatar: "https://cdn.test/avatar.png",
    content: "Hello JobNet",
    media: "https://cdn.test/img.png",
    createdAt: "2026-01-02T00:00:00.000Z",
    counters: { likes: 2, bookmarks: 1, comments: 3, shares: 4 },
    ...overrides,
  });

  beforeEach(() => {
    fake = createInMemoryDynamo();
    posts = new PostRepository(depsFor(fake));
    interactions = new InteractionRepository(depsFor(fake));
  });

  it("maps legacy posts and persists canonical posts with GSI1", async () => {
    expect(
      fromPostItem({
        PK: "POST#legacy",
        SK: "METADATA",
        author: "Luis",
        authorUuid: "u-9",
        fotoPerfil: "https://cdn.test/p.png",
        content: "Legacy content",
        createdAt: "2025-01-01T00:00:00.000Z",
        likesCount: 1,
        bookmarksCount: 2,
        commentsCount: 3,
        sharesCount: 4,
      }),
    ).toMatchObject({
      id: "legacy",
      authorAvatar: "https://cdn.test/p.png",
      counters: { likes: 1, bookmarks: 2, comments: 3, shares: 4 },
    });

    await posts.save(samplePost());
    expect(fake.get("POST#post-1", "METADATA")).toMatchObject({
      GSI1PK: "POSTS#u-1",
      GSI1SK: "POST#post-1",
      content: "Hello JobNet",
    });
    expect(await posts.getById("post-1")).toMatchObject({ id: "post-1", author: "Ana" });

    const updated = await posts.updateFields("post-1", { content: "Updated" });
    expect(updated?.content).toBe("Updated");

    await posts.save(samplePost({ id: "post-2", createdAt: "2026-01-03T00:00:00.000Z" }));
    const byAuthor = await posts.listByAuthor("u-1");
    expect(byAuthor.map((p) => p.id).sort()).toEqual(["post-1", "post-2"]);

    await posts.deleteById("post-2");
    expect(await posts.getById("post-2")).toBeNull();
  });

  it("handles generic interactions for POST and VACANCY targets", async () => {
    for (const targetType of [InteractionTargetType.POST, InteractionTargetType.VACANCY]) {
      const targetId = targetType === InteractionTargetType.POST ? "post-1" : "job-1";
      expect(await interactions.hasLike(targetType, targetId, "u-1")).toBe(false);

      await interactions.addLike(targetType, targetId, "u-1", "2026-01-01T00:00:00.000Z");
      expect(await interactions.hasLike(targetType, targetId, "u-1")).toBe(true);

      await interactions.addBookmark(targetType, targetId, "u-2", "2026-01-02T00:00:00.000Z");
      expect(await interactions.hasBookmark(targetType, targetId, "u-2")).toBe(true);

      await interactions.addComment({
        id: "comment-1",
        targetType,
        targetId,
        author: "Ana",
        content: "Great",
        createdAt: "2026-01-03T00:00:00.000Z",
        isDeleted: false,
      });

      const state = await interactions.listTargetInteractions(targetType, targetId);
      expect(state.likes).toEqual(["u-1"]);
      expect(state.bookmarks).toEqual(["u-2"]);
      expect(state.comments).toHaveLength(1);
      expect(state.comments[0]).toMatchObject({
        author: "Ana",
        content: "Great",
        isDeleted: false,
        targetType,
      });

      await interactions.softDeleteComment(targetType, targetId, state.comments[0].id);
      const afterDelete = await interactions.listTargetInteractions(targetType, targetId);
      expect(afterDelete.comments[0]).toMatchObject({
        content: "Comentario no disponible",
        isDeleted: true,
      });

      await interactions.removeLike(targetType, targetId, "u-1");
      await interactions.removeBookmark(targetType, targetId, "u-2");
      expect(await interactions.hasLike(targetType, targetId, "u-1")).toBe(false);
      expect(await interactions.hasBookmark(targetType, targetId, "u-2")).toBe(false);
    }
  });
});
