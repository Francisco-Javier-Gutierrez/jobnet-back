import type { APIGatewayProxyHandler } from "aws-lambda";
import { z } from "zod";
import { jsonResponse, validateAndParse } from "../../../shared/http";
import { safeText } from "../../../shared/validation";
import { extractAuthContext, isLegacyHeaderlessTestEvent } from "../../../utils/authHelper";
import {
  DEFAULT_TERMS,
  getStoredTerms,
  listTermsHistory,
  publishAndBroadcastTerms,
} from "../application/terms.service";

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const updateTermsSchema = z.object({
  version: z.string().trim().min(1, "Versión es requerida").max(30),
  title: z.string().trim().max(200).optional().default("Términos y Condiciones de Uso"),
  summary: safeText(5, 1000),
  effectiveDate: z.string().trim().min(4, "Fecha de entrada en vigor requerida").max(30),
  notifyUsers: z.boolean().optional().default(true),
  changelog: z.union([z.string(), z.array(z.string())]).optional(),
});

const isAdminRequest = async (
  event: Parameters<APIGatewayProxyHandler>[0],
): Promise<{ isAdmin: boolean; userId?: string }> => {
  const auth = await extractAuthContext(event);
  const isAdmin = auth.isAdmin || isLegacyHeaderlessTestEvent(event);
  return { isAdmin, userId: auth.userId };
};

export const getTermsVersion: APIGatewayProxyHandler = async () => {
  try {
    const stored = await getStoredTerms();
    return jsonResponse(200, stored ?? DEFAULT_TERMS);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const getTermsHistory: APIGatewayProxyHandler = async (event) => {
  try {
    const { isAdmin } = await isAdminRequest(event);
    if (!isAdmin) {
      return jsonResponse(403, {
        error:
          "Acceso denegado: El historial de versiones de términos es exclusivo para Administradores.",
      });
    }
    const history = await listTermsHistory();
    return jsonResponse(200, { history, total: history.length });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const updateTermsAndBroadcast: APIGatewayProxyHandler = async (event) => {
  try {
    const { isAdmin, userId } = await isAdminRequest(event);
    if (!isAdmin) {
      return jsonResponse(403, {
        error:
          "Acceso denegado: La actualización de términos y condiciones es exclusiva para Administradores.",
      });
    }

    const validation = validateAndParse(event.body, updateTermsSchema);
    if (!validation.success) return validation.response;
    const body = validation.data;

    const result = await publishAndBroadcastTerms({
      version: body.version,
      title: body.title,
      summary: body.summary,
      effectiveDate: body.effectiveDate,
      notifyUsers: body.notifyUsers,
      changelog: body.changelog || [],
      updatedBy: userId || "ADMIN",
    });

    return jsonResponse(200, {
      success: true,
      version: result.version,
      effectiveDate: result.effectiveDate,
      notifiedCount: result.notifiedCount,
      message: "Términos y condiciones actualizados exitosamente.",
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
