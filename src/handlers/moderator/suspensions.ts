/**
 * LEGACY FACADE: suspension moderation handlers now live in
 * `src/modules/moderation/presentation/suspensions.controller.ts`.
 */
export {
  initiateSuspension,
  cancelSuspension,
  confirmSuspension,
  getSuspensionStatus,
  handleSuspensionExpiry,
} from "../../modules/moderation/presentation/suspensions.controller";
