import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { newId } from "../../../shared/ids";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import { saveAuditLog } from "../../../handlers/moderator/common";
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
  const broadcastJob = notifyUsers
    ? {
        ...Keys.termsBroadcast(version),
        version,
        summary,
        effectiveDate,
        status: "PENDING",
        notifiedCount: 0,
        createdAt: now,
        updatedAt: now,
        updatedBy,
      }
    : null;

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
          ...(broadcastJob
            ? [
                {
                  Put: {
                    TableName: tableName,
                    Item: broadcastJob,
                    ConditionExpression: "attribute_not_exists(PK)",
                  },
                },
              ]
            : []),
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

  // Notifications are fanned out asynchronously by the terms-sync worker
  // (triggered by the DynamoDB stream INSERT + scheduled retry), so the HTTP
  // request never blocks on the full user directory.
  return { version, effectiveDate, notifiedCount: 0, queued: notifyUsers };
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
  queued: boolean;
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
      queued: false,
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
      queued: false,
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
    queued: result.queued,
  };
};

export interface TermsBroadcastRunResult {
  processedJobs: number;
  notifiedCount: number;
  pending: boolean;
}

const parseBroadcastCursor = (raw: unknown): Record<string, unknown> | undefined => {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

const BROADCAST_LEASE_MS = 90_000;
const BROADCAST_PAGE_SIZE = 50;
const NOTIFICATION_CHUNK_SIZE = 15;

const isConditionalFailure = (error: unknown): boolean =>
  error instanceof Error && error.name === "ConditionalCheckFailedException";

const claimBroadcastJob = async (version: string, ownerId: string): Promise<boolean> => {
  const now = Date.now();
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.termsBroadcast(version),
        UpdateExpression:
          "SET #status = :processing, #leaseOwner = :owner, #leaseUntil = :lease, updatedAt = :u",
        ConditionExpression:
          "#status = :pending OR (#status = :processing AND (attribute_not_exists(#leaseUntil) OR #leaseUntil < :now))",
        ExpressionAttributeNames: {
          "#status": "status",
          "#leaseOwner": "leaseOwner",
          "#leaseUntil": "leaseUntil",
        },
        ExpressionAttributeValues: {
          ":processing": "PROCESSING",
          ":pending": "PENDING",
          ":owner": ownerId,
          ":lease": now + BROADCAST_LEASE_MS,
          ":now": now,
          ":u": nowIso(),
        },
      }),
    );
    return true;
  } catch (error: unknown) {
    if (isConditionalFailure(error)) return false;
    throw error;
  }
};

const updateBroadcastJob = async (
  version: string,
  ownerId: string,
  status: "PROCESSING" | "COMPLETED",
  notifiedCount: number,
  cursor: Record<string, unknown> | undefined,
): Promise<boolean> => {
  const names: Record<string, string> = {
    "#status": "status",
    "#cursor": "cursor",
    "#leaseOwner": "leaseOwner",
    "#leaseUntil": "leaseUntil",
  };
  const values: Record<string, unknown> = {
    ":status": status,
    ":count": notifiedCount,
    ":u": nowIso(),
    ":owner": ownerId,
    ":processing": "PROCESSING",
  };
  let expression = "SET #status = :status, notifiedCount = :count, updatedAt = :u";
  if (status === "PROCESSING") {
    expression += ", #leaseUntil = :lease";
    values[":lease"] = Date.now() + BROADCAST_LEASE_MS;
    if (cursor) {
      expression += ", #cursor = :cursor";
      values[":cursor"] = JSON.stringify(cursor);
    } else {
      expression += " REMOVE #cursor";
    }
  } else {
    expression +=
      ", completedAt = :completedAt REMOVE #cursor, #leaseOwner, #leaseUntil";
    values[":completedAt"] = nowIso();
  }
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.termsBroadcast(version),
        UpdateExpression: expression,
        ConditionExpression: "#leaseOwner = :owner AND #status = :processing",
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
      }),
    );
    return true;
  } catch (error: unknown) {
    if (isConditionalFailure(error)) return false;
    throw error;
  }
};

