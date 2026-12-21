import type { APIGatewayProxyHandler } from "aws-lambda";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import { WsConnectionRepository } from "../infrastructure/ws-connection.repository";
import type { WsEvent } from "./ws-event";

const connections = new WsConnectionRepository();
const log = logger.child({ module: "messaging.ws-connection" });
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const handleConnect = async (wsEvent: WsEvent) => {
  const connectionId = wsEvent.requestContext?.connectionId || "";
  const authorizer = wsEvent.requestContext?.authorizer;
  const userId =
    authorizer?.principalId || authorizer?.lambda?.principalId || authorizer?.sub || "";
  const role = String(authorizer?.role || authorizer?.lambda?.role || "").toUpperCase();
  const isModerator = role === "MODERATOR" || role === "MODERADOR" || role === "ADMIN";

  if (!connectionId || !userId) {
    log.warn("Rejecting WebSocket connection without authenticated identity", {
      connectionId,
    });
    return { statusCode: 401, body: "Unauthorized" };
  }

  try {
    await connections.saveConnection({
      connectionId,
      userId,
      role,
      createdAt: nowIso(),
      isModerator,
    });
    return { statusCode: 200, body: "Connected" };
  } catch (error: unknown) {
    log.error("Error saving WS connection", { connectionId, error: errorMessage(error) });
    return { statusCode: 500, body: "Internal error" };
  }
};

export const handleDisconnect = async (wsEvent: WsEvent) => {
  const connectionId = wsEvent.requestContext?.connectionId || "";
  try {
    await connections.removeConnection(connectionId);
    return { statusCode: 200, body: "Disconnected" };
  } catch (error: unknown) {
    log.error("Error deleting WS connection", { connectionId, error: errorMessage(error) });
    return { statusCode: 500, body: "Internal error" };
  }
};

export const handleDefaultRoute = async () => ({
  statusCode: 200,
  body: "Default route",
});

export const connect: APIGatewayProxyHandler = async (event) =>
  handleConnect(event as unknown as WsEvent);

export const disconnect: APIGatewayProxyHandler = async (event) =>
  handleDisconnect(event as unknown as WsEvent);

export const defaultRoute: APIGatewayProxyHandler = async () => handleDefaultRoute();
