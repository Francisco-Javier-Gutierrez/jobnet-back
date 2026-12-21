import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import router from "./routes";
import { getEnv } from "./config/env";
import { logger } from "./shared/logging";
import { getHealthPayload, getRootPayload } from "./modules/health/presentation/health.controller";

export const app = express();

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  }),
);

const DEFAULT_PROD_ORIGINS = [
  "https://dsty3j5u0b31g.cloudfront.net",
  "https://jobnet.franciscojgh.com",
];
const LOCAL_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:3001",
  "http://127.0.0.1:3001",
];

export const isAllowedCorsOrigin = (origin: string): boolean => {
  const env = getEnv();
  const envOrigins = env.corsOrigins;
  const allowed = [...DEFAULT_PROD_ORIGINS, ...envOrigins];
  if (env.nodeEnv !== "production") {
    allowed.push(...LOCAL_ORIGINS);
  }
  return allowed.includes(origin);
};

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      return callback(null, isAllowedCorsOrigin(origin));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Amz-Date",
      "X-Api-Key",
      "X-Amz-Security-Token",
      "X-Amz-User-Agent",
      "X-User-Id",
      "X-User-Role",
      "X-User-Email",
      "X-User-Type",
      "X-User-Name",
    ],
    maxAge: 3600,
  }),
);

app.use(express.json({ limit: "15mb" }));
app.use(express.urlencoded({ extended: true, limit: "15mb" }));

app.get("/health", (_req: Request, res: Response) => {
  res.status(200).json(getHealthPayload());
});

app.get("/", (_req: Request, res: Response) => {
  res.status(200).json(getRootPayload());
});

app.use(router);

app.use((req: Request, res: Response) => {
  res.status(404).json({
    error: `Ruta no encontrada: [${req.method}] ${req.originalUrl}`,
    path: req.originalUrl,
  });
});

const errorLogger = logger.child({ module: "express.error-handler" });

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const record =
    typeof err === "object" && err !== null
      ? (err as { statusCode?: unknown; status?: unknown; message?: unknown; stack?: unknown })
      : {};
  const rawStatus =
    typeof record.statusCode === "number"
      ? record.statusCode
      : typeof record.status === "number"
        ? record.status
        : 500;
  const statusCode = rawStatus >= 400 && rawStatus < 500 ? rawStatus : 500;
  const rawMessage = typeof record.message === "string" ? record.message : "";
  const message =
    statusCode >= 500
      ? "Error interno del servidor."
      : rawMessage || "Solicitud inválida.";
  errorLogger.error("Express error handler", { statusCode, error: rawMessage });
  const env = getEnv();
  res.status(statusCode).json({
    error: message,
    ...(env.nodeEnv === "development" && typeof record.stack === "string"
      ? { stack: record.stack }
      : {}),
  });
});

export default app;
