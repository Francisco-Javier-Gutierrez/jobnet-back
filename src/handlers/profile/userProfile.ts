/**
 * LEGACY FACADE: profile handlers now live in `src/modules/identity/presentation/`.
 */
export {
  getProfile,
  updateProfile,
  listProfiles,
  lookupProfilesByEmail,
  isProfileOwner,
} from "../../modules/identity/presentation/profile.controller";
export {
  getDeleteRequirements,
  deleteAccount,
} from "../../modules/identity/presentation/account-deletion.controller";
