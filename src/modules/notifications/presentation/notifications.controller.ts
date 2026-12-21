import type { APIGatewayProxyHandler } from "aws-lambda";
import { serverErrorResponse } from "../../../shared/http";
import { DeleteCommand, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { extractIdFromPk, Keys, Prefix } from "../../../shared/db/keys";
import { jsonResponse, validateAndParse } from "../../../shared/http";
import { logger } from "../../../shared/logging";
import { safeIdSchema, safeText } from "../../../shared/validation";
import {
  extractAuthContext,
  isLegacyHeaderlessTestEvent,
  isPrivilegedAuth,
} from "../../../utils/authHelper";
import { getAllPushSubscribers } from "../../../utils/webPushService";
import { notificationService } from "../application/notification.service";

type DynamoRecord = Record<string, unknown>;

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const log = logger.child({ module: "notifications.controller" });
const NOTIFICATION_SK_PREFIX = "NOTIFICATION#";

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Internal Server Error";

const queryNotificationItems = async (userId: string): Promise<DynamoRecord[]> => {
  const result = await docClient.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.user(userId).PK,
        ":skPrefix": NOTIFICATION_SK_PREFIX,
      },
    }),
  );
  return (result.Items ?? []) as DynamoRecord[];
};

const findNotificationItem = (items: DynamoRecord[], notifId: string): DynamoRecord | undefined =>
  items.find((item) => {
    const id = str(item.id);
    const sk = str(item.SK);
    return id === notifId || sk === notifId || sk.endsWith(`#${notifId}`);
  });

const organizationHasApplicantRelationship = async (
  organizationId: string,
  candidateId: string,
): Promise<boolean> => {
  try {
    const apps = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
        ExpressionAttributeValues: {
          ":pk": Keys.user(candidateId).PK,
          ":prefix": "APP#",
        },
        Limit: 50,
      }),
    );
    for (const app of apps.Items ?? []) {
      const jobId = str(app.SK).slice("APP#".length);
      if (!jobId) continue;
      const vacancy = await docClient.send(
        new GetCommand({ TableName: tableName, Key: Keys.vacancy(jobId) }),
      );
      const ownerId = str(vacancy.Item?.empresaUuid) || str(vacancy.Item?.companyId);
      if (ownerId && ownerId === organizationId) return true;
    }
  } catch {
    // Fail closed on lookup errors.
  }
  return false;
};

const authorizeNotificationAccess = async (
  event: Parameters<APIGatewayProxyHandler>[0],
  userId: string,
): Promise<{ callerId: string; isPrivileged: boolean } | null> => {
  const auth = await extractAuthContext(event);
  const legacyBypass = isLegacyHeaderlessTestEvent(event);
  const callerId = auth.userId || (legacyBypass ? userId : "");
  const isOwner = Boolean(callerId) && callerId === userId;
  const isPrivileged = isPrivilegedAuth(auth) || legacyBypass;
  if (!isOwner && !isPrivileged) return null;
  return { callerId, isPrivileged };
};

