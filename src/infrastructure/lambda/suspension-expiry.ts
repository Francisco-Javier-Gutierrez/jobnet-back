import type { DynamoDBStreamEvent } from "aws-lambda";
import { handleSuspensionExpiry } from "../../handlers/moderator/suspensions";
import { logger } from "../../shared/logging";

const log = logger.child({ module: "lambda.suspension-expiry" });

/** DynamoDB Streams trigger entrypoint for suspension grace-period expiry. */
export async function handler(event: DynamoDBStreamEvent): Promise<unknown> {
  log.info("Processing suspension expiry stream records", {
    records: event.Records?.length ?? 0,
  });
  return handleSuspensionExpiry(event);
}

export default handler;
