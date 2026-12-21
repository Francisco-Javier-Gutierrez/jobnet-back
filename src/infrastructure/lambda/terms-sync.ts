import type { DynamoDBStreamEvent, Handler } from "aws-lambda";
import {
  TermsVersionConflictError,
  processPendingTermsBroadcasts,
  syncPublishedTerms,
} from "../../modules/admin/application/terms.service";
import { logger } from "../../shared/logging";

const log = logger.child({ module: "lambda.terms-sync" });
const TIME_BUDGET_MS = 45_000;

const isDynamoStreamEvent = (event: unknown): event is DynamoDBStreamEvent =>
  typeof event === "object" &&
  event !== null &&
  Array.isArray((event as { Records?: unknown }).Records);

const isScheduledEvent = (event: unknown): boolean => {
  if (typeof event !== "object" || event === null) return false;
  const record = event as { source?: unknown; "detail-type"?: unknown };
  return record.source === "aws.events" || record["detail-type"] === "Scheduled Event";
};

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Operational entrypoint for Terms & Conditions:
 * - DynamoDB Stream INSERT of a TERMS_BROADCAST job -> fan-out notifications.
 * - EventBridge scheduled retry -> sync default terms and resume pending jobs.
 * - Manual invocation -> sync default terms and process pending jobs.
 */
export const handler: Handler<unknown, unknown> = async (event) => {
  if (isDynamoStreamEvent(event)) {
    log.info("Processing terms broadcast stream trigger", {
      records: event.Records.length,
    });
    return processPendingTermsBroadcasts({ timeBudgetMs: TIME_BUDGET_MS });
  }

  let sync: Awaited<ReturnType<typeof syncPublishedTerms>> | null = null;
  try {
    sync = await syncPublishedTerms();
  } catch (error: unknown) {
    if (error instanceof TermsVersionConflictError) {
      log.info("Terms version changed concurrently; skipping default sync", {
        error: error.message,
      });
    } else if (isScheduledEvent(event)) {
      log.error("Terms sync failed during scheduled run", { error: errorMessage(error) });
    } else {
      throw error;
    }
  }

  const broadcast = await processPendingTermsBroadcasts({
    timeBudgetMs: TIME_BUDGET_MS,
  });

  if (isScheduledEvent(event)) {
    return { sync, broadcast };
  }
  return { ...(sync ?? {}), broadcast };
};

export default handler;
