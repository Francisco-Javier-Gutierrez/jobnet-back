import { describe, it, expect, beforeEach } from "vitest";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { createInMemoryDynamo } from "../fakes/in-memory-dynamo";
import type { InMemoryDynamo } from "../fakes/in-memory-dynamo";
import { InteractionService } from "../../src/modules/social/application/interaction.service";
import { InteractionTargetType } from "../../src/modules/social/domain/social";
import {
  NOTIFICATION_MESSAGE_MAX_LENGTH,
  truncateNotificationMessage,
} from "../../src/modules/notifications/application/notification.service";
import { parseUserAgent } from "../../src/modules/notifications/application/user-agent";

const depsFor = (fake: InMemoryDynamo) => ({
  client: fake as unknown as DynamoDBDocumentClient,
  tableName: "TestTable",
});

describe("InteractionService (generic POST/VACANCY interactions)", () => {
  let fake: InMemoryDynamo;
  let service: InteractionService;

  beforeEach(() => {
    fake = createInMemoryDynamo();
    service = new InteractionService(depsFor(fake));
  });

  it("toggles likes and bookmarks with atomic counters for both target types", async () => {
    fake.seed([
      { PK: "VACANCY#job-1", SK: "METADATA", likesCount: 0, bookmarksCount: 0 },
      { PK: "POST#post-1", SK: "METADATA", likesCount: 0, bookmarksCount: 0 },
    ]);

    expect(
      await service.toggleReaction(InteractionTargetType.VACANCY, "job-1", "u-1", "LIKE"),
    ).toEqual({ active: true });
    expect(fake.get("VACANCY#job-1", "LIKE#u-1")).toBeDefined();
    expect(fake.get("VACANCY#job-1", "METADATA")?.likesCount).toBe(1);

    expect(
      await service.toggleReaction(InteractionTargetType.VACANCY, "job-1", "u-1", "LIKE"),
    ).toEqual({ active: false });
    expect(fake.get("VACANCY#job-1", "LIKE#u-1")).toBeUndefined();
    expect(fake.get("VACANCY#job-1", "METADATA")?.likesCount).toBe(0);

    expect(
      await service.toggleReaction(InteractionTargetType.POST, "post-1", "u-2", "BOOKMARK"),
    ).toEqual({ active: true });
    expect(fake.get("POST#post-1", "BOOKMARK#u-2")).toMatchObject({
      GSI1PK: "BOOKMARK#u-2",
      GSI1SK: "POST#post-1",
    });
    expect(fake.get("POST#post-1", "METADATA")?.bookmarksCount).toBe(1);
  });

  it("creates comments with parent replies and increments/decrements commentsCount", async () => {
    fake.seed([
      {
        PK: "POST#post-1",
        SK: "METADATA",
        authorUuid: "author-1",
        commentsCount: 0,
      },
    ]);

    const created = await service.createComment({
      targetType: InteractionTargetType.POST,
      targetId: "post-1",
      author: "Ana",
      authorUuid: "author-1",
      content: "Buen aporte",
    });
    expect(created.id.startsWith("COMMENT#")).toBe(true);
    expect(created.parentId).toBeNull();
    expect(created.user).toBe("Ana");
    expect(fake.get("POST#post-1", "METADATA")?.commentsCount).toBe(1);

    const reply = await service.createComment({
      targetType: InteractionTargetType.POST,
      targetId: "post-1",
      author: "Luis",
      authorUuid: "author-2",
      content: "De acuerdo",
      parentId: created.id,
    });
    expect(reply.parentId).toBe(created.id);
    expect(fake.get("POST#post-1", "METADATA")?.commentsCount).toBe(2);

    const replyDelete = await service.deleteComment({
      targetType: InteractionTargetType.POST,
      targetId: "post-1",
      commentId: reply.id,
      callerId: "author-2",
    });
    expect(replyDelete).toEqual({ kind: "deleted", action: "DELETED_REPLY" });
    expect(fake.get("POST#post-1", reply.id)).toBeUndefined();
    expect(fake.get("POST#post-1", "METADATA")?.commentsCount).toBe(1);
  });

  it("soft-deletes a parent comment when it has active replies and enforces ownership", async () => {
    fake.seed([
      { PK: "VACANCY#job-1", SK: "METADATA", commentsCount: 3 },
      {
        PK: "VACANCY#job-1",
        SK: "COMMENT#parent",
        authorUuid: "owner-1",
        content: "Hola",
        isDeleted: false,
      },
      {
        PK: "VACANCY#job-1",
        SK: "COMMENT#reply-1",
        authorUuid: "other",
        parentId: "COMMENT#parent",
        content: "Respuesta",
        isDeleted: false,
      },
    ]);

    const forbidden = await service.deleteComment({
      targetType: InteractionTargetType.VACANCY,
      targetId: "job-1",
      commentId: "COMMENT#parent",
      callerId: "intruder",
    });
    expect(forbidden).toEqual({ kind: "forbidden" });

    const softDelete = await service.deleteComment({
      targetType: InteractionTargetType.VACANCY,
      targetId: "job-1",
      commentId: "COMMENT#parent",
      callerId: "owner-1",
    });
    expect(softDelete).toEqual({
      kind: "deleted",
      action: "SOFT_DELETED_PARENT",
      isDeleted: true,
    });
    expect(fake.get("VACANCY#job-1", "COMMENT#parent")).toMatchObject({
      content: "Comentario no disponible",
      author: "Eliminado",
      isDeleted: true,
    });
    expect(fake.get("VACANCY#job-1", "METADATA")?.commentsCount).toBe(2);

    const missingAuthor = await service.createComment({
      targetType: InteractionTargetType.VACANCY,
      targetId: "job-1",
      author: "Legacy",
      authorUuid: "",
      content: "Sin autor",
    });
    const missingAuthorDelete = await service.deleteComment({
      targetType: InteractionTargetType.VACANCY,
      targetId: "job-1",
      commentId: missingAuthor.id,
      callerId: "owner-1",
    });
    expect(missingAuthorDelete).toEqual({ kind: "forbidden" });

    const missing = await service.deleteComment({
      targetType: InteractionTargetType.VACANCY,
      targetId: "job-1",
      commentId: "COMMENT#missing",
      callerId: "owner-1",
    });
    expect(missing).toEqual({ kind: "not_found" });
  });

  it("increments sharesCount for POST and VACANCY targets", async () => {
    fake.seed([
      { PK: "POST#post-1", SK: "METADATA", sharesCount: 2 },
      { PK: "VACANCY#job-1", SK: "METADATA", sharesCount: 0 },
    ]);
    expect(await service.shareTarget(InteractionTargetType.POST, "post-1")).toEqual({
      sharesCount: 3,
    });
    expect(await service.shareTarget(InteractionTargetType.VACANCY, "job-1")).toEqual({
      sharesCount: 1,
    });
  });
});

