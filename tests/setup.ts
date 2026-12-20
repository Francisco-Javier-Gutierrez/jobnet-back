/**
 * Baseline test environment (Vitest setupFiles).
 * Keeps tests deterministic and decoupled from a developer's local .env file.
 * Values match the legacy production defaults so existing assertions stay stable.
 */
if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = "test";
}
process.env.IS_OFFLINE = process.env.IS_OFFLINE ?? "false";
process.env.AWS_REGION = process.env.AWS_REGION || "us-east-1";
if (!process.env.VITEST) {
  process.env.VITEST = "true";
}

// Core validated config required by `src/config/env.ts` (getEnv()).
process.env.DYNAMODB_TABLE = process.env.DYNAMODB_TABLE || "jobnet-jobs-prod";
process.env.S3_UPLOAD_BUCKET = process.env.S3_UPLOAD_BUCKET || "jobnet-uploads-prod";
process.env.APP_BASE_URL = process.env.APP_BASE_URL || "https://dsty3j5u0b31g.cloudfront.net";
process.env.SES_FROM_EMAIL = process.env.SES_FROM_EMAIL || "contacto@franciscojgh.com";
