import { z } from "zod";

/**
 * Single source of truth for environment configuration.
 * - `loadEnv(source)` is pure (testable) and validates with Zod.
 * - `getEnv()` lazily parses and caches `process.env` (fail-fast on first use).
 *
 * Rules:
 * - No other module in `src/config`, `src/shared`, `src/modules` may read `process.env`.
 * - Core variables have no production fallbacks: a missing value is a startup/configuration error.
 */

const booleanFlag = z.enum(["true", "false"]).transform((value) => value === "true");

const optionalTrimmed = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  });

const optionalUrl = z
  .string()
  .optional()
  .transform((value, ctx) => {
    const trimmed = value?.trim();
    if (!trimmed) return undefined;
    try {
      return new URL(trimmed).toString();
    } catch {
      ctx.addIssue({ code: "custom", message: `URL inválida: ${trimmed}` });
      return z.NEVER;
    }
  });

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  IS_OFFLINE: z.enum(["true", "false"]).default("false"),
  PORT: z.coerce.number().int().positive().max(65535).default(3001),
  AWS_REGION: z.string().trim().min(1).default("us-east-1"),

  // Core persistence / app configuration (required, no production fallbacks)
  DYNAMODB_TABLE: z.string().trim().min(1, "DYNAMODB_TABLE es requerido"),
  S3_UPLOAD_BUCKET: z.string().trim().min(1, "S3_UPLOAD_BUCKET es requerido"),
  APP_BASE_URL: z.string().trim().url("APP_BASE_URL debe ser una URL válida"),
  SES_FROM_EMAIL: z.string().trim().email("SES_FROM_EMAIL debe ser un correo válido"),
  CORS_ORIGINS: z.string().optional().default(""),

  // Identity / API Gateway
  COGNITO_USER_POOL_ID: optionalTrimmed,
  COGNITO_CLIENT_ID: optionalTrimmed,
  STAGE: optionalTrimmed,
  WS_API_ID: optionalTrimmed,
  WS_ENDPOINT_OVERRIDE: optionalUrl,

  // Web Push
  VAPID_SUBJECT: optionalTrimmed,
  VAPID_PUBLIC_KEY: optionalTrimmed,
  VAPID_PRIVATE_KEY: optionalTrimmed,

  // AI providers (optional; consumed through a dedicated adapter layer)
  AI_PROVIDER: optionalTrimmed,
  AI_API_KEY: optionalTrimmed,
  AI_API_URL: optionalUrl,
  AI_MODERATION_PROVIDER: optionalTrimmed,
  AI_MODERATION_MODEL: optionalTrimmed,
  AI_MODERATION_API_KEY: optionalTrimmed,
  AI_MODERATION_API_URL: optionalUrl,
  AI_REASONING_PROVIDER: optionalTrimmed,
  AI_REASONING_MODEL: optionalTrimmed,
  AI_REASONING_API_KEY: optionalTrimmed,
  AI_REASONING_API_URL: optionalUrl,
  AI_RANKING_MODEL: optionalTrimmed,
  DEEPSEEK_API_KEY: optionalTrimmed,
  DEEPSEEK_API_URL: optionalUrl,
  DEEPSEEK_MODEL: optionalTrimmed,
  DEEPSEEK_MODERATION_MODEL: optionalTrimmed,
  DEEPSEEK_REASONING_MODEL: optionalTrimmed,
  GEMINI_API_KEY: optionalTrimmed,
  GEMINI_API_URL: optionalUrl,
  GEMINI_MODEL: optionalTrimmed,
  GEMINI_MODERATION_MODEL: optionalTrimmed,
  GEMINI_REASONING_MODEL: optionalTrimmed,
  GOOGLE_AI_KEY: optionalTrimmed,
});

