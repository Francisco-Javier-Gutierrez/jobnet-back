import type { APIGatewayProxyHandler } from "aws-lambda";
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { extractIdFromPk, Keys, Prefix } from "../../../shared/db/keys";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { newId } from "../../../shared/ids";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import {
  extractAuthContext,
  isLegacyHeaderlessTestEvent,
  isPrivilegedAuth,
} from "../../../utils/authHelper";
import { notifyAllModerators } from "../../../utils/moderatorNotifier";
import { evaluatePreAi } from "../../../utils/preAiFilter";

type DynamoRecord = Record<string, unknown>;
type SkillCategory = "Habilidad" | "Sector";

interface SuggestionBody {
  name?: unknown;
  category?: unknown;
  approve?: unknown;
  unifyWith?: unknown;
  unifyMode?: unknown;
  addAnyway?: unknown;
}

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const log = logger.child({ module: "moderation.skills" });
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function getLevenshteinDistance(a: string, b: string): number {
  const tmp: number[][] = [];
  for (let i = 0; i <= a.length; i++) tmp[i] = [i];
  for (let j = 0; j <= b.length; j++) tmp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      tmp[i][j] = Math.min(
        tmp[i - 1][j] + 1,
        tmp[i][j - 1] + 1,
        tmp[i - 1][j - 1] + (a[i - 1].toLowerCase() === b[j - 1].toLowerCase() ? 0 : 1),
      );
    }
  }
  return tmp[a.length][b.length];
}

