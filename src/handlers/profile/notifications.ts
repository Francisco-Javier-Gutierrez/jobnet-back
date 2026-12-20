/**
 * LEGACY FACADE: notification/push handlers now live in
 * `src/modules/notifications/presentation/`.
 */
export {
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
  deleteAllNotifications,
  notifyCvInteraction,
  getPushSubscribers,
  sendCustomPushNotification,
} from "../../modules/notifications/presentation/notifications.controller";
export {
  savePushSubscription,
  deletePushSubscription,
  getVapidPublicKey,
} from "../../modules/notifications/presentation/push-subscriptions.controller";
