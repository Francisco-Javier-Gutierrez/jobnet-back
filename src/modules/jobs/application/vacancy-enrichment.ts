import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { extractIdFromPk, Keys, Prefix } from "../../../shared/db/keys";
import type { JobItemInput } from "./vacancy-enricher";
import { enrichJobItem } from "./vacancy-enricher";

type DynamoRecord = Record<string, unknown>;

export interface EnrichedVacancyWithRelations {
  id: string;
  likesList: string[];
  bookmarksList: string[];
  likesCount: number;
  bookmarksCount: number;
  commentsCount: number;
  sharesCount: number;
  [key: string]: unknown;
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** Fetches and enriches vacancy metadata records with their likes, bookmarks and comment count. */
export async function enrichJobsWithRelations(
  jobs: DynamoRecord[],
  client: DynamoDBDocumentClient,
  table: string,
): Promise<EnrichedVacancyWithRelations[]> {
  if (!jobs.length) return [];

  return await Promise.all(
    jobs.map(async (jobItem) => {
      const jId = str(jobItem.id) || extractIdFromPk(str(jobItem.PK), Prefix.VACANCY);
      const likesList: string[] = [];
      const bookmarksList: string[] = [];
      let commentsCount = 0;

      try {
        const result = await client.send(
          new QueryCommand({
            TableName: table,
            KeyConditionExpression: "PK = :pk",
            ExpressionAttributeValues: {
              ":pk": Keys.vacancy(jId).PK,
            },
          }),
        );
        const items = (result.Items ?? []) as DynamoRecord[];
        for (const item of items) {
          const sk = str(item.SK);
          if (sk.startsWith("LIKE#")) {
            likesList.push(sk.replace("LIKE#", ""));
          } else if (sk.startsWith("BOOKMARK#")) {
            bookmarksList.push(sk.replace("BOOKMARK#", ""));
          } else if (sk.startsWith("COMMENT#") && item.isDeleted !== true) {
            commentsCount++;
          }
        }
      } catch {
        // Fallback to empty relations if query fails
      }

      const resolvedLikesCount =
        typeof jobItem.likesCount === "number"
          ? Math.max(jobItem.likesCount, likesList.length)
          : likesList.length;
      const resolvedBookmarksCount =
        typeof jobItem.bookmarksCount === "number"
          ? Math.max(jobItem.bookmarksCount, bookmarksList.length)
          : bookmarksList.length;
      const resolvedCommentsCount =
        typeof jobItem.commentsCount === "number"
          ? Math.max(jobItem.commentsCount, commentsCount)
          : commentsCount;
      const sharesCount = typeof jobItem.sharesCount === "number" ? jobItem.sharesCount : 0;

      const enriched = enrichJobItem(
        {
          ...(jobItem as unknown as JobItemInput),
          id: jId,
          likesList,
          bookmarksList,
          likesCount: resolvedLikesCount,
          bookmarksCount: resolvedBookmarksCount,
          commentsCount: resolvedCommentsCount,
          sharesCount,
        },
        undefined,
        new Set([jId]),
      );

      return {
        ...enriched,
        likesList,
        bookmarksList,
        likesCount: resolvedLikesCount,
        bookmarksCount: resolvedBookmarksCount,
        commentsCount: resolvedCommentsCount,
        sharesCount,
      };
    }),
  );
}
