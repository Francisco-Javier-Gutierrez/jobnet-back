/**
 * LEGACY FACADE: admin terms API/use cases now live in
 * `src/modules/admin/{application/terms.service,presentation/terms.controller}.ts`.
 */
export {
  DEFAULT_TERMS,
  compareSemver,
  processPendingTermsBroadcasts,
  publishAndBroadcastTerms,
  syncPublishedTerms,
} from "../../modules/admin/application/terms.service";
export {
  getTermsVersion,
  getTermsHistory,
  updateTermsAndBroadcast,
} from "../../modules/admin/presentation/terms.controller";
