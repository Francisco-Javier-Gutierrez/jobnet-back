import { Router } from "express";
import { adaptHandler } from "../infrastructure/express/lambda-adapter";
import { getTermsVersion } from "../modules/admin/presentation/terms.controller";
import { getVapidPublicKey } from "../modules/notifications/presentation/push-subscriptions.controller";
import { listProfiles, lookupProfilesByEmail } from "../modules/identity/presentation/profile.controller";
import { getUserAiCooldown } from "../modules/applications/presentation/application-query.controller";
import {
  getUploadPresignedUrl,
  getViewPresignedUrl,
  sendNotificationEmail,
} from "../modules/storage/presentation/uploads.controller";

const router = Router();

// Storage Presigned URLs & Email Notification
router.get("/upload-url", adaptHandler(getUploadPresignedUrl));
router.get("/view-url", adaptHandler(getViewPresignedUrl));
router.post("/notify", adaptHandler(sendNotificationEmail));

// AI Cooldown status (per user TTL)
router.get("/ai/cooldown", adaptHandler(getUserAiCooldown));

// Public Profiles Directory + minimal auth-flow lookup
router.post("/profiles/lookup", adaptHandler(lookupProfilesByEmail));
router.get("/profiles", adaptHandler(listProfiles));

// Terms Version
router.get("/terms/version", adaptHandler(getTermsVersion));

// VAPID Public Key for Web Push
router.get("/push/vapid-key", adaptHandler(getVapidPublicKey));

export default router;
