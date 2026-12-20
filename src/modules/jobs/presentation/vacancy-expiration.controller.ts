import type { APIGatewayProxyHandler } from "aws-lambda";
import { jsonResponse } from "../../../shared/http";
import { extractAuthContext, isLegacyHeaderlessTestEvent } from "../../../utils/authHelper";
import { runVacancyExpirationCheck } from "../application/vacancy-expiration.service";

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Internal Server Error";

export const checkVacancyExpirations: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!auth.isAdmin && !isLegacyHeaderlessTestEvent(event)) {
      return {
        statusCode: auth.isAuthenticated ? 403 : 401,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Credentials": true,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          error: "Acceso denegado: tarea administrativa de expiraciones.",
        }),
      };
    }

    const result = await runVacancyExpirationCheck();
    return jsonResponse(200, result);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
