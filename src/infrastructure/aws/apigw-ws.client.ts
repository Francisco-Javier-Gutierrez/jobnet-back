import { ApiGatewayManagementApiClient } from "@aws-sdk/client-apigatewaymanagementapi";

const clients = new Map<string, ApiGatewayManagementApiClient>();

/** Returns a cached API Gateway Management API client for the given WebSocket endpoint. */
export function getApiGatewayManagementClient(endpoint: string): ApiGatewayManagementApiClient {
  let client = clients.get(endpoint);
  if (!client) {
    client = new ApiGatewayManagementApiClient({ endpoint });
    clients.set(endpoint, client);
  }
  return client;
}

/** Test helper: clears cached API Gateway Management API clients. */
export function resetApiGatewayManagementClientForTests(): void {
  clients.clear();
}