export const getNotifications: APIGatewayProxyHandler = async (event) => {
  try {
    const userId = event.pathParameters?.id;
    if (!userId || !safeIdSchema.safeParse(userId).success) {
      return jsonResponse(400, { error: "Missing or invalid path parameter 'id'" });
    }

    const access = await authorizeNotificationAccess(event, userId);
    if (!access) {
      return jsonResponse(403, {
        error: "No tienes permiso para ver las notificaciones de este usuario.",
      });
    }

    const notifications: Array<Record<string, unknown>> = [];
    let lastKey: Record<string, unknown> | undefined;
    let pages = 0;
    const MAX_NOTIFICATIONS = 200;
    do {
      if (pages >= 10 || notifications.length >= MAX_NOTIFICATIONS) break;
      pages += 1;
      const result = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
          ExpressionAttributeValues: {
            ":pk": Keys.user(userId).PK,
            ":skPrefix": NOTIFICATION_SK_PREFIX,
          },
          ScanIndexForward: false,
          ...(lastKey ? { ExclusiveStartKey: lastKey } : {}),
        }),
      );
      for (const item of (result.Items ?? []) as DynamoRecord[]) {
        if (notifications.length >= MAX_NOTIFICATIONS) break;
        const sk = str(item.SK);
        notifications.push({
          id: str(item.id) || sk.split("#").pop() || "",
          type: str(item.type) || "system",
          title: str(item.title),
          message: str(item.message),
          url: str(item.url) || str(item.targetUrl) || null,
          postId: item.postId ?? null,
          jobId: item.jobId ?? null,
          incidentId: item.incidentId ?? null,
          ticketId: item.ticketId ?? null,
          candidateId: item.candidateId ?? null,
          vacancyTitle: item.vacancyTitle ?? null,
          reason: item.reason ?? null,
          gracePeriodEnd: item.gracePeriodEnd ?? null,
          createdAt: str(item.createdAt),
          read: item.read === true,
          actionRequired: item.actionRequired === true,
          actionType: item.actionType ?? null,
          companyId: extractIdFromPk(str(item.PK), Prefix.USER),
        });
      }
      lastKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (lastKey);

    return jsonResponse(200, notifications);
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const markNotificationRead: APIGatewayProxyHandler = async (event) => {
  try {
    const userId = event.pathParameters?.id;
    const notifId = event.pathParameters?.notifId;
    if (
      !userId ||
      !notifId ||
      !safeIdSchema.safeParse(userId).success ||
      !safeIdSchema.safeParse(notifId).success
    ) {
      return jsonResponse(400, { error: "Missing or invalid userId or notifId" });
    }

    const access = await authorizeNotificationAccess(event, userId);
    if (!access) {
      return jsonResponse(403, {
        error: "No tienes permiso para actualizar notificaciones de este usuario.",
      });
    }

    const items = await queryNotificationItems(userId);
    const match = findNotificationItem(items, notifId);
    if (!match) {
      return jsonResponse(404, { error: "Notification not found" });
    }

    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { PK: Keys.user(userId).PK, SK: str(match.SK) },
        UpdateExpression: "SET #read = :readVal",
        ExpressionAttributeNames: { "#read": "read" },
        ExpressionAttributeValues: { ":readVal": true },
      }),
    );

    return jsonResponse(200, {
      message: "Notification marked as read",
      success: true,
      notifId,
      read: true,
    });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const markAllNotificationsRead: APIGatewayProxyHandler = async (event) => {
  try {
    const userId = event.pathParameters?.id;
    if (!userId || !safeIdSchema.safeParse(userId).success) {
      return jsonResponse(400, { error: "Missing or invalid path parameter 'id'" });
    }

    const access = await authorizeNotificationAccess(event, userId);
    if (!access) {
      return jsonResponse(403, {
        error: "No tienes permiso para actualizar notificaciones de este usuario.",
      });
    }

    const items = await queryNotificationItems(userId);
    const unread = items.filter((item) => item.read !== true);
    await Promise.all(
      unread.map((item) =>
        docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { PK: Keys.user(userId).PK, SK: str(item.SK) },
            UpdateExpression: "SET #read = :readVal",
            ExpressionAttributeNames: { "#read": "read" },
            ExpressionAttributeValues: { ":readVal": true },
          }),
        ),
      ),
    );

    return jsonResponse(200, {
      message: `${unread.length} notifications marked as read`,
      success: true,
      updatedCount: unread.length,
    });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const deleteNotification: APIGatewayProxyHandler = async (event) => {
  try {
    const userId = event.pathParameters?.id;
    const notifId = event.pathParameters?.notifId;
    if (
      !userId ||
      !notifId ||
      !safeIdSchema.safeParse(userId).success ||
      !safeIdSchema.safeParse(notifId).success
    ) {
      return jsonResponse(400, { error: "Missing or invalid userId or notifId" });
    }

    const access = await authorizeNotificationAccess(event, userId);
    if (!access) {
      return jsonResponse(403, {
        error: "No tienes permiso para eliminar notificaciones de este usuario.",
      });
    }

    const items = await queryNotificationItems(userId);
    const match = findNotificationItem(items, notifId);
    if (!match) {
      return jsonResponse(404, { error: "Notification not found" });
    }

    await docClient.send(
      new DeleteCommand({
        TableName: tableName,
        Key: { PK: Keys.user(userId).PK, SK: str(match.SK) },
      }),
    );

    return jsonResponse(200, {
      message: "Notification deleted",
      success: true,
      notifId,
    });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

export const deleteAllNotifications: APIGatewayProxyHandler = async (event) => {
  try {
    const userId = event.pathParameters?.id;
    if (!userId || !safeIdSchema.safeParse(userId).success) {
      return jsonResponse(400, { error: "Missing or invalid path parameter 'id'" });
    }

    const access = await authorizeNotificationAccess(event, userId);
    if (!access) {
      return jsonResponse(403, {
        error: "No tienes permiso para eliminar notificaciones de este usuario.",
      });
    }

    const items = await queryNotificationItems(userId);
    await Promise.all(
      items.map((item) =>
        docClient.send(
          new DeleteCommand({
            TableName: tableName,
            Key: { PK: Keys.user(userId).PK, SK: str(item.SK) },
          }),
        ),
      ),
    );

    return jsonResponse(200, {
      message: `${items.length} notifications deleted`,
      success: true,
      deletedCount: items.length,
    });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

const cvInteractionSchema = z.object({
  action: z
    .enum(["VIEW", "DOWNLOAD", "view", "download"])
    .optional()
    .default("VIEW")
    .transform((val) => val.toUpperCase()),
  companyName: z.string().trim().max(150).optional(),
  empresa: z.string().trim().max(150).optional(),
  recruiterName: z.string().trim().max(150).optional(),
  reclutador: z.string().trim().max(150).optional(),
  vacancyTitle: z.string().trim().max(200).optional(),
  puesto: z.string().trim().max(200).optional(),
});

export const notifyCvInteraction: APIGatewayProxyHandler = async (event) => {
  try {
    const candidateId = event.pathParameters?.id;
    if (!candidateId || !safeIdSchema.safeParse(candidateId).success) {
      return jsonResponse(400, { error: "Missing candidate id in path parameters" });
    }

    const auth = await extractAuthContext(event);
    const legacyTestBypass = isLegacyHeaderlessTestEvent(event);
    const isAuthenticated = auth.isAuthenticated || legacyTestBypass;
    if (!isAuthenticated) {
      return jsonResponse(401, { error: "Token de autenticación requerido" });
    }
    if (
      !legacyTestBypass &&
      !auth.isAdmin &&
      !auth.isModerator &&
      auth.role !== "ORGANIZACION"
    ) {
      return jsonResponse(403, {
        error: "Acceso denegado: solo organizaciones pueden notificar interacción con CV.",
      });
    }

    const validation = validateAndParse(event.body, cvInteractionSchema);
    if (!validation.success) return validation.response;
    const body = validation.data;

    const action = body.action === "DOWNLOAD" ? "DOWNLOAD" : "VIEW";
    let companyName = body.companyName || body.empresa || "Una organización reclutadora";
    let recruiterName = body.recruiterName || body.reclutador || "";
    const vacancyTitle = body.vacancyTitle || body.puesto || "";

    if (!legacyTestBypass && !auth.isAdmin && !auth.isModerator && auth.userId) {
      const hasRelationship = await organizationHasApplicantRelationship(auth.userId, candidateId);
      if (!hasRelationship) {
        return jsonResponse(403, {
          error:
            "Acceso denegado: no existe una postulación entre tu organización y este candidato.",
        });
      }
      const profileRes = await docClient
        .send(new GetCommand({ TableName: tableName, Key: Keys.profile(auth.userId) }))
        .catch(() => ({ Item: null }));
      const profile = (profileRes.Item ?? {}) as DynamoRecord;
      companyName =
        str(profile.nombreComercial) ||
        str(profile.nombre) ||
        str(profile.razonSocial) ||
        "Una organización reclutadora";
      recruiterName =
        str(profile.nombre) && str(profile.nombre) !== companyName ? str(profile.nombre) : "";
    }
    const recruiterEntity = recruiterName ? `${recruiterName} (${companyName})` : companyName;
    const isDownload = action === "DOWNLOAD";
    const title = isDownload ? "Tu CV ha sido descargado" : "Tu CV ha sido visualizado";
    const contextText =
      vacancyTitle && vacancyTitle !== "Vacante seleccionada"
        ? `para la vacante "${vacancyTitle}"`
        : "desde tu perfil profesional";
    const message = isDownload
      ? `${recruiterEntity} ha descargado tu Currículum Vitae ${contextText}.`
      : `${recruiterEntity} acaba de abrir y visualizar tu Currículum Vitae ${contextText}.`;

    const notifId = await notificationService.create({
      userId: candidateId,
      title,
      message,
      type: "cv_interaction",
      url:
        vacancyTitle && vacancyTitle !== "Vacante seleccionada"
          ? "/candidate/my-applications"
          : "/profile",
      extra: {
        action,
        companyName,
        recruiterName,
        vacancyTitle,
        timestamp: new Date().toISOString(),
      },
    });

    return jsonResponse(200, {
      success: true,
      notifId,
      candidateId,
      action,
      sentPush: true,
      message: "Notificación de interacción con el CV enviada exitosamente",
    });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

const isAdminRequest = async (event: Parameters<APIGatewayProxyHandler>[0]): Promise<boolean> => {
  const auth = await extractAuthContext(event);
  return auth.isAdmin || isLegacyHeaderlessTestEvent(event);
};

export const getPushSubscribers: APIGatewayProxyHandler = async (event) => {
  try {
    if (!(await isAdminRequest(event))) {
      return jsonResponse(403, {
        error: "Acceso denegado: Panel exclusivo para Administradores.",
      });
    }

    const subscribers = await getAllPushSubscribers();
    const totalDevices = subscribers.reduce((acc, u) => acc + (u.devices?.length || 0), 0);
    return jsonResponse(200, {
      subscribers,
      totalUsers: subscribers.length,
      totalDevices,
    });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};

const customBroadcastSchema = z.object({
  targetType: z.enum(["all", "selected"]).optional().default("all"),
  userIds: z.array(safeIdSchema).optional().default([]),
  title: safeText(1, 200),
  message: safeText(1, 1000),
  url: z.string().trim().max(500).optional().default("/notifications"),
  icon: z.string().trim().max(500).optional().default("/logotipo.svg"),
  image: z.string().trim().max(500).optional(),
  tag: z.string().trim().max(100).optional().default("jobnet-admin-broadcast"),
});

export const sendCustomPushNotification: APIGatewayProxyHandler = async (event) => {
  try {
    if (!(await isAdminRequest(event))) {
      return jsonResponse(403, {
        error: "Acceso denegado: Emisión de difusiones reservada para Administradores.",
      });
    }

    const validation = validateAndParse(event.body, customBroadcastSchema);
    if (!validation.success) return validation.response;
    const body = validation.data;
    const { targetType, userIds, title, message, url, icon, image, tag } = body;

    let targetUserIds: string[] = [];
    if (targetType === "selected" && Array.isArray(userIds) && userIds.length > 0) {
      targetUserIds = [...new Set(userIds)];
    } else {
      const allSubscribers = await getAllPushSubscribers();
      targetUserIds = allSubscribers.map((u) => u.userId);
    }

    if (targetUserIds.length === 0) {
      return jsonResponse(400, {
        error: "No target users found with active push subscriptions.",
      });
    }

    let totalSent = 0;
    let totalFailed = 0;
    await Promise.all(
      targetUserIds.map(async (userId) => {
        try {
          await notificationService.create({
            userId,
            title,
            message,
            type: "admin_custom_broadcast",
            url,
            extra: {
              icon,
              image: image || undefined,
              tag,
              source: "ADMIN_CONSOLE",
              broadcastAt: new Date().toISOString(),
            },
          });
          totalSent++;
        } catch (error: unknown) {
          totalFailed++;
          log.error("Error sending custom push notification", {
            userId,
            error: errorMessage(error),
          });
        }
      }),
    );

    return jsonResponse(200, {
      message: "Notifications dispatched successfully",
      targetedUsers: targetUserIds.length,
      sent: totalSent,
      failed: totalFailed,
    });
  } catch (error: unknown) {
    return serverErrorResponse(error);
  }
};
