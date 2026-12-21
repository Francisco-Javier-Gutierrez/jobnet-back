import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { isConditionalCheckFailedError } from "../../../shared/db/errors";

export type InteractionCounterAttribute =
  "likesCount" | "bookmarksCount" | "commentsCount" | "sharesCount";

const ZERO = 0;

/**
 * Atomic counter update for entity METADATA items.
 * - Increments use an unconditional `ADD`.
 * - Decrements guard against going negative with a ConditionExpression and only
 *   clamp to zero on ConditionalCheckFailedException; other errors propagate.
 */
export async function updateInteractionCounter(
  client: DynamoDBDocumentClient,
  tableName: string,
  pk: string,
  attribute: InteractionCounterAttribute,
  delta: number,
): Promise<number | undefined> {
  if (delta === 0) return undefined;

  if (delta > 0) {
    const res = await client.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { PK: pk, SK: "METADATA" },
        UpdateExpression: `ADD ${attribute} :inc`,
        ConditionExpression: "attribute_exists(PK)",
        ExpressionAttributeValues: { ":inc": delta },
        ReturnValues: "UPDATED_NEW",
      }),
    );
    return readCounter(res.Attributes, attribute);
  }

  const absDelta = Math.abs(delta);
  try {
    const res = await client.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { PK: pk, SK: "METADATA" },
        UpdateExpression: `ADD ${attribute} :inc`,
        ConditionExpression: `attribute_exists(PK) AND attribute_exists(${attribute}) AND ${attribute} >= :absDelta`,
        ExpressionAttributeValues: { ":inc": delta, ":absDelta": absDelta },
        ReturnValues: "UPDATED_NEW",
      }),
    );
    return readCounter(res.Attributes, attribute);
  } catch (error: unknown) {
    if (!isConditionalCheckFailedError(error)) throw error;
    try {
      const clampRes = await client.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: pk, SK: "METADATA" },
          UpdateExpression: `SET ${attribute} = :zero`,
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeValues: { ":zero": ZERO },
          ReturnValues: "UPDATED_NEW",
        }),
      );
      return readCounter(clampRes.Attributes, attribute) ?? 0;
    } catch (clampError: unknown) {
      if (isConditionalCheckFailedError(clampError)) return 0;
      throw clampError;
    }
  }
}

function readCounter(attributes: unknown, key: InteractionCounterAttribute): number | undefined {
  if (!attributes || typeof attributes !== "object") return undefined;
  const value = (attributes as Record<string, unknown>)[key];
  return typeof value === "number" ? value : undefined;
}
