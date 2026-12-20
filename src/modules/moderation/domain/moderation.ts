/** Moderation domain: incidents, audit log, blocked domains, suspensions and verification requests. */

export enum IncidentStatus {
  PENDING = "PENDIENTE",
  UNDER_REVIEW = "EVALUACION",
  BLOCKED = "BLOQUEADO",
  RESOLVED = "RESUELTO",
}

export type AuditTargetType = "ORGANIZACION" | "VACANTE" | "CANDIDATO" | "INCIDENTE" | "POST";

export interface Incident {
  id: string;
  targetType: string;
  targetId: string;
  targetTitle: string;
  jobId?: string;
  jobTitle?: string;
  postId?: string;
  postTitle?: string;
  companyId?: string;
  companyName?: string;
  candidateId?: string;
  candidateName?: string;
  reporterId: string;
  reporter: string;
  reason: string;
  severity: string;
  category: string;
  status: string;
  auditState?: string;
  resolutionNotes?: string;
  resolvedByRole?: string;
  resolvedByUserId?: string;
  assignedModeratorId?: string;
  assignedModeratorName?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface AuditEntry {
  id: string;
  targetId: string;
  targetType: string;
  action: string;
  reason: string;
  executorId: string;
  timestamp: string;
  fecha?: string;
  hora?: string;
}

export interface BlockedDomainRecord {
  domain: string;
  reason: string;
  companyId?: string;
  blockedAt: string;
}

export interface SuspensionGraceRecord {
  companyId: string;
  reason: string;
  status: string;
  initiatedByRole: string;
  initiatedByUserId: string;
  createdAt: string;
  gracePeriodEnd: string;
  ttl: number;
}

export interface VerificationRequest {
  companyId: string;
  status: string;
  submittedAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  notes?: string;
}
