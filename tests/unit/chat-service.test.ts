import { describe, it, expect, beforeEach, vi } from "vitest";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { createInMemoryDynamo } from "../fakes/in-memory-dynamo";
import type { InMemoryDynamo } from "../fakes/in-memory-dynamo";
import { ChatService } from "../../src/modules/messaging/application/chat.service";
import type { WebSocketBroadcaster } from "../../src/modules/messaging/application/ws-broadcaster";
import { resolveWsEndpoint } from "../../src/modules/messaging/application/ws-broadcaster";

const depsFor = (fake: InMemoryDynamo) => ({
  client: fake as unknown as DynamoDBDocumentClient,
  tableName: "TestTable",
});

const fakeBroadcaster = () =>
  ({
    postToConnections: vi.fn().mockResolvedValue({
      delivered: 1,
      connectionsByTarget: {},
    }),
  }) as unknown as WebSocketBroadcaster;

describe("ChatService", () => {
  let fake: InMemoryDynamo;
  let broadcaster: WebSocketBroadcaster;
  let service: ChatService;

  beforeEach(() => {
    fake = createInMemoryDynamo();
    broadcaster = fakeBroadcaster();
    service = new ChatService({ ...depsFor(fake), broadcaster });
  });

  it("persists 1:1 application messages, broadcasts and rejects duplicates by clientMessageId", async () => {
    fake.seed([
      { PK: "VACANCY#job-1", SK: "METADATA", empresaUuid: "org-1" },
      { PK: "VACANCY#job-1", SK: "APP#cand-1", status: "ENVIADO" },
    ]);

    const first = await service.sendApplicationMessage({
      jobId: "job-1",
      candidateId: "cand-1",
      senderId: "cand-1",
      text: "Hola",
      clientMessageId: "msg-1",
      transport: "http",
    });
    expect(first.outcome).toBe("ok");
    expect(fake.get("CHAT#job-1#cand-1", "MSG#")).toBeUndefined();
    expect(
      fake
        .all()
        .filter((item) => item.PK === "CHAT#job-1#cand-1" && String(item.SK).startsWith("MSG#")),
    ).toHaveLength(1);
    expect(broadcaster.postToConnections).toHaveBeenCalledWith(
      ["USER#org-1"],
      expect.objectContaining({ action: "receiveMessage", senderId: "cand-1", text: "Hola" }),
      expect.objectContaining({ cleanupConnectionMetadata: false }),
      undefined,
    );

    const duplicate = await service.sendApplicationMessage({
      jobId: "job-1",
      candidateId: "cand-1",
      senderId: "cand-1",
      text: "Hola otra vez",
      clientMessageId: "msg-1",
      transport: "http",
    });
    expect(duplicate.outcome).toBe("duplicate");
    expect(
      fake
        .all()
        .filter((item) => item.PK === "CHAT#job-1#cand-1" && String(item.SK).startsWith("MSG#")),
    ).toHaveLength(1);
  });

  it("enforces participant authorization and closed-application read-only state", async () => {
    fake.seed([
      { PK: "VACANCY#job-1", SK: "METADATA", empresaUuid: "org-1" },
      {
        PK: "JOB#job-2",
        SK: "APP#cand-1",
        status: "RECHAZADO",
      },
      { PK: "VACANCY#job-2", SK: "METADATA", empresaUuid: "org-1" },
    ]);

    const intruder = await service.sendApplicationMessage({
      jobId: "job-1",
      candidateId: "cand-1",
      senderId: "intruder",
      text: "No debería",
      transport: "ws",
      requireVacancy: true,
    });
    expect(intruder.outcome).toBe("forbidden");
    expect(fake.all().filter((item) => String(item.PK).startsWith("CHAT#"))).toHaveLength(0);

    const closed = await service.sendApplicationMessage({
      jobId: "job-2",
      candidateId: "cand-1",
      senderId: "cand-1",
      text: "Cerrado",
      transport: "ws",
      requireVacancy: true,
    });
    expect(closed.outcome).toBe("application_closed");
  });

  it("blocks appeal messages when incident or verification is closed and deduplicates messageId", async () => {
    fake.seed([
      { PK: "INCIDENT#appeal-1", SK: "METADATA", estado: "RESUELTO", companyId: "org-1" },
    ]);
    const closed = await service.sendAppealMessage({
      appealId: "appeal-1",
      companyId: "org-1",
      senderId: "org-1",
      text: "Hola",
      transport: "http",
    });
    expect(closed.outcome).toBe("closed");

    fake.seed([
      { PK: "INCIDENT#appeal-2", SK: "METADATA", estado: "EN_REVISION", companyId: "org-1" },
    ]);
    const first = await service.sendAppealMessage({
      appealId: "appeal-2",
      companyId: "org-1",
      senderId: "org-1",
      text: "Evidencia",
      clientMessageId: "dup-1",
      transport: "ws",
    });
    expect(first.outcome).toBe("ok");

    const second = await service.sendAppealMessage({
      appealId: "appeal-2",
      companyId: "org-1",
      senderId: "org-1",
      text: "Evidencia repetida",
      clientMessageId: "dup-1",
      transport: "ws",
    });
    expect(second.outcome).toBe("duplicate");
  });

  it("enforces support ticket locks and auto-assigns unassigned tickets to replying moderators", async () => {
    fake.seed([
      {
        PK: "SUPPORT#t-locked",
        SK: "METADATA",
        ticketId: "t-locked",
        userId: "user-1",
        userName: "User",
        subject: "Ayuda",
        status: "EN_ATENCION",
        chatBlocked: true,
      },
      {
        PK: "SUPPORT#t-open",
        SK: "METADATA",
        ticketId: "t-open",
        userId: "user-2",
        userName: "User 2",
        subject: "Otro",
        status: "ABIERTO",
      },
    ]);

    const locked = await service.sendSupportMessage({
      ticketId: "t-locked",
      senderId: "mod-1",
      senderRole: "MODERATOR",
      senderName: "Mod",
      text: "Hola",
      transport: "http",
    });
    expect(locked.outcome).toBe("forbidden");

    const assigned = await service.sendSupportMessage({
      ticketId: "t-open",
      senderId: "mod-1",
      senderRole: "MODERATOR",
      senderName: "Mod Uno",
      text: "Te ayudo",
      transport: "http",
    });
    expect(assigned.outcome).toBe("ok");
    if (assigned.outcome === "ok") {
      expect(assigned.ticket).toMatchObject({
        assignedModeratorId: "mod-1",
        assignedModeratorName: "Mod Uno",
        status: "EN_ATENCION",
      });
    }
  });

  it("rejects support and appeal messages from non-participants", async () => {
    fake.seed([
      {
        PK: "SUPPORT#t-1",
        SK: "METADATA",
        ticketId: "t-1",
        userId: "owner-1",
        status: "ABIERTO",
      },
    ]);

    const supportIntruder = await service.sendSupportMessage({
      ticketId: "t-1",
      senderId: "intruder",
      senderRole: "USER",
      text: "No autorizado",
      transport: "http",
    });
    expect(supportIntruder.outcome).toBe("forbidden");

    const appealIntruder = await service.sendAppealMessage({
      appealId: "appeal-1",
      companyId: "org-1",
      senderId: "intruder",
      text: "No autorizado",
      transport: "http",
    });
    expect(appealIntruder.outcome).toBe("forbidden");

    fake.seed([
      { PK: "INCIDENT#appeal-foreign", SK: "METADATA", estado: "EN_REVISION", companyId: "org-2" },
    ]);
    const crossCompanyAppeal = await service.sendAppealMessage({
      appealId: "appeal-foreign",
      companyId: "org-1",
      senderId: "org-1",
      text: "Intento de inyectar mensaje en caso ajeno",
      transport: "http",
    });
    expect(crossCompanyAppeal.outcome).toBe("forbidden");
  });

  it("does not leak support ticket lock state to non-owners", async () => {
    fake.seed([
      {
        PK: "SUPPORT#t-locked",
        SK: "METADATA",
        ticketId: "t-locked",
        userId: "owner-1",
        status: "RESUELTO",
        chatBlocked: true,
        assignedModeratorId: "mod-1",
        assignedModeratorName: "Mod Secreto",
      },
    ]);
    const res = await service.sendSupportMessage({
      ticketId: "t-locked",
      senderId: "intruder",
      senderRole: "USER",
      text: "Hola",
      transport: "http",
    });
    expect(res.outcome).toBe("forbidden");
    if (res.outcome === "forbidden") {
      expect(res.error).not.toContain("Mod Secreto");
      expect(res.error).not.toContain("solo lectura");
    }
  });

  it("resolves WS endpoints from requestContext and offline config", () => {
    const endpoint = resolveWsEndpoint({
      requestContext: {
        domainName: "v9b53l2zr2.execute-api.us-east-1.amazonaws.com",
        stage: "dev",
      },
    });
    expect(endpoint).toBe("https://v9b53l2zr2.execute-api.us-east-1.amazonaws.com/dev");
    expect(resolveWsEndpoint({})).toContain(".execute-api.us-east-1.amazonaws.com/prod");
  });
});
