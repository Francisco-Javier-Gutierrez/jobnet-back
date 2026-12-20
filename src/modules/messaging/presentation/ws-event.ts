export interface WsEvent {
  body?: string | null;
  requestContext?: {
    connectionId?: string;
    routeKey?: string;
    stage?: string;
    domainName?: string;
    authorizer?: {
      principalId?: string;
      role?: string;
      lambda?: { principalId?: string };
    } | null;
  };
}

export interface WsResponse {
  statusCode: number;
  body: string;
}
