import { describe, it, expect, beforeEach, vi } from "vitest";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { createInMemoryDynamo } from "../fakes/in-memory-dynamo";
import type { InMemoryDynamo } from "../fakes/in-memory-dynamo";

vi.mock("../../src/utils/moderatorNotifier", () => ({
  notifyAllModerators: vi.fn().mockResolvedValue([]),
}));
vi.mock("../../src/utils/webPushService", () => ({
  sendPushToUser: vi.fn().mockResolvedValue({ sent: 0, failed: 0, removed: 0 }),
  createUserNotification: vi.fn().mockResolvedValue("notif-1"),
}));

import { SupportTicketService } from "../../src/modules/messaging/application/support-ticket.service";
import type { ChatService } from "../../src/modules/messaging/application/chat.service";
import type { WebSocketBroadcaster } from "../../src/modules/messaging/application/ws-broadcaster";

const BASE = "https://jobnet-uploads-prod.s3.us-east-1.amazonaws.com/";

describe("SupportTicketService.createTicket upload grants", () => {
  let fake: InMemoryDynamo;
  let service: SupportTicketService;

  beforeEach(() => {
    fake = createInMemoryDynamo();
    service = new SupportTicketService({
      client: fake as unknown as DynamoDBDocumentClient,
      tableName: "TestTable",
      broadcaster: {
        postToConnections: vi.fn().mockResolvedValue({
          delivered: 0,
          connectionsByTarget: {},
        }),
      } as unknown as WebSocketBroadcaster,
      chat: {} as ChatService,
    });
  });

  it("keeps only sender-owned participant uploads and grants access to the ticket creator", async () => {
    const ownUrl = `${BASE}uploads/support/u-1/100-img.png`;
    const foreignUrl = `${BASE}uploads/support/u-2/200-img.png`;
    const externalUrl = "https://example.com/evidence.png";

    const result = await service.createTicket({
      userId: "u-1",
      userEmail: "u1@example.com",
      userName: "Usuario Uno",
      userRole: "CANDIDATO",
      subject: "Problema con mi cuenta",
      category: "FALLO_TECNICO",
      description: "No puedo iniciar sesión en la plataforma.",
      attachments: [
        { url: ownUrl, name: "propia.png" },
        { url: foreignUrl, name: "ajena.png" },
        { url: externalUrl, name: "externa.png" },
      ],
    });

    expect(result.initialMessage.attachments).toEqual([
      { url: ownUrl, name: "propia.png" },
      { url: externalUrl, name: "externa.png" },
    ]);
    expect(fake.get("UPLOAD_ACCESS#uploads/support/u-1/100-img.png", "USER#u-1")).toBeDefined();
    expect(
      fake.get("UPLOAD_ACCESS#uploads/support/u-2/200-img.png", "USER#u-1"),
    ).toBeUndefined();
  });
});
