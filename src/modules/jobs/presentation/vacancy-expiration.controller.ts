import type { APIGatewayProxyHandler } from "aws-lambda";
import { serverErrorResponse } from "../../../shared/http";
import { jsonResponse } from "../../../shared/http";
import { extractAuthContext, isLegacyHeaderlessTestEvent } from "../../../utils/authHelper";
import { runVacancyExpirationCheck } from "../application/vacancy-expiration.service";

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
    return serverErrorResponse(error);
  }
};
