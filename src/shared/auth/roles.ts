/**
 * Canonical JobNet roles and normalization of legacy aliases.
 * Values preserve the Spanish wire/DB representation used by the frontend and existing data.
 */
export enum Role {
  CANDIDATE = "CANDIDATO",
  ORGANIZATION = "ORGANIZACION",
  ADMIN = "ADMIN",
  MODERATOR = "MODERATOR",
  PENDING = "PENDIENTE",
}

/**
 * Normalizes legacy, English, or placeholder role strings into canonical JobNet roles.
 * Returns "" when the input is empty or a generic placeholder ("USER", "BLANK").
 */
export function normalizeRole(raw?: unknown): string {
  const upper = (raw ?? "").toString().trim().toUpperCase();
  if (!upper || upper === "USER" || upper === "BLANK") return "";
  if (upper === "CANDIDATE") return Role.CANDIDATE;
  if (upper === "COMPANY" || upper === "EMPRESA") return Role.ORGANIZATION;
  if (upper === "MODERADOR") return Role.MODERATOR;
  return upper;
}

export function isAdminRole(role: string): boolean {
  return normalizeRole(role) === Role.ADMIN;
}

export function isModeratorRole(role: string): boolean {
  const normalized = normalizeRole(role);
  return normalized === Role.ADMIN || normalized === Role.MODERATOR;
}
