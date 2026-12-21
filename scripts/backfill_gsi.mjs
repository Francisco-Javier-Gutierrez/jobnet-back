import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand, BatchWriteCommand } from "@aws-sdk/lib-dynamodb";

const client = new DynamoDBClient({ region: process.env.AWS_REGION || "us-east-1" });
const docClient = DynamoDBDocumentClient.from(client);

const TABLE_NAME = process.env.DYNAMODB_TABLE || "";
const APPLY = process.argv.includes("--apply");
if (!TABLE_NAME) {
  console.error("Define DYNAMODB_TABLE explícitamente antes de ejecutar el backfill.");
  process.exit(1);
}

const ROLE_ALIASES = {
  CANDIDATE: "CANDIDATO",
  EMPRESA: "ORGANIZACION",
  ORGANIZATION: "ORGANIZACION",
  MODERADOR: "MODERATOR",
};
const normalizeRole = (value) => {
  const raw = String(value || "UNKNOWN").trim().toUpperCase();
  return ROLE_ALIASES[raw] || raw;
};
const STATUS_ALIASES = {
  ACTIVA: "ACTIVO",
  SUSPENDIDO: "SUSPENDIDA",
  SUSPENDED: "SUSPENDIDA",
};
const normalizeStatus = (value) => {
  const raw = String(value || "ACTIVO").trim().toUpperCase();
  return STATUS_ALIASES[raw] || raw;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function batchWrite(batch) {
  let pending = batch;
  let written = 0;
  for (let attempt = 0; attempt < 5 && pending.length > 0; attempt += 1) {
    const response = await docClient.send(
      new BatchWriteCommand({
        RequestItems: {
          [TABLE_NAME]: pending,
        },
      }),
    );
    const unprocessed = response?.UnprocessedItems?.[TABLE_NAME] || [];
    written += pending.length - unprocessed.length;
    pending = unprocessed;
    if (pending.length > 0) {
      await sleep(100 * 2 ** attempt);
    }
  }
  if (pending.length > 0) {
    throw new Error(`No se pudieron escribir ${pending.length} elementos tras varios reintentos.`);
  }
  return written;
}

async function run() {
  console.log(
    `${APPLY ? "Applying" : "DRY RUN (pass --apply to write)"} backfill on table: ${TABLE_NAME}`,
  );
  let lastEvaluatedKey = undefined;
  let itemsToUpdate = [];
  let updatedCount = 0;
  let pendingChanges = 0;
  let scannedCount = 0;

  do {
    const params = {
      TableName: TABLE_NAME,
      FilterExpression: "SK IN (:profile, :catalog)",
      ExpressionAttributeValues: {
        ":profile": "PROFILE",
        ":catalog": "CATALOG",
      },
      ExclusiveStartKey: lastEvaluatedKey,
    };

    const response = await docClient.send(new ScanCommand(params));
    const items = response.Items || [];
    scannedCount += response.Count || 0;

    for (const item of items) {
      let needsUpdate = false;
      const updatedItem = { ...item };

      if (item.SK === "PROFILE") {
        const expectedGSI1PK = "PROFILE";
        const role = normalizeRole(item.tipoUsuario);
        const status = normalizeStatus(item.estadoCuenta);
        const expectedGSI1SK = `ROLE#${role}#STATUS#${status}`;

        if (item.GSI1PK !== expectedGSI1PK || item.GSI1SK !== expectedGSI1SK) {
          updatedItem.GSI1PK = expectedGSI1PK;
          updatedItem.GSI1SK = expectedGSI1SK;
          needsUpdate = true;
        }
      } else if (item.SK === "CATALOG") {
        const expectedGSI1PK = "CATALOG";
        const category = item.category || "UNKNOWN";
        const expectedGSI1SK = `CATEGORY#${category}`;

        if (item.GSI1PK !== expectedGSI1PK || item.GSI1SK !== expectedGSI1SK) {
          updatedItem.GSI1PK = expectedGSI1PK;
          updatedItem.GSI1SK = expectedGSI1SK;
          needsUpdate = true;
        }
      }

      if (needsUpdate) {
        pendingChanges += 1;
        itemsToUpdate.push({
          PutRequest: {
            Item: updatedItem,
          },
        });
      }
    }

    lastEvaluatedKey = response.LastEvaluatedKey;

    // Procesar en lotes de 25 (Límite máximo de BatchWriteItem)
    while (itemsToUpdate.length >= 25) {
      const batch = itemsToUpdate.splice(0, 25);
      if (APPLY) {
        updatedCount += await batchWrite(batch);
        console.log(`Updated ${updatedCount} items so far...`);
      }
    }
  } while (lastEvaluatedKey);

  // Procesar items restantes
  if (itemsToUpdate.length > 0 && APPLY) {
    updatedCount += await batchWrite(itemsToUpdate);
  }

  console.log(
    APPLY
      ? `Finished! Total scanned PROFILE/CATALOG items: ${scannedCount}. Total updated items: ${updatedCount}`
      : `Dry run finished. Total scanned: ${scannedCount}. Items that would be updated: ${pendingChanges}. Re-run with --apply to persist.`,
  );
}

run().catch((err) => {
  console.error("Error during backfill:", err);
  process.exitCode = 1;
});