export interface AiEnv {
  provider?: string;
  apiKey?: string;
  apiUrl?: string;
  moderationProvider?: string;
  moderationModel?: string;
  moderationApiKey?: string;
  moderationApiUrl?: string;
  reasoningProvider?: string;
  reasoningModel?: string;
  reasoningApiKey?: string;
  reasoningApiUrl?: string;
  rankingModel?: string;
  deepseekApiKey?: string;
  deepseekApiUrl?: string;
  deepseekModel?: string;
  deepseekModerationModel?: string;
  deepseekReasoningModel?: string;
  geminiApiKey?: string;
  geminiApiUrl?: string;
  geminiModel?: string;
  geminiModerationModel?: string;
  geminiReasoningModel?: string;
  googleAiKey?: string;
}

const FreshAiEnvSchema = z.object({
  AI_PROVIDER: optionalTrimmed,
  AI_API_KEY: optionalTrimmed,
  AI_API_URL: optionalTrimmed,
  AI_MODERATION_PROVIDER: optionalTrimmed,
  AI_MODERATION_MODEL: optionalTrimmed,
  AI_MODERATION_API_KEY: optionalTrimmed,
  AI_MODERATION_API_URL: optionalTrimmed,
  AI_REASONING_PROVIDER: optionalTrimmed,
  AI_REASONING_MODEL: optionalTrimmed,
  AI_REASONING_API_KEY: optionalTrimmed,
  AI_REASONING_API_URL: optionalTrimmed,
  AI_RANKING_MODEL: optionalTrimmed,
  DEEPSEEK_API_KEY: optionalTrimmed,
  DEEPSEEK_API_URL: optionalTrimmed,
  DEEPSEEK_MODEL: optionalTrimmed,
  DEEPSEEK_MODERATION_MODEL: optionalTrimmed,
  DEEPSEEK_REASONING_MODEL: optionalTrimmed,
  GEMINI_API_KEY: optionalTrimmed,
  GEMINI_API_URL: optionalTrimmed,
  GEMINI_MODEL: optionalTrimmed,
  GEMINI_MODERATION_MODEL: optionalTrimmed,
  GEMINI_REASONING_MODEL: optionalTrimmed,
  GOOGLE_AI_KEY: optionalTrimmed,
});

type FreshAiEnvRaw = z.infer<typeof FreshAiEnvSchema>;

function mapAiEnv(raw: FreshAiEnvRaw): AiEnv {
  return {
    provider: raw.AI_PROVIDER,
    apiKey: raw.AI_API_KEY,
    apiUrl: raw.AI_API_URL,
    moderationProvider: raw.AI_MODERATION_PROVIDER,
    moderationModel: raw.AI_MODERATION_MODEL,
    moderationApiKey: raw.AI_MODERATION_API_KEY,
    moderationApiUrl: raw.AI_MODERATION_API_URL,
    reasoningProvider: raw.AI_REASONING_PROVIDER,
    reasoningModel: raw.AI_REASONING_MODEL,
    reasoningApiKey: raw.AI_REASONING_API_KEY,
    reasoningApiUrl: raw.AI_REASONING_API_URL,
    rankingModel: raw.AI_RANKING_MODEL,
    deepseekApiKey: raw.DEEPSEEK_API_KEY,
    deepseekApiUrl: raw.DEEPSEEK_API_URL,
    deepseekModel: raw.DEEPSEEK_MODEL,
    deepseekModerationModel: raw.DEEPSEEK_MODERATION_MODEL,
    deepseekReasoningModel: raw.DEEPSEEK_REASONING_MODEL,
    geminiApiKey: raw.GEMINI_API_KEY,
    geminiApiUrl: raw.GEMINI_API_URL,
    geminiModel: raw.GEMINI_MODEL,
    geminiModerationModel: raw.GEMINI_MODERATION_MODEL,
    geminiReasoningModel: raw.GEMINI_REASONING_MODEL,
    googleAiKey: raw.GOOGLE_AI_KEY,
  };
}

