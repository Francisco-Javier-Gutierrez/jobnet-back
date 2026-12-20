import { Router } from "express";
import { adaptHandler } from "../infrastructure/express/lambda-adapter";
import { getMyApplications } from "../modules/applications/presentation/application-query.controller";
import { updateApplicationStatus } from "../modules/applications/presentation/application-command.controller";

const router = Router();

router.get("/", adaptHandler(getMyApplications));
router.get("/my-applications", adaptHandler(getMyApplications));
router.put("/:jobId/:candidateId/status", adaptHandler(updateApplicationStatus));

export default router;
