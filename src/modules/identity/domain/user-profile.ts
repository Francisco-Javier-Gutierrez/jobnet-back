/** Identity domain: canonical UserProfile model and enums. */

export enum AccountStatus {
  ACTIVE = "ACTIVO",
  PENDING_ROLE = "PENDIENTE_ROL",
  UNDER_REVIEW = "REVISION",
  SUSPENDED = "SUSPENDIDA",
  SUSPENDED_TEMPORARY = "SUSPENDIDA_TEMPORAL",
  BLOCKED = "BLOQUEADA",
}

export enum VerificationStatus {
  VERIFIED = "VERIFICADA",
  PENDING = "PENDIENTE",
  UNDER_REVIEW = "En revisión",
  REJECTED = "RECHAZADA",
}

export interface UserOrganizationInfo {
  verified: boolean;
  verificationStatus?: string;
  verificationMethod?: string;
  corporateDomain?: string;
  rfc?: string;
  legalName?: string;
  commercialName?: string;
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  role: string;
  accountStatus: string;
  photoUrl?: string;
  bio?: string;
  phone?: string;
  skills: string[];
  organization: UserOrganizationInfo;
  createdAt: string;
  updatedAt?: string;
}
