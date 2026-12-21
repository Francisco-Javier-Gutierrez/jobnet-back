import type { APIGatewayProxyHandler } from "aws-lambda";
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { jsonResponse } from "../../../shared/http";
import { extractAuthContext, isLegacyHeaderlessTestEvent } from "../../../utils/authHelper";
import { enrichJobItem } from "../application/vacancy-enricher";
import { evaluateAndTriggerVacancyExpirations } from "../application/vacancy-expiration.service";
import { toVacancyInputItem } from "../application/vacancy.presenter";

type DynamoRecord = Record<string, unknown>;

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;

// In-memory suspension cache for warm Lambda executions in production
let cachedSuspendedCompanies: Set<string> | null = null;
let lastSuspensionFetch = 0;
const SUSPENSION_CACHE_TTL = 60 * 1000;

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Internal Server Error";
const str = (value: unknown): string => (typeof value === "string" ? value : "");

export const getJobs: APIGatewayProxyHandler = async (event) => {
  try {
    const queryParams = event?.queryStringParameters || {};
    const q = queryParams.q || queryParams.query || "";
    const modalidad = queryParams.modalidad || "";
    const pageRaw = queryParams.page ? Number(queryParams.page) : undefined;
    const limitRaw = queryParams.limit ? Number(queryParams.limit) : undefined;
    const page = pageRaw !== undefined && Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : undefined;
    const limit =
      limitRaw !== undefined && Number.isFinite(limitRaw) && limitRaw >= 1
        ? Math.min(Math.floor(limitRaw), 100)
        : undefined;
    const hasPaginationParam = Boolean(queryParams.page || queryParams.limit);
    const requestedCompanyId = queryParams.companyId || queryParams.empresaUuid || "";

    // Private view (own paused/hidden vacancies) is only granted to the owning organization, Admin/Moderator,
    // or legacy headerless tests. Other callers get the public view even if they pass companyId.
    let companyIdParam = "";
    if (requestedCompanyId) {
      const auth = await extractAuthContext(event);
      const canViewPrivate =
        auth.isAdmin ||
        auth.isModerator ||
        (auth.isAuthenticated && auth.userId === requestedCompanyId) ||
        isLegacyHeaderlessTestEvent(event);
      companyIdParam = canViewPrivate ? requestedCompanyId : "";
    }
    const includePaused = queryParams.includePaused === "true" || Boolean(companyIdParam);

    // 1. Fetch all company profiles to check status (cached in warm production containers)
    let suspendedCompanies = new Set<string>();
    const isTest = env.isTest;

    if (
      !isTest &&
      cachedSuspendedCompanies &&
      Date.now() - lastSuspensionFetch < SUSPENSION_CACHE_TTL
    ) {
      suspendedCompanies = cachedSuspendedCompanies;
    } else {
      const profilesItems: DynamoRecord[] = [];
      let profilesLastKey: DynamoRecord | undefined;

      do {
        const profilesResult = await docClient.send(
          new QueryCommand({
            TableName: tableName,
            IndexName: "GSI1",
            KeyConditionExpression: "GSI1PK = :gsiPk",
            ExpressionAttributeValues: {
              ":gsiPk": Prefix.PROFILE_INDEX,
            },
            ExclusiveStartKey: profilesLastKey,
          }),
        );
        if (profilesResult.Items) {
          profilesItems.push(...(profilesResult.Items as DynamoRecord[]));
        }
        profilesLastKey = profilesResult.LastEvaluatedKey as DynamoRecord | undefined;
      } while (profilesLastKey);

      suspendedCompanies = new Set<string>();
      profilesItems.forEach((p) => {
        const pk = typeof p.PK === "string" ? p.PK : "";
        const companyId = pk.replace(/^USER#/, "");
        if (p.estadoCuenta === "SUSPENDIDA" || p.estadoCuenta === "SUSPENDIDA_TEMPORAL") {
          if (p.estadoCuenta === "SUSPENDIDA_TEMPORAL" && p.fechaFinSuspension) {
            if (new Date() < new Date(String(p.fechaFinSuspension))) {
              suspendedCompanies.add(companyId);
            }
          } else {
            suspendedCompanies.add(companyId);
          }
        }
      });

      cachedSuspendedCompanies = suspendedCompanies;
      lastSuspensionFetch = Date.now();
    }

    // 2. Fetch all vacancies using GSI1 (Query is much faster and cheaper)
    const vacanciesItems: DynamoRecord[] = [];
    let lastEvaluatedKey: DynamoRecord | undefined;

    do {
      const result = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :gsiPk",
          ExpressionAttributeValues: {
            ":gsiPk": Prefix.VACANCIES_INDEX,
          },
          ScanIndexForward: false, // Newest first
          ExclusiveStartKey: lastEvaluatedKey,
        }),
      );
      if (result.Items) {
        vacanciesItems.push(...(result.Items as DynamoRecord[]));
      }
      lastEvaluatedKey = result.LastEvaluatedKey as DynamoRecord | undefined;
    } while (lastEvaluatedKey);

    const items = vacanciesItems
      .map((item) => enrichJobItem(toVacancyInputItem(item)))
      .filter((j) => {
        const estado = String(j.estado || "").toUpperCase();
        if (j.isDeleted) return false;
        if (estado === "ELIMINADA") return false;

        // Organization specific view: allows viewing own active and paused vacancies
        if (companyIdParam) {
          if (j.empresaUuid !== companyIdParam) return false;
          if (!includePaused && estado === "PAUSADA") return false;
          return true;
        }

        // Public searches: hide paused, closed, suspended, under-review and hidden vacancies
        if (j.banderaRevisionObligatoria || j.suspendida) return false;
        if (estado === "CERRADA") return false;
        if (estado === "PAUSADA") return false;
        if (estado === "SUSPENDIDA") return false;
        if (estado === "EVALUACION") return false;
        if (j.oculta) return false;
        if (suspendedCompanies.has(j.empresaUuid)) return false;

        // Manual search filters (safe case-insensitive substring match, no dynamic RegExp)
        if (q) {
          const needle = q.toLowerCase();
          const matches = [j.title, j.company, j.descripcion].some((value) =>
            String(value ?? "")
              .toLowerCase()
              .includes(needle),
          );
          if (!matches) return false;
        }
        if (modalidad && j.modalidad !== modalidad) {
          return false;
        }
        return true;
      });

    if (companyIdParam) {
      await evaluateAndTriggerVacancyExpirations(items);
    }

    const hasSearchParams = Boolean(q || modalidad || page || limit || hasPaginationParam);
    let pageItems = items;
    let paginationMeta: {
      total: number;
      page: number;
      totalPages: number;
      source: string;
    } | null = null;

    if (hasSearchParams) {
      const p = page || 1;
      const l = limit || 20;
      const total = items.length;
      const totalPages = Math.ceil(total / l);
      pageItems = items.slice((p - 1) * l, p * l);
      paginationMeta = { total, page: p, totalPages, source: "dynamodb" };
    }

    // Enrich missing likes, comments and bookmarks per job in the current page slice
    const enrichedItems = await Promise.all(
      pageItems.map(async (j) => {
        // Fast path: if atomic counters are already present, skip DynamoDB query
        if (
          typeof j.likesCount === "number" &&
          typeof j.bookmarksCount === "number" &&
          typeof j.commentsCount === "number" &&
          Array.isArray(j.likesList) &&
          Array.isArray(j.bookmarksList)
        ) {
          return j;
        }

        try {
          const res = await docClient.send(
            new QueryCommand({
              TableName: tableName,
              KeyConditionExpression: "PK = :pk",
              ExpressionAttributeValues: { ":pk": Keys.vacancy(String(j.id)).PK },
            }),
          );
          const jItems = (res.Items ?? []) as DynamoRecord[];
          j.likesList = Array.isArray(j.likesList) ? j.likesList : [];
          j.bookmarksList = Array.isArray(j.bookmarksList) ? j.bookmarksList : [];
          let commentsCount = 0;
          for (const i of jItems) {
            const sk = typeof i.SK === "string" ? i.SK : "";
            if (sk.startsWith("LIKE#")) {
              j.likesList.push(sk.replace("LIKE#", ""));
            } else if (sk.startsWith("BOOKMARK#")) {
              j.bookmarksList.push(sk.replace("BOOKMARK#", ""));
            } else if (sk.startsWith("COMMENT#")) {
              if (!i.isDeleted) {
                commentsCount++;
              }
            }
          }
          j.likesCount =
            typeof j.likesCount === "number"
              ? Math.max(j.likesCount, j.likesList.length)
              : j.likesList.length;
          j.bookmarksCount =
            typeof j.bookmarksCount === "number"
              ? Math.max(j.bookmarksCount, j.bookmarksList.length)
              : j.bookmarksList.length;
          j.commentsCount =
            typeof j.commentsCount === "number"
              ? Math.max(j.commentsCount, commentsCount)
              : commentsCount;
          j.sharesCount = j.sharesCount || 0;
        } catch {
          // Ignore error and return base job
        }
        return j;
      }),
    );

    const bodyContent = paginationMeta ? { data: enrichedItems, ...paginationMeta } : enrichedItems;

    return jsonResponse(200, bodyContent);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const getJobById: APIGatewayProxyHandler = async (event) => {
  try {
    const id = event.pathParameters?.id;
    if (!id) {
      return jsonResponse(400, { error: "Missing path parameter 'id'" });
    }

    const requestedCandidateId =
      event.queryStringParameters?.candidateId || event.queryStringParameters?.userId;
    const auth = await extractAuthContext(event);
    const legacyTestBypass = isLegacyHeaderlessTestEvent(event);
    let candidateId: string | undefined;
    if (legacyTestBypass) {
      candidateId = requestedCandidateId;
    } else if (auth.isAuthenticated && auth.userId) {
      if (!requestedCandidateId || requestedCandidateId === auth.userId) {
        candidateId = auth.userId;
      } else if (auth.isAdmin || auth.isModerator) {
        candidateId = requestedCandidateId;
      }
    }

    const result = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: {
          ":pk": Keys.vacancy(id).PK,
        },
      }),
    );

    const items = (result.Items ?? []) as DynamoRecord[];
    const metadataItem = items.find((i) => i.SK === "METADATA");

    if (!metadataItem) {
      return jsonResponse(404, { error: "Job not found" });
    }

    const ownerId = str(metadataItem.empresaUuid) || str(metadataItem.companyId);
    const isOwnerOrPrivileged =
      legacyTestBypass ||
      auth.isAdmin ||
      auth.isModerator ||
      (Boolean(auth.userId) && Boolean(ownerId) && auth.userId === ownerId);
    const estado = (str(metadataItem.estado) || "ACTIVA").toUpperCase();
    if (
      !isOwnerOrPrivileged &&
      (metadataItem.isDeleted === true ||
        metadataItem.oculta === true ||
        metadataItem.suspendida === true ||
        metadataItem.banderaRevisionObligatoria === true ||
        ["ELIMINADA", "EVALUACION", "SUSPENDIDA"].includes(estado))
    ) {
      return jsonResponse(404, { error: "Job not found" });
    }

    const allLikesList: string[] = [];
    const allBookmarksList: string[] = [];
    const comments: DynamoRecord[] = [];

    for (const i of items) {
      const sk = typeof i.SK === "string" ? i.SK : "";
      if (sk.startsWith("LIKE#")) {
        allLikesList.push(sk.replace("LIKE#", ""));
      } else if (sk.startsWith("BOOKMARK#")) {
        allBookmarksList.push(sk.replace("BOOKMARK#", ""));
      } else if (sk.startsWith("COMMENT#")) {
        const rawAuthor = typeof i.author === "string" ? i.author : "";
        comments.push({
          id: sk,
          parentId: i.parentId || null,
          // Legacy comments stored the commenter's email as author; never expose it.
          user: rawAuthor && !rawAuthor.includes("@") ? rawAuthor : "Usuario",
          text: i.content || "",
          createdAt: i.createdAt || sk.replace("COMMENT#", ""),
          isDeleted: i.isDeleted || false,
        });
      }
    }

    // Avoid exposing the full list of user IDs publicly; keep only the caller's own
    // reaction so clients can still render their like/bookmark state.
    const likesList = isOwnerOrPrivileged
      ? allLikesList
      : candidateId
        ? allLikesList.filter((uid) => uid === candidateId)
        : [];
    const bookmarksList = isOwnerOrPrivileged
      ? allBookmarksList
      : candidateId
        ? allBookmarksList.filter((uid) => uid === candidateId)
        : [];

    metadataItem.likesList = likesList;
    metadataItem.bookmarksList = bookmarksList;
    metadataItem.comments = comments;
    const rawJob = toVacancyInputItem(metadataItem, { likesList, bookmarksList, comments });

    let appliedJobsMap: Map<string, { applicationId: string; status: string }> | undefined;
    if (candidateId) {
      const appKey = Keys.legacyApplicationByJob(id, candidateId);
      const appResult = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: "PK = :pk AND SK = :sk",
          ExpressionAttributeValues: {
            ":pk": appKey.PK,
            ":sk": appKey.SK,
          },
        }),
      );
      appliedJobsMap = new Map();
      const appItem = (appResult.Items?.[0] ?? null) as DynamoRecord | null;
      if (appItem) {
        appliedJobsMap.set(id, {
          applicationId: String(appItem.candidateId ?? ""),
          status: String(appItem.status || "PENDIENTE"),
        });
      }
    }

    const enriched = enrichJobItem(rawJob, appliedJobsMap);
    return jsonResponse(200, enriched);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
