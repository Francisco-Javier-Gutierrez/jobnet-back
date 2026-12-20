import { getEnv } from "../../config/env";
import { getDocumentClient } from "../../infrastructure/aws/dynamo.client";
import { buildCorsHeaders } from "../../shared/http/cors";

const env = getEnv();

export const isOffline = env.isOffline;

export const docClient = getDocumentClient();
export const tableName = env.dynamodbTable;

export const headers = buildCorsHeaders();