const processBroadcastJob = async (
  job: Record<string, unknown>,
  deadline: number,
): Promise<{ processed: boolean; notified: number; pending: boolean }> => {
  const version = str(job.version);
  if (!version) return { processed: false, notified: 0, pending: false };
  const ownerId = newId();
  const claimed = await claimBroadcastJob(version, ownerId);
  if (!claimed) return { processed: false, notified: 0, pending: false };

  const freshRes = await docClient.send(
    new GetCommand({ TableName: tableName, Key: Keys.termsBroadcast(version) }),
  );
  const current = (freshRes.Item ?? null) as Record<string, unknown> | null;
  if (!current) return { processed: true, notified: 0, pending: false };

  const summary = str(current.summary);
  const effectiveDate = str(current.effectiveDate);
  let notifiedCount = typeof current.notifiedCount === "number" ? current.notifiedCount : 0;
  let cursor = parseBroadcastCursor(current.cursor);
  let added = 0;

  while (true) {
    if (Date.now() >= deadline) {
      const saved = await updateBroadcastJob(
        version,
        ownerId,
        "PROCESSING",
        notifiedCount,
        cursor,
      );
      return { processed: true, notified: added, pending: saved };
    }
    const profileRes = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": Prefix.PROFILE_INDEX },
        ProjectionExpression: "PK",
        Limit: BROADCAST_PAGE_SIZE,
        ...(cursor ? { ExclusiveStartKey: cursor } : {}),
      }),
    );
    const userIds = Array.from(
      new Set(
        ((profileRes.Items ?? []) as Array<Record<string, unknown>>)
          .map((entry) => str(entry.PK).replace(/^USER#/, ""))
          .filter(Boolean),
      ),
    );
    for (let i = 0; i < userIds.length; i += NOTIFICATION_CHUNK_SIZE) {
      const chunk = userIds.slice(i, i + NOTIFICATION_CHUNK_SIZE);
      const results = await Promise.all(
        chunk.map(async (userId) => {
          try {
            const id = await notificationService.create({
              userId,
              title: `Actualización de Términos (v${version}) 📜`,
              message: summary,
              type: "TERMS_UPDATE",
              url: "/terms",
              extra: { version, effectiveDate },
            });
            return Boolean(id);
          } catch (notifErr: unknown) {
            log.warn("Error al notificar al usuario", {
              userId,
              error: notifErr instanceof Error ? notifErr.message : String(notifErr),
            });
            return false;
          }
        }),
      );
      const successCount = results.filter(Boolean).length;
      added += successCount;
      notifiedCount += successCount;
    }
    cursor = profileRes.LastEvaluatedKey as Record<string, unknown> | undefined;
    if (!cursor) {
      const saved = await updateBroadcastJob(
        version,
        ownerId,
        "COMPLETED",
        notifiedCount,
        undefined,
      );
      return { processed: true, notified: added, pending: !saved };
    }
    const saved = await updateBroadcastJob(
      version,
      ownerId,
      "PROCESSING",
      notifiedCount,
      cursor,
    );
    if (!saved) {
      log.warn("Lost terms broadcast lease while processing", { version });
      return { processed: true, notified: added, pending: true };
    }
  }
};

/**
 * Processes pending terms broadcast jobs in bounded batches. Triggered by the
 * DynamoDB stream INSERT of a broadcast job and by a scheduled EventBridge rule
 * that resumes jobs left in PROCESSING when the Lambda time budget is reached.
 * Jobs are claimed with a lease so concurrent triggers never double-send.
 */
export const processPendingTermsBroadcasts = async (options: {
  timeBudgetMs?: number;
} = {}): Promise<TermsBroadcastRunResult> => {
  const deadline = Date.now() + (options.timeBudgetMs ?? 45000);
  let processedJobs = 0;
  let notifiedCount = 0;
  let pending = false;

  try {
    const jobs: Array<Record<string, unknown>> = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;
    let pages = 0;
    do {
      if (pages >= 10) break;
      pages += 1;
      const res = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :pk",
          ExpressionAttributeValues: { ":pk": Prefix.TERMS_BROADCASTS_INDEX },
          ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
        }),
      );
      if (res.Items?.length) jobs.push(...(res.Items as Array<Record<string, unknown>>));
      exclusiveStartKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);

    const pendingJobs = jobs.filter((job) => {
      const status = str(job.status).toUpperCase();
      return status === "PENDING" || status === "PROCESSING";
    });

    for (const job of pendingJobs) {
      if (Date.now() >= deadline) {
        pending = true;
        break;
      }
      const result = await processBroadcastJob(job, deadline);
      if (result.processed) processedJobs += 1;
      notifiedCount += result.notified;
      if (result.pending) pending = true;
    }
  } catch (error: unknown) {
    log.error("Error processing pending terms broadcasts", {
      error: error instanceof Error ? error.message : String(error),
    });
    pending = true;
  }

  return { processedJobs, notifiedCount, pending };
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
