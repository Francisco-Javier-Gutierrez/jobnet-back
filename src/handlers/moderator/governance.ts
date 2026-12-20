/**
 * LEGACY FACADE: moderation governance handlers now live in
 * `src/modules/moderation/presentation/governance.controller.ts`.
 */
export {
  getAuditLogs,
  getBlockedDomains,
  toggleUserBlock,
  getModeratorConcurrencyAlerts,
} from "../../modules/moderation/presentation/governance.controller";
