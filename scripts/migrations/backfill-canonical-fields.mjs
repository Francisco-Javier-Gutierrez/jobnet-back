#!/usr/bin/env node
/**
 * Backfill idempotente de campos canónicos (F2).
 *
 * Uso:
 *   node scripts/migrations/backfill-canonical-fields.mjs --table JobNet-MainTable            # dry-run
 *   node scripts/migrations/backfill-canonical-fields.mjs --table JobNet-MainTable --apply
 *
 * Requisitos: credenciales AWS (perfil/entorno) y variable/flag de tabla.
 * Seguridad: sin --apply solo cuenta e informa; nunca borra atributos legacy.
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const tableArgIndex = args.indexOf("--table");
const tableName =
  (tableArgIndex >= 0 ? args[tableArgIndex + 1] : undefined) || process.env.DYNAMODB_TABLE;

if (!tableName) {
  console.error("Falta --table <nombre> o la variable DYNAMODB_TABLE.");
  process.exit(1);
}

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const stats = {
  notificationsUrl: { scanned: 0, affected: 0, updated: 0 },
  applications: { scanned: 0, affected: 0, copied: 0 },
  rankings: { affected: 0, copied: 0 },
  incidents: { scanned: 0, affected: 0, updated: 0 },
};

async function scanAll(filterExpression, expressionAttributeValues) {
  const items = [];
  let exclusiveStartKey;
  do {
    const res = await client.send(
      new ScanCommand({
        TableName: tableName,
        FilterExpression: filterExpression,
        ExpressionAttributeValues: expressionAttributeValues,
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    items.push(...(res.Items ?? []));
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}

async function backfillNotifications() {
  const items = await scanAll("begins_with(SK, :prefix)", { ":prefix": "NOTIFICATION#" });
  stats.notificationsUrl.scanned = items.length;
  for (const item of items) {
    if (!item.url && item.targetUrl) {
      stats.notificationsUrl.affected += 1;
      if (apply) {
        await client.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { PK: item.PK, SK: item.SK },
            UpdateExpression: "SET #url = :url",
            ConditionExpression: "attribute_not_exists(#url)",
            ExpressionAttributeNames: { "#url": "url" },
            ExpressionAttributeValues: { ":url": item.targetUrl },
          }),
        );
        stats.notificationsUrl.updated += 1;
      }
    }
  }
}

async function copyIfAbsent(targetTable, sourceItem, newPk, newSk) {
  const existing = await client.send(
    new GetCommand({ TableName: targetTable, Key: { PK: newPk, SK: newSk } }),
  );
  if (existing.Item) return false;
  if (apply) {
    const { PK: _pk, SK: _sk, ...rest } = sourceItem;
    await client.send(
      new PutCommand({
        TableName: targetTable,
        Item: { ...rest, PK: newPk, SK: newSk },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
  }
  return true;
}

async function backfillApplicationsAndRankings() {
  const jobItems = await scanAll("begins_with(PK, :jobPrefix)", { ":jobPrefix": "JOB#" });
  stats.applications.scanned = jobItems.length;
  for (const item of jobItems) {
    const jobId = String(item.PK).slice("JOB#".length);
    if (item.SK === "AI_RANKING" || item.SK === "AI_COOLDOWN") {
      stats.rankings.affected += 1;
      if (await copyIfAbsent(tableName, item, `VACANCY#${jobId}`, item.SK)) {
        stats.rankings.copied += 1;
      }
      continue;
    }
    if (String(item.SK).startsWith("APP#")) {
      stats.applications.affected += 1;
      if (await copyIfAbsent(tableName, item, `VACANCY#${jobId}`, item.SK)) {
        stats.applications.copied += 1;
      }
    }
  }
}

async function backfillIncidentIndex() {
  const items = await scanAll("SK = :sk AND begins_with(PK, :prefix)", {
    ":sk": "METADATA",
    ":prefix": "INCIDENT#",
  });
  stats.incidents.scanned = items.length;
  for (const item of items) {
    if (item.GSI1PK) continue;
    const status = String(item.status || item.estatus || "PENDIENTE").toUpperCase();
    const createdAt = item.createdAt || item.fechaCreacion || "";
    if (!createdAt) continue;
    stats.incidents.affected += 1;
    if (apply) {
      await client.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: item.PK, SK: item.SK },
          UpdateExpression: "SET GSI1PK = :gpk, GSI1SK = :gsk, #status = :status",
          ConditionExpression: "attribute_not_exists(GSI1PK)",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":gpk": "INCIDENTS",
            ":gsk": `STATUS#${status}#${createdAt}`,
            ":status": status,
          },
        }),
      );
      stats.incidents.updated += 1;
    }
  }
}

try {
  await backfillNotifications();
  await backfillApplicationsAndRankings();
  await backfillIncidentIndex();
  console.log(
    JSON.stringify({ mode: apply ? "APPLY" : "DRY_RUN", table: tableName, stats }, null, 2),
  );
  if (!apply) {
    console.log("Dry-run completado. Repite con --apply para escribir los cambios.");
  }
} catch (error) {
  console.error("Backfill falló:", error);
  process.exitCode = 1;
}
