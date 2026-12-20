import { describe, it, expect, beforeEach } from "vitest";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { createInMemoryDynamo } from "../fakes/in-memory-dynamo";
import type { InMemoryDynamo } from "../fakes/in-memory-dynamo";
import { NotificationRepository } from "../../src/modules/notifications/infrastructure/notification.repository";
import { fromNotificationItem } from "../../src/modules/notifications/infrastructure/notification.mapper";
import { PushSubscriptionRepository } from "../../src/modules/notifications/infrastructure/push-subscription.repository";
import { CatalogRepository } from "../../src/modules/catalog/infrastructure/catalog.repository";
import { IncidentRepository } from "../../src/modules/moderation/infrastructure/incident.repository";
import {
  AuditRepository,
  BlockedDomainRepository,
  SuspensionRepository,
  VerificationRepository,
} from "../../src/modules/moderation/infrastructure/governance.repository";
import { IncidentStatus } from "../../src/modules/moderation/domain/moderation";
import type { Incident } from "../../src/modules/moderation/domain/moderation";
import { ChatRepository } from "../../src/modules/messaging/infrastructure/chat.repository";
import { SupportRepository } from "../../src/modules/messaging/infrastructure/support.repository";
import { WsConnectionRepository } from "../../src/modules/messaging/infrastructure/ws-connection.repository";
import { TermsRepository } from "../../src/modules/admin/infrastructure/terms.repository";

const TABLE = "TestTable";
const depsFor = (fake: InMemoryDynamo) => ({
  client: fake as unknown as DynamoDBDocumentClient,
  tableName: TABLE,
});

const sampleIncident = (overrides: Partial<Incident> = {}): Incident => ({
  id: "inc-1",
  targetType: "VACANTE",
  targetId: "job-1",
  targetTitle: "Backend Engineer",
  jobId: "job-1",
  jobTitle: "Backend Engineer",
  companyId: "org-1",
  companyName: "Acme",
  reporterId: "cand-1",
  reporter: "cand-1@example.test",
  reason: "Fraude",
  severity: "alta",
  category: "fraude",
  status: IncidentStatus.PENDING,
  createdAt: "2026-01-03T00:00:00.000Z",
  ...overrides,
});

describe("notifications & push subscriptions", () => {
  let fake: InMemoryDynamo;
  let notifications: NotificationRepository;

  beforeEach(() => {
    fake = createInMemoryDynamo();
    notifications = new NotificationRepository(depsFor(fake));
  });

  it("normalizes legacy targetUrl and creates canonical notifications", async () => {
    expect(
      fromNotificationItem({
        PK: "USER#u-1",
        SK: "NOTIFICATION#2026-01-01T00:00:00.000Z#abc",
        type: "comment",
        title: "T",
        message: "M",
        targetUrl: "/legacy",
        createdAt: "2026-01-01T00:00:00.000Z",
        jobId: "job-9",
      }),
    ).toMatchObject({
      id: "abc",
      userId: "u-1",
      url: "/legacy",
      read: false,
      metadata: { jobId: "job-9" },
    });

    const created = await notifications.create({
      userId: "u-1",
      title: "Nueva postulación",
      message: "Alguien aplicó",
      type: "application",
      url: "/applicants",
      id: "n-1",
      createdAt: "2026-01-02T00:00:00.000Z",
      metadata: { jobId: "job-1" },
    });
    expect(created).toMatchObject({ id: "n-1", userId: "u-1", read: false, url: "/applicants" });
    const raw = fake.get("USER#u-1", "NOTIFICATION#2026-01-02T00:00:00.000Z#n-1");
    expect(raw).toMatchObject({ url: "/applicants", jobId: "job-1", read: false });
    expect(raw).not.toHaveProperty("targetUrl");

    const second = await notifications.create({
      userId: "u-1",
      title: "Second",
      message: "M2",
      id: "n-2",
      createdAt: "2026-01-03T00:00:00.000Z",
    });
    expect(second.url).toBe("/notifications");

    const list = await notifications.listByUser("u-1");
    expect(list.map((n) => n.id)).toEqual(["n-2", "n-1"]);

    const read = await notifications.markRead("u-1", "n-1");
    expect(read).toMatchObject({ id: "n-1", read: true });
    expect(await notifications.markRead("u-1", "missing")).toBeNull();

    expect(await notifications.markAllRead("u-1")).toBe(1);
    expect((await notifications.listByUser("u-1")).every((n) => n.read)).toBe(true);

    expect(await notifications.deleteOne("u-1", "n-1")).toBe(true);
    expect(await notifications.deleteOne("u-1", "n-1")).toBe(false);
    expect(await notifications.deleteAll("u-1")).toBe(1);
    expect(await notifications.listByUser("u-1")).toEqual([]);
  });

  it("saves, lists and removes push subscriptions", async () => {
    const repo = new PushSubscriptionRepository(depsFor(fake));
    const saved = await repo.save(
      "u-1",
      { endpoint: "https://push.test/sub/1", keys: { p256dh: "p", auth: "a" } },
      "Chrome on Windows",
    );
    expect(saved.endpointHash).toHaveLength(64);
    const list = await repo.listByUser("u-1");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      endpoint: "https://push.test/sub/1",
      userAgent: "Chrome on Windows",
    });
    await repo.removeByEndpoint("u-1", "https://push.test/sub/1");
    expect(await repo.listByUser("u-1")).toEqual([]);
    await repo.removeByEndpoint("u-1", "");
  });
});

