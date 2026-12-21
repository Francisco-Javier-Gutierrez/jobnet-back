import type { NextFunction, Request, Response } from "express";
import type {
  APIGatewayProxyEvent,
  APIGatewayProxyHandler,
  APIGatewayProxyResult,
  Context,
} from "aws-lambda";
import { getFreshEnv } from "../../config/env";
import { newId } from "../../shared/ids";

type ExpressHandler = (req: Request, res: Response, next: NextFunction) => Promise<unknown>;

const toResHeaderValue = (value: string | number | boolean): string | number =>
  typeof value === "boolean" ? String(value) : value;

/**
 * Adapts an AWS Lambda APIGatewayProxyHandler into an Express route handler.
 * Typed boundary between Express and the Lambda contract (facade kept in middlewares/adapter).
 */
export const adaptHandler = (handler: APIGatewayProxyHandler): ExpressHandler => {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      let rawBody: string | null = null;
      if (req.body !== undefined && req.body !== null) {
        rawBody = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
      }

      const normalizedHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(req.headers)) {
        if (value !== undefined) {
          normalizedHeaders[key] = Array.isArray(value) ? value.join(", ") : String(value);
        }
      }

      const queryParams: Record<string, string> = {};
      for (const [key, value] of Object.entries(req.query)) {
        if (value !== undefined) {
          queryParams[key] = Array.isArray(value) ? String(value[0]) : String(value);
        }
      }

      const env = getFreshEnv();
      const requestWithAuthorizer = req as Request & {
        authorizer?: unknown;
        apiGateway?: { event?: { requestContext?: { authorizer?: unknown } } };
      };
      const gatewayAuthorizer =
        requestWithAuthorizer.apiGateway?.event?.requestContext?.authorizer ??
        requestWithAuthorizer.authorizer;
      const headerRequestId = req.headers["x-request-id"];
      const requestId =
        typeof headerRequestId === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(headerRequestId)
          ? headerRequestId
          : newId();

      const event: APIGatewayProxyEvent = {
        body: rawBody,
        headers: normalizedHeaders,
        multiValueHeaders: {},
        httpMethod: req.method,
        isBase64Encoded: false,
        path: req.path,
        pathParameters:
          Object.keys(req.params).length > 0 ? (req.params as Record<string, string>) : null,
        queryStringParameters: Object.keys(queryParams).length > 0 ? queryParams : null,
        multiValueQueryStringParameters: null,
        stageVariables: null,
        requestContext: {
          accountId: "123456789012",
          apiId: "jobnet-express-api",
          protocol: req.protocol,
          httpMethod: req.method,
          identity: {
            accessKey: null,
            accountId: null,
            apiKey: null,
            apiKeyId: null,
            caller: null,
            clientCert: null,
            cognitoAuthenticationProvider: null,
            cognitoAuthenticationType: null,
            cognitoIdentityId: null,
            cognitoIdentityPoolId: null,
            principalOrgId: null,
            sourceIp: req.ip || "127.0.0.1",
            user: null,
            userAgent: req.headers["user-agent"] || "",
            userArn: null,
          },
          path: req.path,
          stage: env.nodeEnv === "production" ? "prod" : env.nodeEnv,
          requestId,
          requestTimeEpoch: Date.now(),
          resourceId: "proxy",
          resourcePath: req.route?.path || req.path,
          authorizer: gatewayAuthorizer as never,
        },
        resource: req.route?.path || req.path,
      };

      const result = await handler(event, {} as Context, () => undefined);
      if (!result) {
        res.status(500).json({ error: "No response from handler" });
        return;
      }

      const response = result as APIGatewayProxyResult;
      if (response.headers) {
        const hasCorsOrigin = Boolean(res.getHeader("Access-Control-Allow-Origin"));
        for (const [key, val] of Object.entries(response.headers)) {
          if (val === undefined || key.toLowerCase() === "transfer-encoding") continue;
          if (key.toLowerCase() === "access-control-allow-origin" && hasCorsOrigin) continue;
          res.setHeader(key, toResHeaderValue(val as string | number | boolean));
        }
      }

      const statusCode = response.statusCode || 200;
      if (typeof response.body === "string") {
        try {
          return res.status(statusCode).json(JSON.parse(response.body));
        } catch {
          return res.status(statusCode).send(response.body);
        }
      }
      return res.status(statusCode).send(response.body || "");
    } catch (err) {
      return next(err);
    }
  };
};
