import { Router } from "express";
import { adaptHandler } from "../infrastructure/express/lambda-adapter";
import { getAdminAnalytics } from "../handlers/admin";
import {
  getTermsHistory,
  updateTermsAndBroadcast,
} from "../modules/admin/presentation/terms.controller";
import {
  getPushSubscribers,
  sendCustomPushNotification,
} from "../modules/notifications/presentation/notifications.controller";

const router = Router();

router.get("/analytics", adaptHandler(getAdminAnalytics));
router.get("/terms/history", adaptHandler(getTermsHistory));
router.post("/terms/update", adaptHandler(updateTermsAndBroadcast));
router.get("/push-subscribers", adaptHandler(getPushSubscribers));
router.post("/push-broadcast", adaptHandler(sendCustomPushNotification));

export default router;
