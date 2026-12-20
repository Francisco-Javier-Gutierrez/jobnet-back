/**
 * LEGACY FACADE: catalog handlers now live in `src/modules/catalog/presentation/catalog.controller.ts`.
 * Kept for existing routes/tests until they import the module directly.
 */
export {
  getCatalog,
  createCatalogItem,
  updateCatalogItem,
  deleteCatalogItem,
} from "../modules/catalog/presentation/catalog.controller";
