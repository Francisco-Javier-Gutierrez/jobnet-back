export interface WsEvent {
  body?: string | null;
  requestContext?: {
    connectionId?: string;
    routeKey?: string;
    stage?: string;
    domainName?: string;
    authorizer?: {
      principalId?: string;
      sub?: string;
      role?: string;
      email?: string;
      scopes?: string;
      lambda?: { principalId?: string; role?: string };
    } | null;
  };
}

export interface WsResponse {
  statusCode: number;
  body: string;
}
