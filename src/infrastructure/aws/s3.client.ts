import { S3Client } from "@aws-sdk/client-s3";
import { getEnv } from "../../config/env";

let s3ClientSingleton: S3Client | null = null;

export function getS3Client(): S3Client {
  if (!s3ClientSingleton) {
    const env = getEnv();
    s3ClientSingleton = env.isOffline
      ? new S3Client({
          endpoint: "http://localhost:4569",
          region: "localhost",
          credentials: { accessKeyId: "local", secretAccessKey: "local" },
          forcePathStyle: true,
        })
      : new S3Client({ region: env.awsRegion });
  }
  return s3ClientSingleton;
}

export function resetS3ClientForTests(): void {
  s3ClientSingleton = null;
}
