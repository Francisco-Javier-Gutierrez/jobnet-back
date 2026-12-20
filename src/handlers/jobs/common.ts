import type { S3Client } from "@aws-sdk/client-s3";
import type { SESClient } from "@aws-sdk/client-ses";
import { getEnv } from "../../config/env";
import { getDocumentClient } from "../../infrastructure/aws/dynamo.client";
import { getS3Client } from "../../infrastructure/aws/s3.client";
import { getSesClient } from "../../infrastructure/aws/ses.client";
import { buildCorsHeaders } from "../../shared/http/cors";
import { enrichJobItem } from "../../modules/jobs/application/vacancy-enricher";

const env = getEnv();

export const isOffline = env.isOffline;

export const docClient = getDocumentClient();

export { getS3Client };

export const s3Client = new Proxy({} as S3Client, {
  get: (_, prop) => (getS3Client() as any)[prop],
});

export { getSesClient };

export const sesClient = new Proxy({} as SESClient, {
  get: (_, prop) => (getSesClient() as any)[prop],
});

export const tableName = env.dynamodbTable;
export const bucketName = env.s3UploadBucket;

export const headers = buildCorsHeaders();

export { enrichJobItem };
