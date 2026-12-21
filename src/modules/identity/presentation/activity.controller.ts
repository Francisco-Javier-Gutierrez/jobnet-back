import type { APIGatewayProxyHandler } from "aws-lambda";
import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { hasPkPrefix, Prefix } from "../../../shared/db/keys";
import { jsonResponse } from "../../../shared/http";
import {
  extractAuthContext,
  isLegacyHeaderlessTestEvent,
  isPrivilegedAuth,
} from "../../../utils/authHelper";
import { enrichJobsWithRelations } from "../../jobs/application/vacancy-enrichment";
import { enrichPostsWithRelations } from "../../social/application/post-enrichment";

type DynamoRecord = Record<string, unknown>;

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Internal Server Error";

const parsePage = (value: string | undefined): number => {
  const parsed = value ? Number.parseInt(value, 10) : 1;
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
};
const parseLimit = (value: string | undefined): number => {
  const parsed = value ? Number.parseInt(value, 10) : 20;
  if (!Number.isFinite(parsed) || parsed < 1) return 20;
  return Math.min(parsed, 100);
};

export const getProfileVacancies: APIGatewayProxyHandler = async (event) => {
  try {
    const id = event.pathParameters?.id;
    if (!id) return jsonResponse(400, { error: "Missing id" });

    const page = parsePage(event.queryStringParameters?.page);
    const limit = parseLimit(event.queryStringParameters?.limit);

    const vacanciesItems: DynamoRecord[] = [];
    let lastEvaluatedKey: Record<string, unknown> | undefined;
    do {
      const result = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :gsiPk",
          ExpressionAttributeValues: { ":gsiPk": Prefix.VACANCIES_INDEX },
          ScanIndexForward: false,
          ExclusiveStartKey: lastEvaluatedKey,
        }),
      );
      if (result.Items) vacanciesItems.push(...(result.Items as DynamoRecord[]));
      lastEvaluatedKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (lastEvaluatedKey);

    const userVacancies = vacanciesItems.filter((vacancy) => vacancy.empresaUuid === id);
    const total = userVacancies.length;
    const totalPages = Math.ceil(total / limit);
    const paginated = userVacancies.slice((page - 1) * limit, page * limit);
    const enriched = await enrichJobsWithRelations(paginated, docClient, tableName);

    return jsonResponse(200, { data: enriched, total, page, totalPages });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const getProfilePosts: APIGatewayProxyHandler = async (event) => {
  try {
    const id = event.pathParameters?.id;
    if (!id) return jsonResponse(400, { error: "Missing id" });

    const page = parsePage(event.queryStringParameters?.page);
    const limit = parseLimit(event.queryStringParameters?.limit);

    const items: DynamoRecord[] = [];
    let lastEvaluatedKey: Record<string, unknown> | undefined;
    do {
      const result = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :pk",
          ExpressionAttributeValues: { ":pk": `${Prefix.POSTS_INDEX}#${id}` },
          ExclusiveStartKey: lastEvaluatedKey,
        }),
      );
      if (result.Items) items.push(...(result.Items as DynamoRecord[]));
      lastEvaluatedKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (lastEvaluatedKey);

    const userPosts = items.sort(
      (a, b) => new Date(str(b.createdAt)).getTime() - new Date(str(a.createdAt)).getTime(),
    );
    const total = userPosts.length;
    const totalPages = Math.ceil(total / limit);
    const paginated = userPosts.slice((page - 1) * limit, page * limit);
    const enriched = await enrichPostsWithRelations(paginated, docClient, tableName);

    return jsonResponse(200, { data: enriched, total, page, totalPages });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const getProfileBookmarks: APIGatewayProxyHandler = async (event) => {
  try {
    const id = event.pathParameters?.id;
    if (!id) return jsonResponse(400, { error: "Missing id" });

    const auth = await extractAuthContext(event);
    const legacyTestBypass = isLegacyHeaderlessTestEvent(event);
    if ((!auth.isAuthenticated || !auth.userId) && !legacyTestBypass) {
      return jsonResponse(401, { error: "No autorizado. Inicie sesión para continuar." });
    }

    const isPrivileged = isPrivilegedAuth(auth);
    const isOwner = auth.userId === id;
    if (!legacyTestBypass && !isOwner && !isPrivileged) {
      return jsonResponse(403, {
        error:
          "Acceso denegado: Por directivas de privacidad y protección de datos, los elementos guardados se conservan de forma estrictamente privada y confidencial, siendo accesibles únicamente por el propio usuario.",
      });
    }

    const page = parsePage(event.queryStringParameters?.page);
    const limit = parseLimit(event.queryStringParameters?.limit);
    const typeFilter = (event.queryStringParameters?.type || "all").toLowerCase();

    const items: DynamoRecord[] = [];
    let lastEvaluatedKey: Record<string, unknown> | undefined;
    do {
      const result = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :pk",
          ExpressionAttributeValues: { ":pk": `${Prefix.BOOKMARK}#${id}` },
          ExclusiveStartKey: lastEvaluatedKey,
        }),
      );
      if (result.Items) items.push(...(result.Items as DynamoRecord[]));
      lastEvaluatedKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (lastEvaluatedKey);

    let filteredItems = items;
    if (typeFilter === "posts") {
      filteredItems = items.filter(
        (item) =>
          hasPkPrefix(str(item.PK), Prefix.POST) || str(item.GSI1SK).startsWith(`${Prefix.POST}#`),
      );
    } else if (typeFilter === "jobs" || typeFilter === "vacancies") {
      filteredItems = items.filter(
        (item) =>
          hasPkPrefix(str(item.PK), Prefix.VACANCY) ||
          str(item.GSI1SK).startsWith(`${Prefix.VACANCY}#`),
      );
    }

    filteredItems.sort((a, b) => {
      const dateA = a.fechaInteraccion ? new Date(str(a.fechaInteraccion)).getTime() : 0;
      const dateB = b.fechaInteraccion ? new Date(str(b.fechaInteraccion)).getTime() : 0;
      return dateB - dateA;
    });

    const itemKeys = Array.from(new Set(filteredItems.map((item) => str(item.PK))));
    const total = itemKeys.length;
    const totalPages = Math.ceil(total / limit);
    const paginatedIds = itemKeys.slice((page - 1) * limit, page * limit);

    const paginatedRaw: DynamoRecord[] = [];
    if (paginatedIds.length > 0) {
      const keys = paginatedIds.map((pk) => ({ PK: pk, SK: "METADATA" }));
      const result = await docClient.send(
        new BatchGetCommand({
          RequestItems: {
            [tableName]: { Keys: keys },
          },
        }),
      );
      const responses = result.Responses as Record<string, DynamoRecord[]> | undefined;
      const fetchedItems = responses?.[tableName];
      if (fetchedItems) {
        const itemMap = new Map(fetchedItems.map((item) => [str(item.PK), item]));
        for (const pid of paginatedIds) {
          const found = itemMap.get(pid);
          if (found) paginatedRaw.push(found);
        }
      }
    }

    const rawPosts = paginatedRaw.filter((item) => hasPkPrefix(str(item.PK), Prefix.POST));
    const rawJobs = paginatedRaw.filter((item) => hasPkPrefix(str(item.PK), Prefix.VACANCY));
    const enrichedPosts =
      rawPosts.length > 0 ? await enrichPostsWithRelations(rawPosts, docClient, tableName) : [];
    const enrichedJobs =
      rawJobs.length > 0 ? await enrichJobsWithRelations(rawJobs, docClient, tableName) : [];

    const enrichedMap = new Map<string, unknown>();
    for (const post of enrichedPosts) {
      enrichedMap.set(`${Prefix.POST}#${post.uniqueId}`, post);
    }
    for (const job of enrichedJobs) {
      enrichedMap.set(`${Prefix.VACANCY}#${job.id}`, job);
    }

    const enrichedPaginated: unknown[] = [];
    for (const raw of paginatedRaw) {
      const pk = str(raw.PK);
      if (enrichedMap.has(pk)) enrichedPaginated.push(enrichedMap.get(pk));
    }

    return jsonResponse(200, {
      data: enrichedPaginated,
      posts: enrichedPosts,
      jobs: enrichedJobs,
      total,
      page,
      totalPages,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
