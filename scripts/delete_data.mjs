import { DynamoDBClient, ScanCommand, BatchWriteItemCommand } from "@aws-sdk/client-dynamodb";

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || "us-east-1",
});
const TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "";
if (!TABLE_NAME || process.env.CONFIRM_DELETE_DATA !== "YES") {
  console.error(
    "Script destructivo: define DYNAMODB_TABLE_NAME y CONFIRM_DELETE_DATA=YES explícitamente.",
  );
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function batchDelete(batch) {
  let pending = batch;
  let deleted = 0;
  for (let attempt = 0; attempt < 5 && pending.length > 0; attempt += 1) {
    const response = await client.send(
      new BatchWriteItemCommand({
        RequestItems: {
          [TABLE_NAME]: pending,
        },
      }),
    );
    const unprocessed = response?.UnprocessedItems?.[TABLE_NAME] || [];
    deleted += pending.length - unprocessed.length;
    pending = unprocessed;
    if (pending.length > 0) {
      await sleep(100 * 2 ** attempt);
    }
  }
  if (pending.length > 0) {
    throw new Error(`No se pudieron eliminar ${pending.length} elementos tras varios reintentos.`);
  }
  return deleted;
}

async function run() {
  let lastEvaluatedKey = undefined;
  let itemsToDelete = [];
  let deletedCount = 0;

  do {
    const params = {
      TableName: TABLE_NAME,
      ProjectionExpression: "PK, SK",
      ExclusiveStartKey: lastEvaluatedKey,
    };
    const response = await client.send(new ScanCommand(params));

    const items = response.Items || [];
    for (const item of items) {
      const pk = item.PK.S;
      if (!pk.startsWith("USER#") && !pk.startsWith("CATALOG#")) {
        itemsToDelete.push({
          DeleteRequest: {
            Key: {
              PK: item.PK,
              SK: item.SK,
            },
          },
        });
      }
    }

    lastEvaluatedKey = response.LastEvaluatedKey;

    while (itemsToDelete.length >= 25) {
      const batch = itemsToDelete.splice(0, 25);
      deletedCount += await batchDelete(batch);
      console.log(`Deleted ${deletedCount} items...`);
    }
  } while (lastEvaluatedKey);

  if (itemsToDelete.length > 0) {
    deletedCount += await batchDelete(itemsToDelete);
    console.log(`Deleted ${deletedCount} items...`);
  }

  console.log(`Finished. Total deleted items: ${deletedCount}`);
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
