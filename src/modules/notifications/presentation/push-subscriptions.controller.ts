import type { APIGatewayProxyHandler } from "aws-lambda";
import { getFreshEnv } from "../../../config/env";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { safeIdSchema } from "../../../shared/validation";
import {
  extractAuthContext,
  isLegacyHeaderlessTestEvent,
  isPrivilegedAuth,
} from "../../../utils/authHelper";
import { PushSubscriptionRepository } from "../infrastructure/push-subscription.repository";

interface PushSubscriptionBody {
  subscription?: {
    endpoint?: string;
    keys?: { p256dh?: string; auth?: string };
  };
  deviceName?: string;
  userAgent?: string;
  endpoint?: string;
}

const pushSubscriptions = new PushSubscriptionRepository();

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Internal Server Error";

export const savePushSubscription: APIGatewayProxyHandler = async (event) => {
  try {
    const userId = event.pathParameters?.id;
    if (!userId || !safeIdSchema.safeParse(userId).success) {
      return jsonResponse(400, { error: "Missing or invalid path parameter 'id'" });
    }

    const auth = await extractAuthContext(event);
    const legacyTestBypass = isLegacyHeaderlessTestEvent(event);
    if ((!auth.isAuthenticated || !auth.userId) && !legacyTestBypass) {
      return jsonResponse(401, { error: "No autorizado. Inicie sesión para continuar." });
    }
    if (!legacyTestBypass && auth.userId !== userId && !isPrivilegedAuth(auth)) {
      return jsonResponse(403, {
        error: "No tienes permiso para modificar las suscripciones push de otro usuario.",
      });
    }

    const parseResult = parseJsonBody<PushSubscriptionBody>(event.body);
    if (!parseResult.success) return parseResult.response;
    const body = parseResult.data;

    const { subscription, deviceName, userAgent } = body;
    if (!subscription || !subscription.endpoint || !subscription.keys) {
      return jsonResponse(400, {
        error: "Invalid push subscription object: missing endpoint or keys",
      });
    }
    const p256dh = subscription.keys.p256dh;
    const authKey = subscription.keys.auth;
    if (!p256dh || !authKey) {
      return jsonResponse(400, {
        error: "Invalid push subscription object: missing endpoint or keys",
      });
    }

    const resolvedUserAgent =
      userAgent || event.headers?.["user-agent"] || deviceName || "Dispositivo Web";
    await pushSubscriptions.save(
      userId,
      {
        endpoint: subscription.endpoint,
        keys: { p256dh, auth: authKey },
      },
      resolvedUserAgent,
    );

    return jsonResponse(200, {
      success: true,
      message: "Push subscription saved successfully",
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const deletePushSubscription: APIGatewayProxyHandler = async (event) => {
  try {
    const userId = event.pathParameters?.id;
    if (!userId || !safeIdSchema.safeParse(userId).success) {
      return jsonResponse(400, { error: "Missing or invalid path parameter 'id'" });
    }

    const auth = await extractAuthContext(event);
    const legacyTestBypass = isLegacyHeaderlessTestEvent(event);
    if ((!auth.isAuthenticated || !auth.userId) && !legacyTestBypass) {
      return jsonResponse(401, { error: "No autorizado. Inicie sesión para continuar." });
    }
    if (!legacyTestBypass && auth.userId !== userId && !isPrivilegedAuth(auth)) {
      return jsonResponse(403, {
        error: "No tienes permiso para modificar las suscripciones push de otro usuario.",
      });
    }

    const parseResult = parseJsonBody<PushSubscriptionBody>(event.body);
    if (!parseResult.success) return parseResult.response;
    const endpoint = parseResult.data?.endpoint;
    if (!endpoint) {
      return jsonResponse(400, { error: "Missing required parameter 'endpoint'" });
    }

    await pushSubscriptions.removeByEndpoint(userId, endpoint);
    return jsonResponse(200, {
      success: true,
      message: "Push subscription removed successfully",
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const getVapidPublicKey: APIGatewayProxyHandler = async () => {
  const publicKey = getFreshEnv().vapidPublicKey?.trim() || "";
  if (!publicKey) {
    return jsonResponse(503, {
      error: "Web Push no está configurado en este entorno.",
    });
  }
  return jsonResponse(200, { publicKey });
};
