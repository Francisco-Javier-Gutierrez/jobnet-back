import { CognitoJwtVerifier } from "aws-jwt-verify";

export interface JwtPayload {
  sub?: string;
  email?: string;
  scope?: string | string[];
  scp?: string | string[];
  "cognito:groups"?: string | string[];
  "custom:role"?: string;
  "custom:tipoUsuario"?: string;
  "custom:groups"?: string | string[];
  [claim: string]: unknown;
}

export interface TokenVerifier {
  verify(token: string): Promise<JwtPayload>;
}

export interface TokenVerifierConfig {
  userPoolId: string;
  tokenUse?: "id" | "access" | null;
  clientId?: string | null;
}

/** Creates a Cognito JWT verifier behind a minimal, testable interface. */
export function createTokenVerifier(config: TokenVerifierConfig): TokenVerifier {
  const verifier = CognitoJwtVerifier.create({
    userPoolId: config.userPoolId,
    tokenUse: config.tokenUse ?? null,
    clientId: config.clientId ?? null,
  });
  return {
    verify: async (token: string): Promise<JwtPayload> =>
      (await verifier.verify(token)) as unknown as JwtPayload,
  };
}

/** Caches the underlying verifier instance lazily (one per cache object). */
export function createCachedTokenVerifier(config: TokenVerifierConfig): TokenVerifier {
  let cached: TokenVerifier | null = null;
  return {
    verify: (token: string): Promise<JwtPayload> => {
      cached ??= createTokenVerifier(config);
      return cached.verify(token);
    },
  };
}
