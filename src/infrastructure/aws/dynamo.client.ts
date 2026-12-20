import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../config/env";
import type { RepositoryDeps } from "../../shared/db/repository";

let documentClient: DynamoDBDocumentClient | null = null;

/** Creates a DynamoDBClient honoring local/offline endpoints from validated env config. */
export function createDynamoClient(): DynamoDBClient {
  const env = getEnv();
  if (env.isOffline) {
    return new DynamoDBClient({
      endpoint: "http://localhost:8000",
      region: "localhost",
      credentials: { accessKeyId: "local", secretAccessKey: "local" },
    });
  }
  return new DynamoDBClient({ region: env.awsRegion });
}

/** Single shared DynamoDBDocumentClient for the whole process (warm Lambda friendly). */
export function getDocumentClient(): DynamoDBDocumentClient {
  if (!documentClient) {
    documentClient = DynamoDBDocumentClient.from(createDynamoClient());
  }
  return documentClient;
}

/** Default dependencies for repositories (shared client + validated table name). */
export function getRepositoryDeps(): RepositoryDeps {
  return { client: getDocumentClient(), tableName: getEnv().dynamodbTable };
}

/** Test helper: clears the singleton so the next getDocumentClient() recreates it. */
export function resetDynamoClientForTests(): void {
  documentClient = null;
}
