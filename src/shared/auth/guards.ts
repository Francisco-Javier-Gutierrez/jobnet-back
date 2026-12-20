import { ForbiddenError, UnauthorizedError } from "../errors/app-error";
import { Role } from "./roles";
import type { AuthContext } from "./auth-context";

export function hasAuthenticatedIdentity(auth: AuthContext): boolean {
  return Boolean(auth.isAuthenticated && auth.userId);
}

export function requireAuth(auth: AuthContext): void {
  if (!hasAuthenticatedIdentity(auth)) {
    throw new UnauthorizedError();
  }
}

export function hasAnyRole(auth: AuthContext, roles: Role[]): boolean {
  return Boolean(auth.role && roles.includes(auth.role as Role));
}

export function requireRole(auth: AuthContext, roles: Role[]): void {
  requireAuth(auth);
  if (auth.isAdmin) return; // admin is implicitly allowed everywhere
  if (!hasAnyRole(auth, roles)) {
    throw new ForbiddenError();
  }
}

export function isOwnerOrPrivileged(
  auth: AuthContext,
  ownerId: string | null | undefined,
): boolean {
  if (!hasAuthenticatedIdentity(auth)) return false;
  if (auth.isAdmin || auth.isModerator) return true;
  return Boolean(ownerId) && auth.userId === ownerId;
}

export function requireOwnerOrPrivileged(
  auth: AuthContext,
  ownerId: string | null | undefined,
): void {
  requireAuth(auth);
  if (!isOwnerOrPrivileged(auth, ownerId)) {
    throw new ForbiddenError();
  }
}

export function requireAdmin(auth: AuthContext): void {
  requireRole(auth, [Role.ADMIN]);
}

export function requireModerator(auth: AuthContext): void {
  requireRole(auth, [Role.MODERATOR]);
}
