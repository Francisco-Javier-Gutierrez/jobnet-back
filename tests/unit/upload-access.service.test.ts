import { describe, it, expect, beforeEach } from "vitest";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { createInMemoryDynamo } from "../fakes/in-memory-dynamo";
import type { InMemoryDynamo } from "../fakes/in-memory-dynamo";
import {
  UploadAccessService,
  extractParticipantUploadKeys,
  isAttachmentAuthorizedForSender,
} from "../../src/modules/storage/application/upload-access.service";

const SERVICE_ACCOUNT_BASE = "https://jobnet-uploads-prod.s3.us-east-1.amazonaws.com/";

describe("UploadAccessService", () => {
  let fake: InMemoryDynamo;
  let service: UploadAccessService;

  beforeEach(() => {
    fake = createInMemoryDynamo();
    service = new UploadAccessService({
      client: fake as unknown as DynamoDBDocumentClient,
      tableName: "TestTable",
    });
  });

  it("extracts participant upload keys from URLs, keys and attachment lists", () => {
    const keys = extractParticipantUploadKeys({
      attachmentKey: "uploads/chat/cand-1/1-foto.png",
      attachmentUrl: `${SERVICE_ACCOUNT_BASE}uploads/support/u-1/2-file.pdf?X-Amz-Signature=abc`,
      attachments: [
        { url: `${SERVICE_ACCOUNT_BASE}uploads/appeal/org-1/3-doc.pdf` },
        { url: `${SERVICE_ACCOUNT_BASE}uploads/avatars/u-1/4.png` },
        { url: "https://example.com/external.pdf" },
      ],
    });
    expect(keys.sort()).toEqual([
      "uploads/appeal/org-1/3-doc.pdf",
      "uploads/chat/cand-1/1-foto.png",
      "uploads/support/u-1/2-file.pdf",
    ]);
  });

  it("validates attachment ownership for non-privileged senders", () => {
    expect(isAttachmentAuthorizedForSender("https://example.com/cv.pdf", "u-1")).toBe(true);
    expect(
      isAttachmentAuthorizedForSender(`${SERVICE_ACCOUNT_BASE}uploads/chat/u-1/1-foto.png`, "u-1"),
    ).toBe(true);
    expect(
      isAttachmentAuthorizedForSender(`${SERVICE_ACCOUNT_BASE}uploads/chat/u-2/1-foto.png`, "u-1"),
    ).toBe(false);
    expect(isAttachmentAuthorizedForSender("uploads/chat/../../secrets.txt", "u-1")).toBe(false);
  });

  it("grants access to message participants and rejects foreign attachments", async () => {
    const ownKey = "uploads/chat/cand-1/100-foto.png";
    const allowed = await service.grantForMessage({
      senderId: "cand-1",
      participantIds: ["org-1"],
      attachmentUrl: `${SERVICE_ACCOUNT_BASE}${ownKey}`,
    });
    expect(allowed.unauthorized).toBe(false);
    expect(await service.hasAccess(ownKey, "cand-1")).toBe(true);
    expect(await service.hasAccess(ownKey, "org-1")).toBe(true);
    expect(await service.hasAccess(ownKey, "other-user")).toBe(false);

    const foreignKey = "uploads/chat/cand-2/200-foto.png";
    const rejected = await service.grantForMessage({
      senderId: "cand-1",
      participantIds: ["org-1"],
      attachmentUrl: `${SERVICE_ACCOUNT_BASE}${foreignKey}`,
    });
    expect(rejected.unauthorized).toBe(true);
    expect(await service.hasAccess(foreignKey, "cand-1")).toBe(false);
    expect(await service.hasAccess(foreignKey, "org-1")).toBe(false);
  });

  it("allows privileged senders to share participant uploads", async () => {
    const key = "uploads/chat/cand-2/300-foto.png";
    const result = await service.grantForMessage({
      senderId: "mod-1",
      senderIsPrivileged: true,
      participantIds: ["cand-1"],
      attachmentUrl: `${SERVICE_ACCOUNT_BASE}${key}`,
    });
    expect(result.unauthorized).toBe(false);
    expect(await service.hasAccess(key, "cand-1")).toBe(true);
    expect(await service.hasAccess(key, "mod-1")).toBe(true);
  });

  it("verifies legacy chat attachments from the candidate side and lazily grants access", async () => {
    const key = "uploads/chat/org-1/400-file.pdf";
    fake.seed([
      { PK: "USER#cand-1", SK: "APP#job-1", status: "ENVIADO" },
      {
        PK: "CHAT#job-1#cand-1",
        SK: "MSG#2026-01-01T00:00:00.000Z#m1",
        attachmentUrl: `${SERVICE_ACCOUNT_BASE}${key}`,
      },
    ]);

    expect(await service.hasAccess(key, "cand-1")).toBe(false);
    expect(await service.verifyLegacyAccess(key, "chat", { userId: "cand-1" })).toBe(true);
    expect(fake.get(`UPLOAD_ACCESS#${key}`, "USER#cand-1")).toBeDefined();
    expect(await service.hasAccess(key, "cand-1")).toBe(true);
    expect(await service.verifyLegacyAccess(key, "chat", { userId: "cand-2" })).toBe(false);
  });

  it("verifies legacy chat attachments from the company side using canonical applications", async () => {
    const key = "uploads/chat/cand-2/500-cv.pdf";
    fake.seed([
      {
        PK: "VACANCY#job-2",
        SK: "METADATA",
        uuid: "job-2",
        empresaUuid: "org-1",
        GSI1PK: "VACANCIES",
        GSI1SK: "2026-01-01T00:00:00.000Z",
      },
      { PK: "VACANCY#job-2", SK: "APP#cand-2", status: "ENVIADO" },
      {
        PK: "CHAT#job-2#cand-2",
        SK: "MSG#2026-01-01T00:00:00.000Z#m2",
        attachmentUrl: `${SERVICE_ACCOUNT_BASE}${key}`,
      },
    ]);

    expect(await service.verifyLegacyAccess(key, "chat", { userId: "org-1" })).toBe(true);
    expect(await service.hasAccess(key, "org-1")).toBe(true);
  });

  it("verifies legacy support attachments for the ticket owner", async () => {
    const key = "uploads/support/mod-1/600-img.png";
    fake.seed([
      {
        PK: "SUPPORT#ticket-1",
        SK: "METADATA",
        ticketId: "ticket-1",
        userId: "u-1",
        userEmail: "u1@example.com",
        GSI1PK: "SUPPORT_TICKETS",
        GSI1SK: "STATUS#ABIERTO#DATE#2026-01-01T00:00:00.000Z",
      },
      {
        PK: "SUPPORT#ticket-1",
        SK: "MSG#2026-01-01T00:00:00.000Z#m1",
        attachments: [{ url: `${SERVICE_ACCOUNT_BASE}${key}`, name: "img.png" }],
      },
    ]);

    expect(await service.verifyLegacyAccess(key, "support", { userId: "u-1" })).toBe(true);
    expect(
      await service.verifyLegacyAccess(key, "support", {
        userId: "u-2",
        email: "u2@example.com",
      }),
    ).toBe(false);
  });

  it("verifies legacy appeal attachments through owned vacancy threads", async () => {
    const key = "uploads/appeal/mod-1/700-doc.pdf";
    fake.seed([
      {
        PK: "VACANCY#job-3",
        SK: "METADATA",
        uuid: "job-3",
        empresaUuid: "org-1",
        GSI1PK: "VACANCIES",
        GSI1SK: "2026-01-01T00:00:00.000Z",
      },
      {
        PK: "APPEAL_CHAT#job-3",
        SK: "MSG#2026-01-01T00:00:00.000Z#m1",
        attachmentUrl: `${SERVICE_ACCOUNT_BASE}${key}`,
      },
    ]);

    expect(await service.verifyLegacyAccess(key, "appeal", { userId: "org-1" })).toBe(true);
    expect(await service.verifyLegacyAccess(key, "appeal", { userId: "org-2" })).toBe(false);
  });

  it("does not match upload keys by loose substring", async () => {
    const key = "uploads/chat/cand-1/800-foto.png";
    fake.seed([
      { PK: "USER#cand-1", SK: "APP#job-4" },
      {
        PK: "CHAT#job-4#cand-1",
        SK: "MSG#2026-01-01T00:00:00.000Z#m1",
        attachmentUrl: `${SERVICE_ACCOUNT_BASE}${key}.bak`,
      },
    ]);

    expect(await service.verifyLegacyAccess(key, "chat", { userId: "cand-1" })).toBe(false);
  });
});
