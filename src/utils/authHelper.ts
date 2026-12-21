import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { getDocumentClient } from "../infrastructure/aws/dynamo.client";
import {
  createTokenVerifier,
  normalizeRole,
  resolveAuthContext,
  resolveRoleFlags,
  unauthenticatedContext,
} from "../shared/auth";
import type { AuthContext, AuthSource, JwtPayload, TokenVerifier } from "../shared/auth";
import { Keys, Prefix } from "../shared/db/keys";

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
    const clientId = process.env.COGNITO_CLIENT_ID?.trim();
    if (!clientId) {
      // Fail closed: without the expected app client the verifier cannot bind
      // tokens to this application (audience/client_id validation).
      console.error(
        "COGNITO_CLIENT_ID is not configured; JWT verification disabled (fail-closed).",
      );
      return null;
    }
    verifierInstance = createTokenVerifier({
      userPoolId: userPoolId as string,
      tokenUse: null,
      clientId,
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

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null;

const isGoogleFederatedClaims = (claims: unknown): boolean => {
  if (!isRecord(claims)) return false;
  const username = String(claims["cognito:username"] ?? claims.username ?? "").toLowerCase();
  if (username.startsWith("google_")) return true;
  const identities = claims.identities;
  if (typeof identities === "string") return identities.toLowerCase().includes("google");
  if (Array.isArray(identities)) {
    return identities.some((identity) => {
      if (typeof identity === "string") return identity.toLowerCase().includes("google");
      if (!isRecord(identity)) return false;
      return String(identity.providerName ?? "").toLowerCase() === "google";
    });
  }
  return false;
};

const extractAuthorizerClaims = (event: unknown): UnknownRecord | null => {
  if (!isRecord(event)) return null;
  const requestContext = event.requestContext;
  if (!isRecord(requestContext)) return null;
  const authorizer = requestContext.authorizer;
  if (!isRecord(authorizer)) return null;
  const jwt = authorizer.jwt;
  if (isRecord(jwt) && isRecord(jwt.claims)) return jwt.claims;
  if (isRecord(authorizer.claims)) return authorizer.claims;
  return null;
};

interface LinkedProfile {
  userId: string;
  role: string;
}

/**
 * Google federated tokens carry the federated Cognito `sub`, which may differ
 * from the canonical profile that stores it in `linkedGoogleSub`. Mirror the
 * frontend account-linking rule so authorization uses the linked profile role.
 */
const resolveLinkedProfileFromDb = async (linkedGoogleSub: string): Promise<LinkedProfile | null> => {
  const tableName = process.env.DYNAMODB_TABLE?.trim();
  if (!tableName || !linkedGoogleSub) return null;
  try {
    let exclusiveStartKey: Record<string, unknown> | undefined;
    let pages = 0;
    const matches: LinkedProfile[] = [];
    do {
      if (pages >= 20) {
        console.warn("Linked profile lookup exceeded page cap; failing closed");
        return null;
      }
      pages += 1;
      const result = await getDocumentClient().send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :profile",
          FilterExpression: "linkedGoogleSub = :sub",
          ExpressionAttributeNames: { "#role": "role" },
          ExpressionAttributeValues: {
            ":profile": Prefix.PROFILE_INDEX,
            ":sub": linkedGoogleSub,
          },
          ProjectionExpression: "PK, tipoUsuario, #role",
          ExclusiveStartKey: exclusiveStartKey,
        }),
      );
      const candidates = ((result.Items ?? []) as UnknownRecord[])
        .map((item) => {
          const pk = typeof item.PK === "string" ? item.PK : "";
          return {
            userId: pk.startsWith("USER#") ? pk.slice("USER#".length) : "",
            role: normalizeRole(item.tipoUsuario ?? item.role),
          };
        })
        .filter((item) => item.userId && item.role);
      matches.push(...candidates);
      exclusiveStartKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);

    const uniqueMatches = Array.from(
      new Map(matches.map((item) => [item.userId, item])).values(),
    );
    if (uniqueMatches.length === 1) return uniqueMatches[0];
    if (uniqueMatches.length > 1) {
      // Multiple profiles linked to the same Google sub is ambiguous; fail closed
      // instead of silently selecting the most privileged account.
      console.warn("Multiple profiles linked to the same Google sub; refusing role remap", {
        count: uniqueMatches.length,
      });
      return null;
    }
    return null;
  } catch (err) {
    console.warn("Could not resolve linked profile from DynamoDB:", {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
};

export const extractAuthContext = async (event: any): Promise<AuthContext> => {
  if (!event) return unauthenticatedContext();

  let verifiedPayload: JwtPayload | null = null;
  const auth = await resolveAuthContext(event, {
    allowHeaderAuth: isHeaderAuthAllowed(),
    verifyToken: async (token: string): Promise<JwtPayload | null> => {
      const verifier = getVerifier();
      if (!verifier) return null;
      try {
        const payload = await verifier.verify(token);
        verifiedPayload = payload;
        return payload;
      } catch (err) {
        console.warn("Token verification failed in authHelper:", err);
        return null;
      }
    },
  });

  if (auth.isAuthenticated && auth.userId && canResolveProfileRole()) {
    const isGoogleFederated =
      isGoogleFederatedClaims(verifiedPayload) ||
      isGoogleFederatedClaims(extractAuthorizerClaims(event));
    if (isGoogleFederated) {
      const linkedProfile = await resolveLinkedProfileFromDb(auth.userId);
      if (linkedProfile) {
        const flags = resolveRoleFlags(linkedProfile.role, []);
        return {
          ...auth,
          userId: linkedProfile.userId,
          role: linkedProfile.role,
          isAdmin: flags.isAdmin,
          isModerator: flags.isModerator,
        };
      }
    }

    if (!ACTIVE_ROLES.has(auth.role)) {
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
  }

  return auth;
};
