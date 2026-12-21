import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { extractIdFromPk, Keys, Prefix } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import type { CatalogItem } from "../domain/catalog-item";

type DynamoItem = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const normalize = (name: string): string => name.trim().toLowerCase();

export function fromCatalogItem(item: DynamoItem): CatalogItem {
  const name = str(item.name);
  return {
    id: str(item.id) || extractIdFromPk(str(item.PK), Prefix.CATALOG),
    name,
    normalizedName: str(item.normalizedName) || str(item.valName) || normalize(name),
    category: str(item.category),
    createdAt: str(item.createdAt),
    ...(str(item.updatedAt) ? { updatedAt: str(item.updatedAt) } : {}),
  };
}

export function toCatalogItem(item: CatalogItem): DynamoItem {
  return {
    ...Keys.catalogItem(item.id),
    ...Keys.catalogIndex(item.category),
    id: item.id,
    name: item.name,
    normalizedName: item.normalizedName || normalize(item.name),
    valName: item.normalizedName || normalize(item.name),
    category: item.category,
    createdAt: item.createdAt,
    ...(item.updatedAt ? { updatedAt: item.updatedAt } : {}),
  };
}

export class CatalogRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  async getById(id: string): Promise<CatalogItem | null> {
    const item = await this.get<DynamoItem>(Keys.catalogItem(id));
    return item ? fromCatalogItem(item) : null;
  }

  async save(item: CatalogItem): Promise<void> {
    await this.put(toCatalogItem(item));
  }

  async create(item: CatalogItem): Promise<void> {
    await this.put(toCatalogItem(item), {
      conditionExpression: "attribute_not_exists(PK)",
    });
  }

  async deleteById(id: string): Promise<boolean> {
    try {
      await this.delete(Keys.catalogItem(id), {
        conditionExpression: "attribute_exists(PK)",
      });
      return true;
    } catch (error: unknown) {
      if (error instanceof Error && error.name === "ConditionalCheckFailedException") {
        return false;
      }
      throw error;
    }
  }

  async listAll(): Promise<CatalogItem[]> {
    const items = await this.queryAll<DynamoItem>({
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": Prefix.CATALOG_INDEX },
    });
    return items.map(fromCatalogItem);
  }

  async listByCategory(category: string): Promise<CatalogItem[]> {
    const items = await this.queryAll<DynamoItem>({
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk AND GSI1SK = :sk",
      ExpressionAttributeValues: {
        ":pk": Prefix.CATALOG_INDEX,
        ":sk": `CATEGORY#${category}`,
      },
    });
    return items.map(fromCatalogItem);
  }

  async existsByName(category: string, name: string): Promise<boolean> {
    const target = normalize(name);
    const items = await this.listByCategory(category);
    return items.some((item) => item.normalizedName === target);
  }
}
