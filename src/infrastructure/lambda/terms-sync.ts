import type { Handler } from "aws-lambda";
import { syncPublishedTerms } from "../../modules/admin/application/terms.service";
import { logger } from "../../shared/logging";

const log = logger.child({ module: "lambda.terms-sync" });

/** Dedicated operational entrypoint for syncing the published Terms version. */
export const handler: Handler<unknown, Awaited<ReturnType<typeof syncPublishedTerms>>> = async (
  event,
) => {
  log.info("Processing terms sync action", { hasEvent: Boolean(event) });
  return syncPublishedTerms();
};

export default handler;
