import { normalizeRole, Role } from "../../../shared/auth/roles";
import { extractIdFromPk, Keys, Prefix } from "../../../shared/db/keys";
import type { UserProfile } from "../domain/user-profile";

type DynamoItem = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const bool = (value: unknown): boolean => value === true;
const strArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/**
 * Tolerant reader: accepts canonical fields and legacy Spanish aliases.
 */
export function fromUserProfileItem(item: DynamoItem): UserProfile {
  const pk = str(item.PK);
  const id = str(item.id) || extractIdFromPk(pk, Prefix.USER) || str(item.userId);
  const role =
    normalizeRole(item.role ?? item.tipoUsuario ?? item.userRole) || str(item.tipoUsuario);
  return {
    id,
    email: str(item.email) || str(item.correo),
    name: str(item.name) || str(item.nombre) || str(item.nombreComercial) || str(item.razonSocial),
    role,
    accountStatus: str(item.accountStatus) || str(item.estadoCuenta) || "ACTIVO",
    photoUrl: str(item.photoUrl) || str(item.fotoPerfil) || str(item.avatarUrl) || undefined,
    bio: str(item.bio) || str(item.biografia) || undefined,
    phone: str(item.phone) || str(item.telefono) || undefined,
    skills: strArray(item.skills ?? item.habilidades),
    organization: {
      verified: bool(item.organizationVerified ?? item.organizacionVerificada),
      verificationStatus:
        str(item.verificationStatus) || str(item.estatusVerificacion) || undefined,
      verificationMethod: str(item.verificationMethod) || str(item.metodoVerificacion) || undefined,
      corporateDomain: str(item.corporateDomain) || str(item.dominioCorporativo) || undefined,
      rfc: str(item.rfc) || str(item.taxId) || undefined,
      legalName: str(item.legalName) || str(item.razonSocial) || undefined,
      commercialName: str(item.commercialName) || str(item.nombreComercial) || undefined,
    },
    createdAt: str(item.createdAt) || str(item.fechaCreacion),
    updatedAt: str(item.updatedAt) || str(item.fechaActualizacion) || undefined,
  };
}

/**
 * Canonical writer: always writes canonical fields + GSI1 role/status index.
 */
export function toUserProfileItem(profile: UserProfile): DynamoItem {
  const role = profile.role || Role.CANDIDATE;
  const accountStatus = profile.accountStatus || "ACTIVO";
  return {
    ...Keys.profile(profile.id),
    ...Keys.profileRoleIndex(role, accountStatus),
    id: profile.id,
    role,
    accountStatus,
    email: profile.email,
    name: profile.name,
    ...(profile.photoUrl ? { photoUrl: profile.photoUrl } : {}),
    ...(profile.bio ? { bio: profile.bio } : {}),
    ...(profile.phone ? { phone: profile.phone } : {}),
    skills: profile.skills,
    organizationVerified: profile.organization.verified,
    ...(profile.organization.verificationStatus
      ? { verificationStatus: profile.organization.verificationStatus }
      : {}),
    ...(profile.organization.verificationMethod
      ? { verificationMethod: profile.organization.verificationMethod }
      : {}),
    ...(profile.organization.corporateDomain
      ? { corporateDomain: profile.organization.corporateDomain }
      : {}),
    ...(profile.organization.rfc ? { rfc: profile.organization.rfc } : {}),
    ...(profile.organization.legalName ? { legalName: profile.organization.legalName } : {}),
    ...(profile.organization.commercialName
      ? { commercialName: profile.organization.commercialName }
      : {}),
    createdAt: profile.createdAt,
    ...(profile.updatedAt ? { updatedAt: profile.updatedAt } : {}),
  };
}
