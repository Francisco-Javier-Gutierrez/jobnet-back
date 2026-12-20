/**
 * LEGACY FACADE: DTO presenters now live in their domain modules
 * (`modules/jobs/application/vacancy-enricher` and `modules/identity/application/profile-presenter`).
 */
export {
  formatSalary,
  getEstadoBadge,
  formatUbicacion,
  enrichJobItem,
} from "../modules/jobs/application/vacancy-enricher";
export type {
  JobItemInput,
  EnrichedJobItem,
  EstadoBadge,
  JobUserContext,
} from "../modules/jobs/application/vacancy-enricher";
export { enrichProfileItem } from "../modules/identity/application/profile-presenter";
