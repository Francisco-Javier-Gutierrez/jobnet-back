import { GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import { saveAuditLog } from "../../../handlers/moderator/common";
import { getAllPushSubscribers } from "../../../utils/webPushService";
import { notificationService } from "../../notifications/application/notification.service";

export const DEFAULT_TERMS = {
  version: "1.1.0",
  title: "Términos y Condiciones de Uso",
  summary:
    "Actualización sobre eliminación de cuenta, correo de confirmación y verificación de contraseña para cuentas nativas, vinculadas y exclusivas con Google.",
  effectiveDate: "2026-11-29",
  updatedAt: "2026-11-29T00:00:00.000Z",
  updatedBy: "SYSTEM",
  changelog: [
    "Se agregó la cláusula 3.2 sobre eliminación permanente de cuenta y correo de despedida.",
    "Se exige contraseña actual de JobNet para eliminar cuentas nativas y vinculadas con Google Link.",
    "Se aclara el tratamiento técnico para sesiones exclusivas con Google Sign-In sin contraseña local.",
  ],
};

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const log = logger.child({ module: "admin.terms" });
const str = (value: unknown): string => (typeof value === "string" ? value : "");

export const compareSemver = (a: string = "0.0.0", b: string = "0.0.0"): number => {
  const partsA = a
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  const partsB = b
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  const maxLen = Math.max(partsA.length, partsB.length, 3);
  for (let i = 0; i < maxLen; i++) {
    const va = partsA[i] || 0;
    const vb = partsB[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
};

const getAllRegisteredUserIds = async (): Promise<string[]> => {
  const userIds = new Set<string>();
  try {
    let exclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const profileRes = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :pk",
          ExpressionAttributeValues: { ":pk": Prefix.PROFILE_INDEX },
          ProjectionExpression: "PK",
          ExclusiveStartKey: exclusiveStartKey,
        }),
      );
      for (const item of (profileRes.Items ?? []) as Array<Record<string, unknown>>) {
        const uid = str(item.PK).replace(/^USER#/, "");
        if (uid) userIds.add(uid);
      }
      exclusiveStartKey = profileRes.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);
  } catch (profErr: unknown) {
    log.warn("Error al consultar perfiles registrados para notificación de términos", {
      error: profErr instanceof Error ? profErr.message : String(profErr),
    });
  }

  try {
    const subscribers = await getAllPushSubscribers();
    for (const sub of subscribers || []) {
      if (sub.userId) userIds.add(sub.userId);
    }
  } catch (subErr: unknown) {
    log.warn("Error al obtener suscriptores push para notificación de términos", {
      error: subErr instanceof Error ? subErr.message : String(subErr),
    });
  }

  return Array.from(userIds);
};

export interface PublishTermsParams {
  version: string;
  title: string;
  summary: string;
  effectiveDate: string;
  notifyUsers: boolean;
  changelog?: string[] | string;
  updatedBy: string;
}

export class TermsVersionConflictError extends Error {
  readonly code = "TERMS_VERSION_CONFLICT";
  constructor(message: string) {
    super(message);
    this.name = "TermsVersionConflictError";
  }
}

const isTransactionConditionalFailure = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === "TransactionCanceledException" || name === "ConditionalCheckFailedException";
};