describe("catalog repository", () => {
  let fake: InMemoryDynamo;
  let repo: CatalogRepository;

  beforeEach(() => {
    fake = createInMemoryDynamo();
    repo = new CatalogRepository(depsFor(fake));
  });

  it("saves, gets, lists, checks duplicates and deletes catalog items", async () => {
    await repo.save({
      id: "skill-1",
      name: "TypeScript",
      normalizedName: "typescript",
      category: "Habilidad",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await repo.save({
      id: "skill-2",
      name: "Node.js",
      normalizedName: "node.js",
      category: "Habilidad",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await repo.save({
      id: "sector-1",
      name: "Tecnología",
      normalizedName: "tecnología",
      category: "Sector",
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    expect(await repo.getById("skill-1")).toMatchObject({
      name: "TypeScript",
      category: "Habilidad",
    });
    expect(await repo.getById("missing")).toBeNull();
    expect(await repo.listAll()).toHaveLength(3);
    expect(await repo.listByCategory("Habilidad")).toHaveLength(2);
    expect(await repo.existsByName("Habilidad", " typescript ")).toBe(true);
    expect(await repo.existsByName("Habilidad", "Rust")).toBe(false);
    await repo.deleteById("skill-2");
    expect(await repo.getById("skill-2")).toBeNull();
  });
});

describe("moderation repositories", () => {
  let fake: InMemoryDynamo;

  beforeEach(() => {
    fake = createInMemoryDynamo();
  });

  it("IncidentRepository persists canonical incidents + GSI and lists by status", async () => {
    const repo = new IncidentRepository(depsFor(fake));
    await repo.create(sampleIncident());
    await expect(repo.create(sampleIncident())).rejects.toMatchObject({
      name: "ConditionalCheckFailedException",
    });
    await repo.save(
      sampleIncident({
        id: "inc-2",
        status: IncidentStatus.UNDER_REVIEW,
        createdAt: "2026-01-04T00:00:00.000Z",
      }),
    );

    expect(await repo.getById("inc-1")).toMatchObject({
      id: "inc-1",
      status: "PENDIENTE",
      category: "fraude",
      reporterId: "cand-1",
    });
    const pending = await repo.listByStatus(IncidentStatus.PENDING);
    expect(pending.map((i) => i.id)).toEqual(["inc-1"]);
    const underReview = await repo.listByStatus(IncidentStatus.UNDER_REVIEW);
    expect(underReview.map((i) => i.id)).toEqual(["inc-2"]);

    const updated = await repo.updateIncident("inc-1", {
      status: IncidentStatus.RESOLVED,
      resolutionNotes: "Resuelto",
    });
    expect(updated).toMatchObject({ status: "RESUELTO", resolutionNotes: "Resuelto" });

    // Tolerant read of legacy estatus/fechaCreacion/infraccion fields
    fake.seed([
      {
        PK: "INCIDENT#legacy-inc",
        SK: "METADATA",
        estatus: "EVALUACION",
        infraccion: "spam",
        fechaCreacion: "2025-12-01T00:00:00.000Z",
        jobId: "job-legacy",
      },
    ]);
    expect(await repo.getById("legacy-inc")).toMatchObject({
      id: "legacy-inc",
      status: "EVALUACION",
      category: "spam",
      targetType: "VACANTE",
      createdAt: "2025-12-01T00:00:00.000Z",
    });
  });

  it("AuditRepository, BlockedDomainRepository, SuspensionRepository and VerificationRepository", async () => {
    const audit = new AuditRepository(depsFor(fake));
    const entry = await audit.save({
      targetId: "org-1",
      targetType: "ORGANIZACION",
      action: "BLOQUEO",
      reason: "Fraude",
      executorId: "mod-1",
      timestamp: "2026-01-05T00:00:00.000Z",
    });
    expect(entry.id).toBeTruthy();
    const recent = await audit.listRecent();
    expect(recent.map((e) => e.action)).toEqual(["BLOQUEO"]);

    const blocked = new BlockedDomainRepository(depsFor(fake));
    expect(await blocked.isBlocked("Evil.Test")).toBe(false);
    await blocked.block("Evil.Test", { reason: "Fraude", companyId: "org-1" });
    expect(await blocked.getByDomain("evil.test")).toMatchObject({
      domain: "evil.test",
      reason: "Fraude",
      companyId: "org-1",
    });
    expect(await blocked.isBlocked("evil.test")).toBe(true);
    await blocked.unblock("evil.test");
    expect(await blocked.isBlocked("evil.test")).toBe(false);

    const suspensions = new SuspensionRepository(depsFor(fake));
    expect(await suspensions.getGracePeriod("org-1")).toBeNull();
    await suspensions.saveGracePeriod({
      companyId: "org-1",
      reason: "Revisión",
      status: "IN_REVIEW",
      initiatedByRole: "MODERATOR",
      initiatedByUserId: "mod-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      gracePeriodEnd: "2026-01-05T00:00:00.000Z",
      ttl: 123456,
    });
    expect(await suspensions.getGracePeriod("org-1")).toMatchObject({
      reason: "Revisión",
      status: "IN_REVIEW",
      ttl: 123456,
    });
    await suspensions.deleteGracePeriod("org-1");
    expect(await suspensions.getGracePeriod("org-1")).toBeNull();

    const verifications = new VerificationRepository(depsFor(fake));
    expect(await verifications.getByCompany("org-1")).toBeNull();
    await verifications.save({
      companyId: "org-1",
      status: "PENDIENTE",
      submittedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(await verifications.getByCompany("org-1")).toMatchObject({ status: "PENDIENTE" });
    expect((await verifications.listByStatus("PENDIENTE")).map((v) => v.companyId)).toEqual([
      "org-1",
    ]);
  });
});

describe("messaging & admin terms repositories", () => {
  let fake: InMemoryDynamo;

  beforeEach(() => {
    fake = createInMemoryDynamo();
  });

  it("ChatRepository saves/lists chat and appeal messages idempotently", async () => {
    const repo = new ChatRepository(depsFor(fake));
    const message = {
      jobId: "job-1",
      candidateId: "cand-1",
      messageId: "m-1",
      senderId: "cand-1",
      text: "Hola",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    await repo.saveChatMessage(message);
    await expect(repo.saveChatMessage(message)).rejects.toMatchObject({
      name: "ConditionalCheckFailedException",
    });
    await repo.saveChatMessage({
      ...message,
      messageId: "m-2",
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    const messages = await repo.listChatMessages("job-1", "cand-1");
    expect(messages.map((m) => m.messageId)).toEqual(["m-1", "m-2"]);
    expect(messages[0]).toMatchObject({ text: "Hola", senderId: "cand-1" });

    await repo.saveAppealMessage({
      appealId: "appeal-1",
      messageId: "am-1",
      companyId: "org-1",
      senderId: "org-1",
      text: "Apelación",
      createdAt: "2026-01-02T00:00:00.000Z",
      isSystemNotice: true,
    });
    const appeals = await repo.listAppealMessages("appeal-1");
    expect(appeals).toHaveLength(1);
    expect(appeals[0]).toMatchObject({ text: "Apelación", isSystemNotice: true });

    await repo.deleteChatMessage("job-1", "cand-1", "2026-01-01T00:00:00.000Z", "m-1");
    expect((await repo.listChatMessages("job-1", "cand-1")).map((m) => m.messageId)).toEqual([
      "m-2",
    ]);
  });

  it("SupportRepository stores tickets/messages and lists by status", async () => {
    const repo = new SupportRepository(depsFor(fake));
    const ticket = {
      id: "t-1",
      userId: "u-1",
      userEmail: "u1@test",
      userName: "User 1",
      userRole: "CANDIDATO",
      subject: "Problema",
      category: "FALLO_TECNICO",
      description: "No carga",
      status: "ABIERTO",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    await repo.saveTicket(ticket);
    expect(await repo.getTicket("t-1")).toMatchObject({ id: "t-1", subject: "Problema" });
    expect(await repo.getTicket("missing")).toBeNull();

    await repo.addMessage({
      ticketId: "t-1",
      messageId: "sm-1",
      senderId: "u-1",
      senderName: "User 1",
      senderRole: "USER",
      text: "Detalle",
      attachments: [{ url: "https://cdn.test/file.png", name: "file.png" }],
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    const messages = await repo.listMessages("t-1");
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      text: "Detalle",
      attachments: [{ url: "https://cdn.test/file.png", name: "file.png" }],
    });

    const updated = await repo.updateTicket("t-1", {
      status: "EN_ATENCION",
      assignedModeratorId: "mod-1",
    });
    expect(updated).toMatchObject({ status: "EN_ATENCION", assignedModeratorId: "mod-1" });
    expect((await repo.listByStatus("ABIERTO")).map((t) => t.id)).toEqual(["t-1"]);
  });

  it("WsConnectionRepository tracks user and moderator connections", async () => {
    const repo = new WsConnectionRepository(depsFor(fake));
    await repo.saveConnection({
      connectionId: "conn-1",
      userId: "mod-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      isModerator: true,
    });
    await repo.saveConnection({
      connectionId: "conn-2",
      userId: "u-1",
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const modConnections = await repo.listConnectionsForUser("mod-1");
    expect(modConnections).toEqual([
      { connectionId: "conn-1", userId: "mod-1", createdAt: "2026-01-01T00:00:00.000Z" },
    ]);
    const moderatorGroup = await repo.listModeratorConnections();
    expect(moderatorGroup).toHaveLength(1);
    expect(moderatorGroup[0]).toMatchObject({
      connectionId: "conn-1",
      userId: "mod-1",
      isModerator: true,
    });

    await repo.removeConnection("conn-1");
    expect(await repo.listConnectionsForUser("mod-1")).toEqual([]);
    expect(await repo.listModeratorConnections()).toEqual([]);
    expect(fake.get("WS_CONNECTION#conn-1", "METADATA")).toBeUndefined();
    await repo.removeConnection("conn-2");
    expect(await repo.listConnectionsForUser("u-1")).toEqual([]);
  });

  it("TermsRepository saves current + history versions and lists history descending", async () => {
    const repo = new TermsRepository(depsFor(fake));
    expect(await repo.getCurrent()).toBeNull();
    await repo.saveVersion({
      version: "1.0.0",
      title: "Terms",
      summary: "Initial",
      effectiveDate: "2026-01-01",
      changelog: ["v1"],
      updatedAt: "2026-01-01T00:00:00.000Z",
      updatedBy: "ADMIN",
    });
    await repo.saveVersion({
      version: "1.1.0",
      title: "Terms",
      summary: "Updated",
      effectiveDate: "2026-02-01",
      changelog: ["v1.1"],
      updatedAt: "2026-02-01T00:00:00.000Z",
      updatedBy: "ADMIN",
    });
    expect(await repo.getCurrent()).toMatchObject({ version: "1.1.0", summary: "Updated" });
    const history = await repo.listHistory();
    expect(history.map((h) => h.version)).toEqual(["1.1.0", "1.0.0"]);
  });
});
