import { describe, it, expect, afterEach } from "vitest";
import {
  getEnv,
  isOfflineLocalRuntime,
  isTestRuntime,
  loadEnv,
  resetEnvCacheForTests,
} from "../../src/config/env";

const baseSource = {
  NODE_ENV: "production",
  IS_OFFLINE: "false",
  AWS_REGION: "us-east-1",
  DYNAMODB_TABLE: "JobNet-MainTable",
  S3_UPLOAD_BUCKET: "jobnet-media",
  APP_BASE_URL: "https://jobnet.example.com",
  SES_FROM_EMAIL: "noreply@jobnet.example.com",
  CORS_ORIGINS: "https://a.example.com, https://b.example.com ,",
};

describe("config/env", () => {
  afterEach(() => {
    resetEnvCacheForTests();
    delete process.env.DYNAMODB_TABLE;
    delete process.env.S3_UPLOAD_BUCKET;
    delete process.env.APP_BASE_URL;
    delete process.env.SES_FROM_EMAIL;
  });

  it("loads and transforms a valid environment", () => {
    const env = loadEnv({
      ...baseSource,
      IS_OFFLINE: "true",
      PORT: "4000",
      COGNITO_USER_POOL_ID: " us-east-1_abc ",
      COGNITO_CLIENT_ID: "",
      WS_ENDPOINT_OVERRIDE: "https://ws.example.com/prod",
      VAPID_PUBLIC_KEY: " pub ",
      VAPID_PRIVATE_KEY: "",
      AI_PROVIDER: "gemini",
      DEEPSEEK_API_KEY: " dsk ",
      UNKNOWN_VAR: "ignored",
    });

    expect(env.nodeEnv).toBe("production");
    expect(env.isProduction).toBe(true);
    expect(env.isTest).toBe(false);
    expect(env.isOffline).toBe(true);
    expect(env.port).toBe(4000);
    expect(env.awsRegion).toBe("us-east-1");
    expect(env.dynamodbTable).toBe("JobNet-MainTable");
    expect(env.s3UploadBucket).toBe("jobnet-media");
    expect(env.appBaseUrl).toBe("https://jobnet.example.com");
    expect(env.sesFromEmail).toBe("noreply@jobnet.example.com");
    expect(env.corsOrigins).toEqual(["https://a.example.com", "https://b.example.com"]);
    expect(env.cognitoUserPoolId).toBe("us-east-1_abc");
    expect(env.cognitoClientId).toBeUndefined();
    expect(env.wsEndpointOverride).toBe("https://ws.example.com/prod");
    expect(env.vapidPublicKey).toBe("pub");
    expect(env.vapidPrivateKey).toBeUndefined();
    expect(env.ai.provider).toBe("gemini");
    expect(env.ai.deepseekApiKey).toBe("dsk");
  });

  it("only treats NODE_ENV=test as test runtime when Vitest is active", () => {
    expect(isTestRuntime({ NODE_ENV: "test" })).toBe(false);
    expect(isTestRuntime({ NODE_ENV: "test", VITEST: "false" })).toBe(false);
    expect(isTestRuntime({ NODE_ENV: "production", VITEST: "true" })).toBe(false);
    expect(isTestRuntime({ NODE_ENV: "test", VITEST: "true" })).toBe(true);
    expect(isOfflineLocalRuntime({ IS_OFFLINE: "true", NODE_ENV: "production" })).toBe(false);
    expect(isOfflineLocalRuntime({ IS_OFFLINE: "true", NODE_ENV: "development" })).toBe(true);
  });

  it("applies defaults for optional environment fields", () => {
    const { PORT: _port, AWS_REGION: _region, ...minimal } = baseSource;
    const env = loadEnv(minimal);
    expect(env.nodeEnv).toBe("production");
    expect(env.port).toBe(3001);
    expect(env.awsRegion).toBe("us-east-1");
    expect(env.corsOrigins).toEqual(["https://a.example.com", "https://b.example.com"]);
    expect(env.isOffline).toBe(false);
    expect(env.wsEndpointOverride).toBeUndefined();
  });

  it("throws a descriptive error when required variables are missing or invalid", () => {
    let message = "";
    try {
      loadEnv({ NODE_ENV: "test" });
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain("Configuración de entorno inválida");
    expect(message).toContain("DYNAMODB_TABLE");
    expect(message).toContain("S3_UPLOAD_BUCKET");
    expect(message).toContain("APP_BASE_URL");
    expect(message).toContain("SES_FROM_EMAIL");

    expect(() => loadEnv({ ...baseSource, APP_BASE_URL: "not-a-url" })).toThrow(/APP_BASE_URL/);
    expect(() => loadEnv({ ...baseSource, SES_FROM_EMAIL: "not-an-email" })).toThrow(
      /SES_FROM_EMAIL/,
    );
    expect(() => loadEnv({ ...baseSource, NODE_ENV: "staging" })).toThrow(/NODE_ENV/);
    expect(() => loadEnv({ ...baseSource, IS_OFFLINE: "yes" })).toThrow(/IS_OFFLINE/);
    expect(() => loadEnv({ ...baseSource, PORT: "abc" })).toThrow(/PORT/);
    expect(() => loadEnv({ ...baseSource, WS_ENDPOINT_OVERRIDE: "not-a-url" })).toThrow(
      /WS_ENDPOINT_OVERRIDE/,
    );
  });

  it("getEnv caches process.env until resetEnvCacheForTests is called", () => {
    process.env.DYNAMODB_TABLE = "Table-A";
    process.env.S3_UPLOAD_BUCKET = "bucket-a";
    process.env.APP_BASE_URL = "https://a.example.com";
    process.env.SES_FROM_EMAIL = "a@example.com";

    const first = getEnv();
    expect(first.dynamodbTable).toBe("Table-A");

    process.env.DYNAMODB_TABLE = "Table-B";
    expect(getEnv().dynamodbTable).toBe("Table-A");

    resetEnvCacheForTests();
    expect(getEnv().dynamodbTable).toBe("Table-B");
  });
});
