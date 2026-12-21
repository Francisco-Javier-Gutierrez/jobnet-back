import { newId } from "../../../shared/ids";
import { nowIso } from "../../../shared/time";
import type { CatalogItem } from "../domain/catalog-item";
import { CatalogRepository } from "../infrastructure/catalog.repository";

export interface CatalogItemDto {
  id: string;
  name: string;
  category: string;
  createdAt: string;
}

export interface CatalogCreateInput {
  id?: string;
  name: string;
  category: string;
}

export type CatalogCreateResult =
  { ok: true; item: CatalogItemDto } | { ok: false; reason: "duplicate"; message: string };

export type CatalogUpdateResult =
  | { ok: true; item: CatalogItemDto }
  | { ok: false; reason: "not_found" | "duplicate"; message: string };

const toDto = (item: CatalogItem): CatalogItemDto => ({
  id: item.id,
  name: item.name,
  category: item.category,
  createdAt: item.createdAt,
});

export class CatalogUseCases {
  constructor(private readonly repo: CatalogRepository = new CatalogRepository()) {}

  async list(): Promise<CatalogItemDto[]> {
    const items = await this.repo.listAll();
    return items.map(toDto);
  }

  async create(input: CatalogCreateInput): Promise<CatalogCreateResult> {
    const name = input.name.trim();
    const category = input.category.trim();
    if (await this.repo.existsByName(category, name)) {
      return {
        ok: false,
        reason: "duplicate",
        message: `Ya existe este ${category.toLowerCase()} en el catálogo`,
      };
    }
    const item: CatalogItem = {
      id: input.id ?? newId(),
      name,
      normalizedName: name.toLowerCase(),
      category,
      createdAt: nowIso(),
    };
    try {
      await this.repo.create(item);
    } catch (error: unknown) {
      if (error instanceof Error && error.name === "ConditionalCheckFailedException") {
        return {
          ok: false,
          reason: "duplicate",
          message: "Ya existe un elemento del catálogo con ese identificador",
        };
      }
      throw error;
    }
    return { ok: true, item: toDto(item) };
  }

  async update(id: string, rawName: string): Promise<CatalogUpdateResult> {
    const existing = await this.repo.getById(id);
    if (!existing) {
      return { ok: false, reason: "not_found", message: "Catalog item not found" };
    }
    const name = rawName.trim();
    const normalized = name.toLowerCase();
    const siblings = await this.repo.listByCategory(existing.category);
    const duplicate = siblings.some((item) => item.id !== id && item.normalizedName === normalized);
    if (duplicate) {
      return {
        ok: false,
        reason: "duplicate",
        message: `Ya existe otro ${existing.category.toLowerCase()} con ese nombre`,
      };
    }
    const updated: CatalogItem = {
      ...existing,
      name,
      normalizedName: normalized,
      updatedAt: nowIso(),
    };
    await this.repo.save(updated);
    return { ok: true, item: toDto(updated) };
  }

  async remove(id: string): Promise<boolean> {
    return this.repo.deleteById(id);
  }
}
