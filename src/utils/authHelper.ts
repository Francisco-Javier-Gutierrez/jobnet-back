import {
  createTokenVerifier,
  normalizeRole,
  resolveAuthContext,
  unauthenticatedContext,
} from "../shared/auth";
import type { AuthContext, AuthSource, JwtPayload, TokenVerifier } from "../shared/auth";

/**
 * LEGACY FACADE: authorization logic now lives in `src/shared/auth`.
 * This file keeps the existing exports for legacy handlers/tests until F3 migrates them.
 */

let verifierInstance: TokenVerifier | null = null;

export const getVerifier = (): TokenVerifier | null => {
  const userPoolId = process.env.COGNITO_USER_POOL_ID;
  const isLocal =
    userPoolId === "us-east-1_local" ||
    !userPoolId ||
    process.env.IS_OFFLINE === "true" ||
    process.env.NODE_ENV === "test";

  if (isLocal) {
    return null;
  }

  if (!verifierInstance) {
    verifierInstance = createTokenVerifier({
      userPoolId: userPoolId as string,
      tokenUse: null,
      clientId: null,
    });
  }
  return verifierInstance;
};

export type { AuthSource, AuthContext };
export { normalizeRole };

/**
 * Header-based identity (x-user-id / x-user-role / x-user-email) is ONLY allowed
 * for local development (IS_OFFLINE=true) and the automated test runner.
 * In production, identity must always come from a verified Cognito authorizer/JWT.
 */
export const isHeaderAuthAllowed = (): boolean =>
  process.env.IS_OFFLINE === "true" ||
  process.env.NODE_ENV === "test" ||
  process.env.VITEST === "true";

/**
 * TEMPORARY F3 SHIM: legacy tests call handlers with no headers under NODE_ENV=test.
 * Real requests either have headers/authorizer claims or run in production where this returns false.
 * Remove once legacy tests are migrated to authenticated fixtures.
 */
export const isLegacyHeaderlessTestEvent = (
  event: { headers?: Record<string, unknown> | null } | null | undefined,
): boolean =>
  process.env.NODE_ENV === "test" &&
  process.env.IS_OFFLINE !== "true" &&
  (event?.headers === undefined || event?.headers === null);

/** True for ADMIN or MODERATOR (auth context already normalizes legacy roles). */
export const isPrivilegedAuth = (auth: AuthContext): boolean => auth.isAdmin || auth.isModerator;

export const extractAuthContext = async (event: any): Promise<AuthContext> => {
  if (!event) return unauthenticatedContext();

  return resolveAuthContext(event, {
    allowHeaderAuth: isHeaderAuthAllowed(),
    verifyToken: async (token: string): Promise<JwtPayload | null> => {
      const verifier = getVerifier();
      if (!verifier) return null;
      try {
        return await verifier.verify(token);
      } catch (err) {
        console.warn("Token verification failed in authHelper:", err);
        return null;
      }
    },
  });
};
