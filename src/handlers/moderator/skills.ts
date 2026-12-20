/**
 * LEGACY FACADE: skill suggestion moderation handlers now live in
 * `src/modules/moderation/presentation/skills.controller.ts`.
 */
export {
  getLevenshteinDistance,
  getSuggestedSkills,
  createSkillSuggestion,
  resolveSkillSuggestion,
} from "../../modules/moderation/presentation/skills.controller";