const persistTermsAndBroadcast = async (
  params: PublishTermsParams,
  expectedCurrentVersion?: string,
) => {
  const {
    version,
    title,
    summary,
    effectiveDate,
    notifyUsers,
    changelog = [],
    updatedBy,
  } = params;
  const now = nowIso();
  const item = {
    ...Keys.termsCurrent(),
    version,
    title,
    summary,
    effectiveDate,
    changelog,
    updatedAt: now,
    updatedBy,
  };
  const versionItem = { ...item, ...Keys.termsVersion(now) };

  try {
    await docClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: tableName,
              Item: item,
              ...(expectedCurrentVersion
                ? {
                    ConditionExpression: "version = :expectedVersion",
                    ExpressionAttributeValues: { ":expectedVersion": expectedCurrentVersion },
                  }
                : { ConditionExpression: "attribute_not_exists(PK)" }),
            },
          },
          {
            Put: {
              TableName: tableName,
              Item: versionItem,
              ConditionExpression: "attribute_not_exists(PK)",
            },
          },
        ],
      }),
    );
  } catch (error: unknown) {
    if (isTransactionConditionalFailure(error)) {
      throw new TermsVersionConflictError(
        "La versión de términos cambió durante la publicación. Vuelve a intentarlo con la versión vigente.",
      );
    }
    throw error;
  }

  await saveAuditLog({
    targetId: `TERMS_${version}`,
    targetType: "ORGANIZACION",
    action: "ACTUALIZACION_TERMINOS_Y_CONDICIONES",
    reason: `Actualización de Términos a versión ${version}: ${summary}`,
    executorId: updatedBy,
  });

  let notifiedCount = 0;
  if (notifyUsers) {
    const userIds = await getAllRegisteredUserIds();
    const chunkSize = 15;
    for (let i = 0; i < userIds.length; i += chunkSize) {
      const chunk = userIds.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map(async (userId) => {
          try {
            await notificationService.create({
              userId,
              title: `Actualización de Términos (v${version}) 📜`,
              message: summary,
              type: "TERMS_UPDATE",
              url: "/terms",
              extra: { version, effectiveDate },
            });
            notifiedCount++;
          } catch (notifErr: unknown) {
            log.warn("Error al notificar al usuario", {
              userId,
              error: notifErr instanceof Error ? notifErr.message : String(notifErr),
            });
          }
        }),
      );
    }
  }

  return { version, effectiveDate, notifiedCount };
};

export const publishAndBroadcastTerms = async (params: PublishTermsParams) => {
  const currentRes = await docClient.send(
    new GetCommand({ TableName: tableName, Key: Keys.termsCurrent() }),
  );
  const currentItem = (currentRes?.Item ?? null) as Record<string, unknown> | null;
  const currentVersion = currentItem?.version ? String(currentItem.version) : "0.0.0";

  if (currentItem && compareSemver(params.version, currentVersion) <= 0) {
    throw new TermsVersionConflictError(
      `La versión ${params.version} debe ser mayor a la versión publicada actual (${currentVersion}).`,
    );
  }

  return persistTermsAndBroadcast(params, currentItem ? currentVersion : undefined);
};

export const syncPublishedTerms = async (): Promise<{
  synced: boolean;
  alreadyUpToDate: boolean;
  version: string;
  notifiedCount: number;
}> => {
  const currentRes = await docClient.send(
    new GetCommand({ TableName: tableName, Key: Keys.termsCurrent() }),
  );
  const currentItem = (currentRes.Item ?? null) as Record<string, unknown> | null;
  const currentVersion = currentItem?.version ? String(currentItem.version) : "0.0.0";

  if (currentItem && compareSemver(DEFAULT_TERMS.version, currentVersion) <= 0) {
    return {
      synced: false,
      alreadyUpToDate: true,
      version: currentVersion,
      notifiedCount: 0,
    };
  }

  const historyRes = await docClient.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.termsCurrent().PK,
        ":skPrefix": "VERSION#",
      },
      ProjectionExpression: "version",
    }),
  );
  const alreadyRecorded = ((historyRes.Items ?? []) as Array<Record<string, unknown>>).some(
    (entry) => String(entry.version || "") === DEFAULT_TERMS.version,
  );
  if (alreadyRecorded) {
    return {
      synced: false,
      alreadyUpToDate: true,
      version: currentVersion,
      notifiedCount: 0,
    };
  }

  const result = await persistTermsAndBroadcast(
    {
      version: DEFAULT_TERMS.version,
      title: DEFAULT_TERMS.title,
      summary: DEFAULT_TERMS.summary,
      effectiveDate: DEFAULT_TERMS.effectiveDate,
      notifyUsers: true,
      changelog: DEFAULT_TERMS.changelog,
      updatedBy: "SYSTEM_AUTO_DEPLOY",
    },
    currentItem ? currentVersion : undefined,
  );

  return {
    synced: true,
    alreadyUpToDate: false,
    version: result.version,
    notifiedCount: result.notifiedCount,
  };
};

export async function getStoredTerms(): Promise<Record<string, unknown> | null> {
  const result = await docClient.send(
    new GetCommand({ TableName: tableName, Key: Keys.termsCurrent() }),
  );
  return (result.Item as Record<string, unknown> | undefined) ?? null;
}

export async function listTermsHistory(): Promise<Array<Record<string, unknown>>> {
  const result = await docClient.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.termsCurrent().PK,
        ":skPrefix": "VERSION#",
      },
      ScanIndexForward: false,
    }),
  );
  return (result.Items ?? []) as Array<Record<string, unknown>>;
}