export const getSuggestedSkills: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!isPrivilegedAuth(auth) && !isLegacyHeaderlessTestEvent(event)) {
      return jsonResponse(auth.isAuthenticated ? 403 : 401, {
        error: "Acceso exclusivo para Moderadores y Administradores.",
      });
    }

    const categoryFilter = event.queryStringParameters?.category;

    const suggestionsResult = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :gsiPk",
        ExpressionAttributeValues: { ":gsiPk": Prefix.SUGGESTIONS_INDEX },
      }),
    );
    const catalogResult = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :gsiPk",
        ExpressionAttributeValues: { ":gsiPk": Prefix.CATALOG_INDEX },
      }),
    );
    const catalogItems = (catalogResult.Items ?? []) as DynamoRecord[];

    let suggestions = ((suggestionsResult.Items ?? []) as DynamoRecord[]).map((item) => {
      const pk = str(item.PK);
      const isSector = pk.includes("#SECTOR#") || item.category === "Sector";
      const itemCategory: SkillCategory = isSector ? "Sector" : "Habilidad";
      const id = str(item.id) || pk.replace(/^SUGGESTION#(SKILL|SECTOR)#/, "");
      const name = str(item.name);
      const sameCatCatalog = catalogItems.filter((cat) => cat.category === itemCategory);
      const duplicateMatch = sameCatCatalog.find((cat) => {
        const catName = str(cat.name);
        if (catName.toLowerCase() === name.toLowerCase()) return true;
        return getLevenshteinDistance(catName, name) <= 2;
      });
      return {
        id,
        name,
        category: itemCategory,
        createdAt: str(item.fechaCreacion) || str(item.createdAt),
        hasDuplicate: Boolean(duplicateMatch),
        existingName: duplicateMatch ? str(duplicateMatch.name) : null,
      };
    });

    if (categoryFilter) {
      suggestions = suggestions.filter(
        (suggestion) => suggestion.category.toLowerCase() === categoryFilter.toLowerCase(),
      );
    }

    return jsonResponse(200, suggestions);
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const createSkillSuggestion: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!auth.isAuthenticated && !isLegacyHeaderlessTestEvent(event)) {
      return jsonResponse(401, { error: "No autorizado" });
    }

    const parseRes = parseJsonBody<SuggestionBody>(event.body);
    if (!parseRes.success) return parseRes.response;
    const name = str(parseRes.data.name).trim();
    if (!name) {
      return jsonResponse(400, { error: "Missing body parameter 'name'" });
    }
    if (name.length > 100) {
      return jsonResponse(400, { error: "El nombre de la sugerencia excede 100 caracteres." });
    }
    const preAi = evaluatePreAi(name);
    if (!preAi.isClean) {
      return jsonResponse(400, {
        error: preAi.explanation || "La sugerencia contiene términos no permitidos.",
      });
    }

    const isSector =
      parseRes.data.category === "Sector" ||
      (Boolean(event.path) && event.path.includes("/sectors/"));
    const category: SkillCategory = isSector ? "Sector" : "Habilidad";
    const uuid = newId();
    const createdAt = nowIso();
    const suggestionItem: DynamoRecord = {
      ...Keys.skillSuggestion(category, uuid),
      id: uuid,
      name,
      category,
      fechaCreacion: createdAt,
    };

    await docClient.send(new PutCommand({ TableName: tableName, Item: suggestionItem }));

    void notifyAllModerators({
      title: `Nueva Sugerencia de ${category} ✨`,
      message: `Se ha sugerido agregar "${name}" al catálogo de ${category.toLowerCase()}.`,
      type: "NEW_SKILL_SUGGESTION",
      url: "/mod/skills",
      data: { suggestionId: uuid, category },
    }).catch((err: unknown) => {
      log.warn("Failed to notify moderators about skill suggestion", {
        suggestionId: uuid,
        error: errorMessage(err),
      });
    });

    return jsonResponse(201, {
      success: true,
      id: uuid,
      ...suggestionItem,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const resolveSkillSuggestion: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!isPrivilegedAuth(auth) && !isLegacyHeaderlessTestEvent(event)) {
      return jsonResponse(auth.isAuthenticated ? 403 : 401, {
        error: "Acceso exclusivo para Moderadores y Administradores.",
      });
    }

    const suggestionId = event.pathParameters?.id;
    if (!suggestionId) {
      return jsonResponse(400, { error: "Missing path parameter 'id'" });
    }

    const parseRes = parseJsonBody<SuggestionBody>(event.body);
    if (!parseRes.success) return parseRes.response;
    const body = parseRes.data;
    if (body.approve === undefined) {
      return jsonResponse(400, { error: "Missing body parameter 'approve'" });
    }
    if (typeof body.approve !== "boolean") {
      return jsonResponse(400, { error: "El parámetro 'approve' debe ser booleano" });
    }
    const approve = body.approve;
    const unifyWith = str(body.unifyWith);
    const unifyMode = str(body.unifyMode);
    const addAnyway = body.addAnyway === true;

    let existing = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: Keys.skillSuggestion("Habilidad", suggestionId),
      }),
    );
    if (!existing.Item) {
      existing = await docClient.send(
        new GetCommand({ TableName: tableName, Key: Keys.skillSuggestion("Sector", suggestionId) }),
      );
    }
    if (!existing.Item) {
      return jsonResponse(404, { error: "Suggestion not found" });
    }

    const suggestion = existing.Item as DynamoRecord;
    const itemName = str(suggestion.name);
    const suggestionPk = str(suggestion.PK);
    const itemCategory: SkillCategory =
      suggestion.category === "Sector" || suggestionPk.includes("#SECTOR#")
        ? "Sector"
        : "Habilidad";

    if (approve) {
      if (unifyMode === "REPLACE_EXISTING" && unifyWith) {
        const findCatalog = await docClient.send(
          new QueryCommand({
            TableName: tableName,
            IndexName: "GSI1",
            KeyConditionExpression: "GSI1PK = :gsiPk AND GSI1SK = :gsiSk",
            FilterExpression: "valName = :v",
            ExpressionAttributeValues: {
              ":gsiPk": Prefix.CATALOG_INDEX,
              ":gsiSk": `CATEGORY#${itemCategory}`,
              ":v": unifyWith.toLowerCase(),
            },
          }),
        );
        const target = ((findCatalog.Items ?? []) as DynamoRecord[])[0];
        if (target) {
          const targetId = str(target.id) || extractIdFromPk(str(target.PK), Prefix.CATALOG);
          await docClient.send(
            new UpdateCommand({
              TableName: tableName,
              Key: Keys.catalogItem(targetId),
              UpdateExpression: "SET #n = :newName, valName = :valName, updatedAt = :u",
              ExpressionAttributeNames: { "#n": "name" },
              ExpressionAttributeValues: {
                ":newName": itemName,
                ":valName": itemName.toLowerCase(),
                ":u": nowIso(),
              },
            }),
          );
        }
      } else if (unifyMode === "KEEP_EXISTING") {
        // Keep existing catalog item; only delete the suggestion below.
      } else if (addAnyway || !unifyWith) {
        const uuid = newId();
        const finalName = unifyWith || itemName;
        const exactCheck = await docClient.send(
          new QueryCommand({
            TableName: tableName,
            IndexName: "GSI1",
            KeyConditionExpression: "GSI1PK = :gsiPk AND GSI1SK = :gsiSk",
            FilterExpression: "valName = :valName",
            ExpressionAttributeValues: {
              ":gsiPk": Prefix.CATALOG_INDEX,
              ":gsiSk": `CATEGORY#${itemCategory}`,
              ":valName": finalName.toLowerCase(),
            },
          }),
        );
        const match = ((exactCheck.Items ?? []) as DynamoRecord[])[0];
        if (match && !addAnyway) {
          return jsonResponse(200, {
            duplicate: true,
            existingName: str(match.name),
            suggestionName: finalName,
            category: itemCategory,
            message: `La sugerencia '${finalName}' ya existe o es similar a '${str(match.name)}' en el catálogo oficial.`,
          });
        }
        const createdAt = nowIso();
        await docClient.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...Keys.catalogItem(uuid),
              ...Keys.catalogIndex(itemCategory),
              id: uuid,
              name: finalName,
              normalizedName: finalName.toLowerCase(),
              valName: finalName.toLowerCase(),
              category: itemCategory,
              createdAt,
            },
          }),
        );
      }
    }

    await docClient.send(
      new DeleteCommand({
        TableName: tableName,
        Key: { PK: suggestionPk, SK: "METADATA" },
      }),
    );

    return jsonResponse(200, {
      success: true,
      action: approve ? "APPROVED" : "REJECTED",
      unifyMode: unifyMode || null,
      category: itemCategory,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
