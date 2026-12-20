/** Jobs domain: canonical Vacancy model and enums. */

export enum VacancyStatus {
  ACTIVE = "ACTIVA",
  PAUSED = "PAUSADA",
  CLOSED = "CERRADA",
  UNDER_REVIEW = "EVALUACION",
  SUSPENDED = "SUSPENDIDA",
  DELETED = "ELIMINADA",
}

export enum VacancyModality {
  ONSITE = "PRESENCIAL",
  HYBRID = "HIBRIDO",
  REMOTE = "REMOTO",
}

export interface VacancyLocation {
  municipality?: string;
  state?: string;
  lat: number;
  lng: number;
}

export interface VacancyFlags {
  expiryAlertSent: boolean;
  highDemandAlertSent: boolean;
  hidden: boolean;
  deleted: boolean;
}

export interface VacancyCounters {
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
}

export interface Vacancy {
  id: string;
  title: string;
  description: string;
  companyId: string;
  companyName: string;
  modality: string;
  salary: number;
  salaryMin?: number;
  salaryMax?: number;
  confidentialSalary: boolean;
  location: VacancyLocation;
  skills: string[];
  sectors: string[];
  screeningQuestions: string[];
  availablePositions: number;
  maxApplicants?: number;
  status: string;
  pdfUrl?: string;
  pdfName?: string;
  createdAt: string;
  closingAt?: string;
  updatedAt?: string;
  flags: VacancyFlags;
  counters: VacancyCounters;
}
