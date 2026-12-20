/**
 * LEGACY FACADE: incidents handlers now live in
 * `src/modules/moderation/presentation/incidents.controller.ts`.
 * Re-exports preserve the public API used by routes and tests.
 */
export {
  getIncidents,
  createIncident,
  resolveIncident,
} from "../../modules/moderation/presentation/incidents.controller";
