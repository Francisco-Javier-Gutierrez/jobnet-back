import {
  handleConnect,
  handleDefaultRoute,
  handleDisconnect,
} from "../../modules/messaging/presentation/ws-connection.controller";
import { sendMessage } from "../../modules/messaging/presentation/ws-messaging.controller";
import type { WsEvent, WsResponse } from "../../modules/messaging/presentation/ws-event";
import { logger } from "../../shared/logging";

export interface WebSocketRouterEvent extends WsEvent {
  requestContext?: WsEvent["requestContext"] & { routeKey?: string };
}

const log = logger.child({ module: "lambda.ws-router" });

/** Typed API Gateway WebSocket Lambda router with exhaustive route dispatch. */
export async function handler(event: WebSocketRouterEvent): Promise<WsResponse> {
  const routeKey = event.requestContext?.routeKey;
  const connectionId = event.requestContext?.connectionId;
  log.info("Handling WebSocket route", { routeKey: routeKey || "$default", connectionId });

  switch (routeKey) {
    case "$connect":
      return handleConnect(event);
    case "$disconnect":
      return handleDisconnect(event);
    case "sendMessage":
      return sendMessage(event);
    case "$default":
      return handleDefaultRoute();
    default:
      return handleDefaultRoute();
  }
}

export default handler;
