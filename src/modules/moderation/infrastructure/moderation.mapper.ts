import { Keys, Prefix } from "../../../shared/db/keys";
import { extractIdFromPk } from "../../../shared/db/keys";
import { IncidentStatus } from "../domain/moderation";
import type {
  AuditEntry,
  BlockedDomainRecord,
  Incident,
  SuspensionGraceRecord,
  VerificationRequest,
} from "../domain/moderation";

type DynamoItem = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const optStr = (value: unknown): string | undefined => (str(value) ? str(value) : undefined);

function normalizeIncidentStatus(raw: unknown): string {
  const value = str(raw).trim().toUpperCase();
  if (value === IncidentStatus.UNDER_REVIEW || value === "EN_REVISION") {
    return IncidentStatus.UNDER_REVIEW;
  }
  if (value === IncidentStatus.BLOCKED || value === "BLOQUEADA") return IncidentStatus.BLOCKED;
  if (value === IncidentStatus.RESOLVED || value === "RESUELTA") return IncidentStatus.RESOLVED;
  return IncidentStatus.PENDING;
}

export function fromIncidentItem(item: DynamoItem): Incident {
  const jobId = optStr(item.jobId);
  const postId = optStr(item.postId);
  const companyId = optStr(item.companyId);
  const targetType =
    optStr(item.targetType) ||
    (jobId ? "VACANTE" : postId ? "POST" : companyId ? "ORGANIZACION" : "GENERAL");
  return {
    id: optStr(item.id) || extractIdFromPk(str(item.PK), Prefix.INCIDENT),
    targetType,
    targetId: optStr(item.targetId) || jobId || postId || companyId || "",
    targetTitle:
      optStr(item.targetTitle) ||
      optStr(item.jobTitle) ||
      optStr(item.postTitle) ||
      optStr(item.companyName) ||
      "Contenido sin título",
    ...(jobId ? { jobId } : {}),
    ...(optStr(item.jobTitle) ? { jobTitle: optStr(item.jobTitle) } : {}),
    ...(postId ? { postId } : {}),
    ...(optStr(item.postTitle) ? { postTitle: optStr(item.postTitle) } : {}),
    ...(companyId ? { companyId } : {}),
    ...(optStr(item.companyName) ? { companyName: optStr(item.companyName) } : {}),
    ...(optStr(item.candidateId) ? { candidateId: optStr(item.candidateId) } : {}),
    ...(optStr(item.candidateName) ? { candidateName: optStr(item.candidateName) } : {}),
    reporterId: optStr(item.reporterId) || "",
    reporter: optStr(item.reporter) || "Anónimo",
    reason: optStr(item.reason) || "",
    severity: optStr(item.severity) || "media",
    category: optStr(item.category) || optStr(item.infraccion) || "otro",
    status: normalizeIncidentStatus(item.status ?? item.estatus),
    ...(optStr(item.auditState) ? { auditState: optStr(item.auditState) } : {}),
    ...(optStr(item.resolutionNotes) ? { resolutionNotes: optStr(item.resolutionNotes) } : {}),
    ...(optStr(item.resolvedByRole) ? { resolvedByRole: optStr(item.resolvedByRole) } : {}),
    ...(optStr(item.resolvedByUserId) ? { resolvedByUserId: optStr(item.resolvedByUserId) } : {}),
    ...(optStr(item.assignedModeratorId)
      ? { assignedModeratorId: optStr(item.assignedModeratorId) }
      : {}),
    ...(optStr(item.assignedModeratorName)
      ? { assignedModeratorName: optStr(item.assignedModeratorName) }
      : {}),
    createdAt: optStr(item.createdAt) || optStr(item.fechaCreacion) || "",
    ...(optStr(item.updatedAt) || optStr(item.fechaActualizacion)
      ? { updatedAt: optStr(item.updatedAt) || optStr(item.fechaActualizacion) }
      : {}),
  };
}

export function toIncidentItem(incident: Incident): DynamoItem {
  return {
    ...Keys.incident(incident.id),
    ...Keys.incidentIndex(incident.status, incident.createdAt),
    id: incident.id,
    targetType: incident.targetType,
    targetId: incident.targetId,
    targetTitle: incident.targetTitle,
    ...(incident.jobId ? { jobId: incident.jobId } : {}),
    ...(incident.jobTitle ? { jobTitle: incident.jobTitle } : {}),
    ...(incident.postId ? { postId: incident.postId } : {}),
    ...(incident.postTitle ? { postTitle: incident.postTitle } : {}),
    ...(incident.companyId ? { companyId: incident.companyId } : {}),
    ...(incident.companyName ? { companyName: incident.companyName } : {}),
    ...(incident.candidateId ? { candidateId: incident.candidateId } : {}),
    ...(incident.candidateName ? { candidateName: incident.candidateName } : {}),
    reporterId: incident.reporterId,
    reporter: incident.reporter,
    reason: incident.reason,
    severity: incident.severity,
    category: incident.category,
    status: incident.status,
    ...(incident.auditState ? { auditState: incident.auditState } : {}),
    ...(incident.resolutionNotes ? { resolutionNotes: incident.resolutionNotes } : {}),
    ...(incident.resolvedByRole ? { resolvedByRole: incident.resolvedByRole } : {}),
    ...(incident.resolvedByUserId ? { resolvedByUserId: incident.resolvedByUserId } : {}),
    ...(incident.assignedModeratorId ? { assignedModeratorId: incident.assignedModeratorId } : {}),
    ...(incident.assignedModeratorName
      ? { assignedModeratorName: incident.assignedModeratorName }
      : {}),
    createdAt: incident.createdAt,
    ...(incident.updatedAt ? { updatedAt: incident.updatedAt } : {}),
  };
}

