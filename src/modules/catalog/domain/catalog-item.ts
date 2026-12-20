/** Catalog domain: catalog items (skills, categories, etc.). */

export interface CatalogItem {
  id: string;
  name: string;
  normalizedName: string;
  category: string;
  createdAt: string;
  updatedAt?: string;
}
