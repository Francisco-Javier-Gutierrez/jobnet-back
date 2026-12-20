/**
 * LEGACY FACADE: vacancy handlers now live in `src/modules/jobs/presentation/`.
 * Kept for existing routes/tests until they import the module controllers directly.
 */
export { getJobs, getJobById } from "../../modules/jobs/presentation/vacancy-query.controller";
export {
  createJob,
  updateJob,
  deleteJob,
} from "../../modules/jobs/presentation/vacancy-command.controller";
export { checkVacancyExpirations } from "../../modules/jobs/presentation/vacancy-expiration.controller";
export { evaluateAndTriggerVacancyExpirations } from "../../modules/jobs/application/vacancy-expiration.service";
