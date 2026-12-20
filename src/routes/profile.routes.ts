import { Router } from "express";
import { adaptHandler } from "../infrastructure/express/lambda-adapter";
import { getProfile, updateProfile } from "../modules/identity/presentation/profile.controller";
import {
  getDeleteRequirements,
  deleteAccount,
} from "../modules/identity/presentation/account-deletion.controller";
import {
  getProfileVacancies,
  getProfilePosts,
  getProfileBookmarks,
} from "../modules/identity/presentation/activity.controller";
import {
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
  deleteAllNotifications,
  notifyCvInteraction,
} from "../modules/notifications/presentation/notifications.controller";
import {
  savePushSubscription,
  deletePushSubscription,
} from "../modules/notifications/presentation/push-subscriptions.controller";

const router = Router();

// Profile CRUD & Sub-resources
router.get("/:id/delete-requirements", adaptHandler(getDeleteRequirements));
router.get("/:id", adaptHandler(getProfile));
router.post("/:id", adaptHandler(updateProfile));
router.delete("/:id", adaptHandler(deleteAccount));
router.get("/:id/vacancies", adaptHandler(getProfileVacancies));
router.get("/:id/posts", adaptHandler(getProfilePosts));
router.get("/:id/bookmarks", adaptHandler(getProfileBookmarks));

// In-app Notifications
router.get("/:id/notifications", adaptHandler(getNotifications));
router.post("/:id/notifications/read-all", adaptHandler(markAllNotificationsRead));
router.post("/:id/notifications/:notifId/read", adaptHandler(markNotificationRead));
router.delete("/:id/notifications", adaptHandler(deleteAllNotifications));
router.delete("/:id/notifications/:notifId", adaptHandler(deleteNotification));

// Push Subscriptions
router.post("/:id/push-subscriptions", adaptHandler(savePushSubscription));
router.delete("/:id/push-subscriptions", adaptHandler(deletePushSubscription));

// Candidate CV Interaction Alert
router.post("/:id/cv-interaction", adaptHandler(notifyCvInteraction));

export default router;
