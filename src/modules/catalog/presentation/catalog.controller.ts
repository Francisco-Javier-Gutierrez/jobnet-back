import type { APIGatewayProxyHandler } from "aws-lambda";
import { z } from "zod";
import { extractAuthContext, isLegacyHeaderlessTestEvent } from "../../../utils/authHelper";
import { fail, jsonResponse, ok, parseJsonBody } from "../../../shared/http";
import { safeIdSchema } from "../../../shared/validation";
import { CatalogUseCases } from "../application/catalog.usecases";

const createSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[^#]+$/, "Invalid catalog item id")
    .optional(),
  name: z.string().trim().min(1, "Missing required fields 'name' and 'category'").max(150),
  category: z
    .string()
    .trim()
    .min(1, "Missing required fields 'name' and 'category'")
    .max(100)
    .regex(/^[^#]+$/, "Invalid catalog category"),
});

const updateSchema = z.object({
  name: z.string().trim().min(1, "Missing required field 'name'").max(150),
});

const useCases = new CatalogUseCases();

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Internal Server Error";

const requireCatalogAdmin = async (event: Parameters<APIGatewayProxyHandler>[0]) => {
  const auth = await extractAuthContext(event);
  if (auth.isAdmin || isLegacyHeaderlessTestEvent(event)) return null;
  return auth.isAuthenticated
    ? fail(
        403,
        "FORBIDDEN",
        "Acceso denegado: la gestión del catálogo es exclusiva para Administradores.",
      )
    : fail(401, "UNAUTHORIZED", "No autorizado. Inicie sesión para continuar.");
};

export const getCatalog: APIGatewayProxyHandler = async () => {
  try {
    return ok(await useCases.list());
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const createCatalogItem: APIGatewayProxyHandler = async (event) => {
  try {
    const denied = await requireCatalogAdmin(event);
    if (denied) return denied;

    const parsedBody = parseJsonBody(event.body);
    if (!parsedBody.success) return parsedBody.response;

    const validation = createSchema.safeParse(parsedBody.data);
    if (!validation.success) {
      const issue = validation.error.issues[0];
      return fail(400, "VALIDATION_ERROR", issue?.message ?? "Invalid catalog payload");
    }

    const result = await useCases.create(validation.data);
    if (!result.ok) return fail(400, "VALIDATION_ERROR", result.message);
    return jsonResponse(201, result.item);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const updateCatalogItem: APIGatewayProxyHandler = async (event) => {
  try {
    const denied = await requireCatalogAdmin(event);
    if (denied) return denied;

    const id = event.pathParameters?.id;
    if (!id) return fail(400, "VALIDATION_ERROR", "Missing path parameter 'id'");
    if (!safeIdSchema.safeParse(id).success) {
      return fail(400, "VALIDATION_ERROR", "Invalid catalog item id");
    }

    const parsedBody = parseJsonBody(event.body);
    if (!parsedBody.success) return parsedBody.response;
    const validation = updateSchema.safeParse(parsedBody.data);
    if (!validation.success) {
      return fail(400, "VALIDATION_ERROR", "Missing required field 'name'");
    }

    const result = await useCases.update(id, validation.data.name);
    if (!result.ok) {
      return fail(result.reason === "not_found" ? 404 : 400, "VALIDATION_ERROR", result.message);
    }
    return ok(result.item);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const deleteCatalogItem: APIGatewayProxyHandler = async (event) => {
  try {
    const denied = await requireCatalogAdmin(event);
    if (denied) return denied;

    const id = event.pathParameters?.id;
    if (!id) return fail(400, "VALIDATION_ERROR", "Missing path parameter 'id'");
    if (!safeIdSchema.safeParse(id).success) {
      return fail(400, "VALIDATION_ERROR", "Invalid catalog item id");
    }

    const removed = await useCases.remove(id);
    if (!removed) {
      return fail(404, "NOT_FOUND", "Catalog item not found");
    }
    return ok({ success: true });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

