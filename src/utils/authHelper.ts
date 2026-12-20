import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { getDocumentClient } from "../infrastructure/aws/dynamo.client";
import {
  createTokenVerifier,
  normalizeRole,
  resolveAuthContext,
  resolveRoleFlags,
  unauthenticatedContext,
} from "../shared/auth";
import type { AuthContext, AuthSource, JwtPayload, TokenVerifier } from "../shared/auth";
import { Keys } from "../shared/db/keys";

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
      clientId: process.env.COGNITO_CLIENT_ID?.trim() || null,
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

const ACTIVE_ROLES = new Set(["ADMIN", "MODERATOR", "CANDIDATO", "ORGANIZACION"]);

const canResolveProfileRole = (): boolean =>
  process.env.NODE_ENV !== "test" &&
  process.env.VITEST !== "true" &&
  process.env.IS_OFFLINE !== "true";

/**
 * Cognito tokens may omit custom:role/custom:tipoUsuario (e.g. federated or
 * legacy users). Resolve the canonical role from the DynamoDB profile so
 * authorization checks keep working with a valid Bearer token.
 */
const resolveProfileRoleFromDb = async (userId: string): Promise<string> => {
  const tableName = process.env.DYNAMODB_TABLE?.trim();
  if (!tableName || !userId) return "";
  try {
    const result = await getDocumentClient().send(
      new GetCommand({
        TableName: tableName,
        Key: Keys.profile(userId),
      }),
    );
    const item = (result.Item ?? {}) as Record<string, unknown>;
    return normalizeRole(item.tipoUsuario ?? item.role);
  } catch (err) {
    console.warn("Could not resolve caller profile role from DynamoDB:", {
      error: err instanceof Error ? err.message : String(err),
    });
    return "";
  }
};

export const extractAuthContext = async (event: any): Promise<AuthContext> => {
  if (!event) return unauthenticatedContext();

  const auth = await resolveAuthContext(event, {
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

  if (
    auth.isAuthenticated &&
    auth.userId &&
    !ACTIVE_ROLES.has(auth.role) &&
    canResolveProfileRole()
  ) {
    const profileRole = await resolveProfileRoleFromDb(auth.userId);
    if (profileRole) {
      const flags = resolveRoleFlags(profileRole, []);
      return {
        ...auth,
        role: profileRole,
        isAdmin: auth.isAdmin || flags.isAdmin,
        isModerator: auth.isModerator || flags.isModerator,
      };
    }
  }

  return auth;
};
