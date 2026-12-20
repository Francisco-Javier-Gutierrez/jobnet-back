import { Router } from "express";
import { adaptHandler } from "../infrastructure/express/lambda-adapter";
import { getUserAiCooldown } from "../modules/applications/presentation/application-query.controller";

const router = Router();

// AI Cooldown status (per user TTL)
router.get("/cooldown", adaptHandler(getUserAiCooldown));

export default router;
