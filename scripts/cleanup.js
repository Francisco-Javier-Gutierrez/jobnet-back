const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, ScanCommand, PutCommand } = require("@aws-sdk/lib-dynamodb");
const { S3Client, ListObjectsV2Command, DeleteObjectCommand } = require("@aws-sdk/client-s3");

const REGION = process.env.AWS_REGION || "us-east-1";
const TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "";
const BUCKET_NAME = process.env.UPLOADS_BUCKET_NAME || "";

if (!TABLE_NAME || !BUCKET_NAME || process.env.CONFIRM_CLEANUP !== "YES") {
  console.error(
    "Script destructivo: define DYNAMODB_TABLE_NAME, UPLOADS_BUCKET_NAME y CONFIRM_CLEANUP=YES explícitamente.",
  );
  process.exit(1);
}

const dynamoClient = new DynamoDBClient({ region: REGION });
const docClient = DynamoDBDocumentClient.from(dynamoClient);
const s3Client = new S3Client({ region: REGION });

const WRONG_URL = `http://${BUCKET_NAME}.s3-website-${REGION}.amazonaws.com`;
const CORRECT_URL = `https://${BUCKET_NAME}.s3.${REGION}.amazonaws.com`;

async function main() {
  console.log(`Starting cleanup on Table: ${TABLE_NAME} and Bucket: ${BUCKET_NAME}...`);

  let lastEvaluatedKey = undefined;
  const allItems = [];
  let updatedCount = 0;

  // 1. Scan DynamoDB Table
  do {
    const scanResult = await docClient.send(
      new ScanCommand({
        TableName: TABLE_NAME,
        ExclusiveStartKey: lastEvaluatedKey,
      }),
    );

    if (scanResult.Items) {
      allItems.push(...scanResult.Items);
    }
    lastEvaluatedKey = scanResult.LastEvaluatedKey;
  } while (lastEvaluatedKey);

  console.log(`Scanned ${allItems.length} items from DynamoDB.`);

  // 2. Fix broken URLs and collect all used active S3 keys
  const activeS3Keys = new Set();

  for (const item of allItems) {
    let itemStr = JSON.stringify(item);
    let updated = false;

    // Fix incorrect URLs
    if (itemStr.includes(WRONG_URL)) {
      itemStr = itemStr.replaceAll(WRONG_URL, CORRECT_URL);
      updated = true;
    }

    // Extract all used S3 keys
    // URLs look like: https://jobnet-uploads-prod.s3.us-east-1.amazonaws.com/uploads/...
    const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(
      `https://${escapeRegex(BUCKET_NAME)}\\.s3\\.${escapeRegex(REGION)}\\.amazonaws\\.com/([^"\\s]+)`,
      "g",
    );
    let match;
    while ((match = regex.exec(itemStr)) !== null) {
      activeS3Keys.add(match[1]);
    }

    if (updated) {
      const fixedItem = JSON.parse(itemStr);
      await docClient.send(
        new PutCommand({
          TableName: TABLE_NAME,
          Item: fixedItem,
        }),
      );
      updatedCount++;
      console.log(`Fixed URLs in DB Item PK: ${fixedItem.PK} | SK: ${fixedItem.SK}`);
    }
  }

  console.log(`Updated ${updatedCount} DB items.`);
  console.log(`Found ${activeS3Keys.size} active S3 object keys in the database.`);

  // 3. List all objects in S3
  let isTruncated = true;
  let continuationToken = undefined;
  let s3ObjectsCount = 0;
  let deletedCount = 0;

  while (isTruncated) {
    const listResponse = await s3Client.send(
      new ListObjectsV2Command({
        Bucket: BUCKET_NAME,
        ContinuationToken: continuationToken,
      }),
    );

    if (listResponse.Contents) {
      for (const s3Obj of listResponse.Contents) {
        s3ObjectsCount++;
        const key = s3Obj.Key;

        // Only managed upload objects are eligible for orphan cleanup.
        if (!key || !key.startsWith("uploads/")) continue;
        if (!activeS3Keys.has(key)) {
          console.log(`Deleting orphaned S3 object: ${key}`);
          await s3Client.send(
            new DeleteObjectCommand({
              Bucket: BUCKET_NAME,
              Key: key,
            }),
          );
          deletedCount++;
        }
      }
    }

    isTruncated = listResponse.IsTruncated;
    continuationToken = listResponse.NextContinuationToken;
  }

  console.log(`Scanned ${s3ObjectsCount} objects in S3.`);
  console.log(`Deleted ${deletedCount} orphaned objects from S3.`);
  console.log("Cleanup completed successfully.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
