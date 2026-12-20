/**
 * LEGACY FACADE: upload/storage handlers now live in
 * `src/modules/storage/presentation/uploads.controller.ts`.
 */
export {
  getUploadPresignedUrl,
  sendNotificationEmail,
  getViewPresignedUrl,
} from "../../modules/storage/presentation/uploads.controller";
