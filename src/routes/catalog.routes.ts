import { Router } from "express";
import { adaptHandler } from "../infrastructure/express/lambda-adapter";
import {
  getCatalog,
  createCatalogItem,
  updateCatalogItem,
  deleteCatalogItem,
} from "../modules/catalog/presentation/catalog.controller";

const router = Router();

router.get("/", adaptHandler(getCatalog));
router.post("/", adaptHandler(createCatalogItem));
router.put("/:id", adaptHandler(updateCatalogItem));
router.delete("/:id", adaptHandler(deleteCatalogItem));

export default router;
