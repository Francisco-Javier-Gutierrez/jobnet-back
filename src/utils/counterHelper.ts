import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { isConditionalCheckFailedError } from "../shared/db/errors";

export type CounterAttribute = "likesCount" | "bookmarksCount" | "commentsCount" | "sharesCount";

/**
 * Updates an atomic counter on an entity's METADATA item in DynamoDB.
 * Ensures the counter never drops below 0 when decrementing and never creates
 * partial/ghost METADATA items for nonexistent targets.
 */
export async function updateAtomicCounter(
  docClient: any,
  tableName: string,
  pk: string,
  attribute: CounterAttribute,
  increment: number,
): Promise<number | undefined> {
  if (increment === 0) return undefined;

  try {
    if (increment > 0) {
      const res = await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: pk, SK: "METADATA" },
          UpdateExpression: `ADD ${attribute} :inc`,
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeValues: { ":inc": increment },
          ReturnValues: "UPDATED_NEW",
        }),
      );
      return res.Attributes?.[attribute];
    }

    // Decrement without going below 0
    try {
      const res = await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: pk, SK: "METADATA" },
          UpdateExpression: `ADD ${attribute} :inc`,
          ConditionExpression: `attribute_exists(PK) AND attribute_exists(${attribute}) AND ${attribute} >= :absDelta`,
          ExpressionAttributeValues: {
            ":inc": increment,
            ":absDelta": Math.abs(increment),
          },
          ReturnValues: "UPDATED_NEW",
        }),
      );
      return res.Attributes?.[attribute];
    } catch (error: unknown) {
      if (!isConditionalCheckFailedError(error)) throw error;
      try {
        const clampRes = await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { PK: pk, SK: "METADATA" },
            UpdateExpression: `SET ${attribute} = :zero`,
            ConditionExpression: "attribute_exists(PK)",
            ExpressionAttributeValues: { ":zero": 0 },
            ReturnValues: "UPDATED_NEW",
          }),
        );
        return clampRes.Attributes?.[attribute] ?? 0;
      } catch (clampError: unknown) {
        if (isConditionalCheckFailedError(clampError)) return 0;
        throw clampError;
      }
    }
  } catch (err) {
    console.warn(`[counterHelper] Failed to update atomic counter ${attribute} for ${pk}:`, err);
    return undefined;
  }
}