export function fromAuditItem(item: DynamoItem): AuditEntry {
  return {
    id: optStr(item.id) || optStr(item.auditId) || extractIdFromPk(str(item.PK), Prefix.AUDIT),
    targetId: optStr(item.targetId) || "",
    targetType: optStr(item.targetType) || "",
    action: optStr(item.action) || "",
    reason: optStr(item.reason) || "",
    executorId: optStr(item.executorId) || "MODERATOR_SYSTEM",
    timestamp: optStr(item.timestamp) || "",
    ...(optStr(item.fecha) ? { fecha: optStr(item.fecha) } : {}),
    ...(optStr(item.hora) ? { hora: optStr(item.hora) } : {}),
  };
}

export function toAuditItem(entry: AuditEntry): DynamoItem {
  return {
    ...Keys.auditLog(entry.id),
    ...Keys.auditLogIndex(entry.timestamp),
    id: entry.id,
    targetId: entry.targetId,
    targetType: entry.targetType,
    action: entry.action,
    reason: entry.reason,
    executorId: entry.executorId,
    timestamp: entry.timestamp,
    ...(entry.fecha ? { fecha: entry.fecha } : {}),
    ...(entry.hora ? { hora: entry.hora } : {}),
  };
}

export function fromBlockedDomainItem(domain: string, item: DynamoItem): BlockedDomainRecord {
  return {
    domain: optStr(item.domain) || domain,
    reason: optStr(item.reason) || "",
    ...(optStr(item.companyId) ? { companyId: optStr(item.companyId) } : {}),
    blockedAt: optStr(item.blockedAt) || "",
  };
}

export function toBlockedDomainItem(record: BlockedDomainRecord): DynamoItem {
  return {
    ...Keys.blockedDomain(record.domain),
    domain: record.domain,
    reason: record.reason,
    blockedAt: record.blockedAt,
    ...(record.companyId ? { companyId: record.companyId } : {}),
  };
}

export function fromSuspensionItem(companyId: string, item: DynamoItem): SuspensionGraceRecord {
  return {
    companyId: optStr(item.companyId) || companyId,
    reason: optStr(item.reason) || "",
    status: optStr(item.status) || "IN_REVIEW",
    initiatedByRole: optStr(item.initiatedByRole) || "MODERATOR",
    initiatedByUserId: optStr(item.initiatedByUserId) || "",
    createdAt: optStr(item.createdAt) || "",
    gracePeriodEnd: optStr(item.gracePeriodEnd) || "",
    ttl: typeof item.ttl === "number" ? item.ttl : 0,
  };
}

export function toSuspensionItem(record: SuspensionGraceRecord): DynamoItem {
  return {
    ...Keys.suspension(record.companyId),
    companyId: record.companyId,
    reason: record.reason,
    status: record.status,
    initiatedByRole: record.initiatedByRole,
    initiatedByUserId: record.initiatedByUserId,
    createdAt: record.createdAt,
    gracePeriodEnd: record.gracePeriodEnd,
    ttl: record.ttl,
  };
}

export function fromVerificationItem(companyId: string, item: DynamoItem): VerificationRequest {
  return {
    companyId: optStr(item.companyId) || companyId,
    status: optStr(item.status) || "PENDIENTE",
    submittedAt: optStr(item.submittedAt) || optStr(item.createdAt) || "",
    ...(optStr(item.reviewedAt) ? { reviewedAt: optStr(item.reviewedAt) } : {}),
    ...(optStr(item.reviewedBy) ? { reviewedBy: optStr(item.reviewedBy) } : {}),
    ...(optStr(item.notes) ? { notes: optStr(item.notes) } : {}),
  };
}

export function toVerificationItem(request: VerificationRequest): DynamoItem {
  return {
    ...Keys.verification(request.companyId),
    ...Keys.verificationIndex(request.status, request.submittedAt),
    companyId: request.companyId,
    status: request.status,
    submittedAt: request.submittedAt,
    ...(request.reviewedAt ? { reviewedAt: request.reviewedAt } : {}),
    ...(request.reviewedBy ? { reviewedBy: request.reviewedBy } : {}),
    ...(request.notes ? { notes: request.notes } : {}),
  };
}
