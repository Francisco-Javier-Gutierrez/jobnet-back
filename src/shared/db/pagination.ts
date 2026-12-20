import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { QueryCommandInput, QueryCommandOutput } from "@aws-sdk/lib-dynamodb";

export interface PaginatedQueryClient {
  send(command: QueryCommand): Promise<QueryCommandOutput>;
}

export interface QueryAllOptions {
  /** Maximum number of pages to read (default 25). Throws if the limit is exceeded. */
  maxPages?: number;
}

export interface QueryAllResult {
  items: Record<string, unknown>[];
  pages: number;
}

/**
 * Reads every page of a DynamoDB Query (following LastEvaluatedKey).
 * Bounded by `maxPages` to prevent unbounded loops; throws if the dataset exceeds the bound.
 */
export async function queryAllPages(
  client: PaginatedQueryClient,
  input: Omit<QueryCommandInput, "ExclusiveStartKey">,
  options: QueryAllOptions = {},
): Promise<QueryAllResult> {
  const maxPages = options.maxPages ?? 25;
  const items: Record<string, unknown>[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  let pages = 0;

  do {
    if (pages >= maxPages) {
      throw new Error(`Pagination limit exceeded (${maxPages} pages)`);
    }
    const commandInput: QueryCommandInput = {
      ...input,
      ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
    };
    const response = await client.send(new QueryCommand(commandInput));
    if (response.Items) {
      items.push(...(response.Items as Record<string, unknown>[]));
    }
    exclusiveStartKey = response.LastEvaluatedKey as Record<string, unknown> | undefined;
    pages += 1;
  } while (exclusiveStartKey);

  return { items, pages };
}
