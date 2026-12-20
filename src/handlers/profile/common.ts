import { getEnv } from "../../config/env";
import { getDocumentClient } from "../../infrastructure/aws/dynamo.client";
import { buildCorsHeaders } from "../../shared/http/cors";
import { enrichProfileItem } from "../../modules/identity/application/profile-presenter";
import { enrichJobItem } from "../../modules/jobs/application/vacancy-enricher";

const env = getEnv();

export const isOffline = env.isOffline;

export const docClient = getDocumentClient();
export const tableName = env.dynamodbTable;

export const headers = {
  ...buildCorsHeaders(),
  "Access-Control-Allow-Headers":
    "Content-Type,Authorization,x-user-id,x-user-role,x-user-email,x-user-type,x-user-name,X-User-Id,X-User-Role,X-User-Email,X-User-Type,X-User-Name",
  "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
};

export { enrichPostsWithRelations } from "../../modules/social/application/post-enrichment";
export { enrichJobsWithRelations } from "../../modules/jobs/application/vacancy-enrichment";
export { enrichProfileItem, enrichJobItem };