export interface AppEnv {
  nodeEnv: "development" | "test" | "production";
  isProduction: boolean;
  isTest: boolean;
  isOffline: boolean;
  port: number;
  awsRegion: string;
  dynamodbTable: string;
  s3UploadBucket: string;
  appBaseUrl: string;
  corsOrigins: string[];
  sesFromEmail: string;
  cognitoUserPoolId?: string;
  cognitoClientId?: string;
  stage?: string;
  wsApiId?: string;
  wsEndpointOverride?: string;
  vapidSubject?: string;
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  ai: AiEnv;
}

export function loadEnv(source: Record<string, string | undefined> = process.env): AppEnv {
  const parsed = EnvSchema.safeParse(source);

  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Configuración de entorno inválida: ${problems}`);
  }

  const raw = parsed.data;
  const isOffline = booleanFlag.parse(raw.IS_OFFLINE);

  return {
    nodeEnv: raw.NODE_ENV,
    isProduction: raw.NODE_ENV === "production",
    isTest: raw.NODE_ENV === "test",
    isOffline,
    port: raw.PORT,
    awsRegion: raw.AWS_REGION,
    dynamodbTable: raw.DYNAMODB_TABLE,
    s3UploadBucket: raw.S3_UPLOAD_BUCKET,
    appBaseUrl: raw.APP_BASE_URL,
    corsOrigins: raw.CORS_ORIGINS.split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    sesFromEmail: raw.SES_FROM_EMAIL,
    cognitoUserPoolId: raw.COGNITO_USER_POOL_ID,
    cognitoClientId: raw.COGNITO_CLIENT_ID,
    stage: raw.STAGE,
    wsApiId: raw.WS_API_ID,
    wsEndpointOverride: raw.WS_ENDPOINT_OVERRIDE,
    vapidSubject: raw.VAPID_SUBJECT,
    vapidPublicKey: raw.VAPID_PUBLIC_KEY,
    vapidPrivateKey: raw.VAPID_PRIVATE_KEY,
    ai: mapAiEnv(raw),
  };
}

let cachedEnv: AppEnv | null = null;

/** Lazily parses and caches `process.env`. Throws a descriptive error if invalid. */
export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = loadEnv(process.env);
  }
  return cachedEnv;
}

/**
 * True only when running under the Vitest runner. `NODE_ENV=test` alone is
 * never enough: a misconfigured production deployment must not activate
 * test-only auth shortcuts.
 */
export function isTestRuntime(
  source: Record<string, string | undefined> = process.env,
): boolean {
  return source.NODE_ENV === "test" && source.VITEST === "true";
}

/**
 * Local offline development mode. Explicitly disabled when NODE_ENV=production
 * so a stray IS_OFFLINE=true cannot enable local auth fallbacks in production.
 */
export function isOfflineLocalRuntime(
  source: Record<string, string | undefined> = process.env,
): boolean {
  return source.IS_OFFLINE === "true" && source.NODE_ENV !== "production";
}

/** Test helper: clears the cached environment so the next `getEnv()` re-parses `process.env`. */
export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}

/**
 * Fresh AI-only environment snapshot (does not require core variables).
 * Used by AI provider adapters that resolve provider/model/key dynamically per request.
 */
export function getFreshAiEnv(): AiEnv {
  const parsed = FreshAiEnvSchema.safeParse(process.env);
  return parsed.success ? mapAiEnv(parsed.data) : {};
}

/**
 * Re-parses `process.env` without using the cached snapshot.
 * Use only for low-frequency runtime checks whose values may change between tests
 * (e.g. VAPID public key exposure or account-deletion Cognito configuration).
 */
export function getFreshEnv(): AppEnv {
  return loadEnv(process.env);
}

/**
 * Returns the configured DynamoDB table name, or undefined when it is absent/empty.
 * Used by Cognito triggers that historically tolerated missing DYNAMODB_TABLE in local tests.
 */
export function getOptionalDynamoDbTable(): string | undefined {
  const value = process.env.DYNAMODB_TABLE?.trim();
  return value ? value : undefined;
}
