/** Applications domain: canonical Application model, statuses and AI cooldown rules. */

export enum ApplicationStatus {
  PENDING = "PENDIENTE",
  IN_CONTACT = "EN_CONTACTO",
  SELECTED = "SELECCIONADO",
  REJECTED = "RECHAZADO",
  HIRED = "CONTRATADO",
}

export const APPLICATION_STATUSES: string[] = Object.values(ApplicationStatus);

export interface Application {
  jobId: string;
  candidateId: string;
  status: string;
  coverLetter?: string;
  cvUrl?: string;
  cvFileName?: string;
  screeningAnswers?: unknown;
  rejectionReason?: string;
  interviewDetails?: string;
  appliedAt: string;
  updatedAt?: string;
}

export const DEFAULT_AI_COOLDOWN_SECONDS = 24 * 60 * 60;

export interface CooldownRecord {
  scope: "VACANCY" | "USER";
  targetId: string;
  action: string;
  createdAt: string;
  expiresAt: string;
  ttl: number;
  userId?: string;
  jobId?: string;
  companyId?: string;
}

export interface CooldownStatus {
  isBlocked: boolean;
  remainingSeconds: number;
  remainingMs: number;
  expiresAt?: string;
  record?: CooldownRecord;
}