describe("notification helpers", () => {
  it("truncates long messages to the configured maximum with ellipsis", () => {
    expect(NOTIFICATION_MESSAGE_MAX_LENGTH).toBe(120);
    expect(truncateNotificationMessage("short")).toBe("short");
    const exact = "a".repeat(120);
    expect(truncateNotificationMessage(exact)).toBe(exact);
    const long = "a".repeat(200);
    const truncated = truncateNotificationMessage(long);
    expect(truncated).toHaveLength(120);
    expect(truncated.endsWith("...")).toBe(true);
  });

  it("parses common user agents for device labels", () => {
    expect(
      parseUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
      ),
    ).toEqual({ browser: "Chrome", os: "Windows 10/11", deviceLabel: "Chrome en Windows 10/11" });
    expect(
      parseUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/17.0 Safari/605.1"),
    ).toEqual({ browser: "Safari", os: "macOS", deviceLabel: "Safari en macOS" });
    expect(
      parseUserAgent("Mozilla/5.0 (Android 14; Mobile; rv:120.0) Gecko/120.0 Firefox/120.0"),
    ).toEqual({ browser: "Firefox", os: "Android", deviceLabel: "Firefox en Android" });
    expect(parseUserAgent("")).toEqual({
      browser: "Navegador Web",
      os: "Dispositivo",
      deviceLabel: "Navegador Web en Dispositivo",
    });
  });
});
