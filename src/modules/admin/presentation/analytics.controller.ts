import type { APIGatewayProxyHandler } from "aws-lambda";
import { getFreshEnv } from "../../../config/env";
import { jsonResponse } from "../../../shared/http";
import { logger } from "../../../shared/logging";
import { extractAuthContext } from "../../../utils/authHelper";
import { buildAdminAnalytics } from "../application/analytics.service";

const log = logger.child({ module: "admin.analytics" });

const fallbackErrorMessage = "Error al generar el panel de analítica avanzada.";

const errorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return fallbackErrorMessage;
};

export const getAdminAnalytics: APIGatewayProxyHandler = async (event) => {
  try {
    // 1. Role verification: ONLY ADMIN allowed via verified auth context.
    // In production the identity must come from Cognito claims or a verified JWT;
    // spoofable x-user-role headers are only accepted in local/test environments.
    const auth = await extractAuthContext(event);
    const hasVerifiedIdentity = auth.authSource === "authorizer" || auth.authSource === "jwt";
    const requiresVerifiedIdentity = getFreshEnv().isProduction;

    if (!auth.isAdmin || (requiresVerifiedIdentity && !hasVerifiedIdentity)) {
      return jsonResponse(403, {
        error: "Acceso denegado: Panel de analítica exclusivo para Administradores.",
      });
    }

    const targetRegion = event.queryStringParameters?.region || "ALL";
    const analytics = await buildAdminAnalytics(targetRegion);

    return jsonResponse(200, {
      success: true,
      timestamp: new Date().toISOString(),
      warnings: analytics.warnings,
      data: analytics.data,
    });
  } catch (error: unknown) {
    const message = errorMessage(error);
    log.error("Error generating admin analytics", { error: message });
    return jsonResponse(500, { error: message });
  }
};
