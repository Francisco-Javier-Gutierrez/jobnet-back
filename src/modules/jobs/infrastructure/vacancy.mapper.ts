import { extractIdFromPk, Keys, Prefix } from "../../../shared/db/keys";
import { VacancyModality, VacancyStatus } from "../domain/vacancy";
import type { Vacancy, VacancyLocation } from "../domain/vacancy";

type DynamoItem = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown, fallback = 0): number => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
};
const optionalNum = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === "") return undefined;
  const parsed = num(value, Number.NaN);
  return Number.isNaN(parsed) ? undefined : parsed;
};
const bool = (value: unknown): boolean => value === true;
const strArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

export function normalizeVacancyStatus(item: DynamoItem): VacancyStatus {
  if (bool(item.isDeleted) || bool(item.deleted)) return VacancyStatus.DELETED;
  const raw = str(item.status) || str(item.estado) || "activa";
  const normalized = raw.trim().toUpperCase();
  if (normalized === "PAUSADA" || normalized === "PAUSED") return VacancyStatus.PAUSED;
  if (normalized === "CERRADA" || normalized === "CLOSED") return VacancyStatus.CLOSED;
  if (normalized === "ELIMINADA" || normalized === "DELETED") return VacancyStatus.DELETED;
  if (
    normalized === "EVALUACION" ||
    normalized === "EN_REVISION" ||
    normalized === "UNDER_REVIEW"
  ) {
    return VacancyStatus.UNDER_REVIEW;
  }
  if (normalized === "SUSPENDIDA" || normalized === "SUSPENDED") return VacancyStatus.SUSPENDED;
  return VacancyStatus.ACTIVE;
}

export function normalizeVacancyModality(value: unknown): VacancyModality {
  const raw = String(value ?? "")
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (raw.includes("REMOT")) return VacancyModality.REMOTE;
  if (raw.includes("HIBRID")) return VacancyModality.HYBRID;
  return VacancyModality.ONSITE;
}

function readLocation(item: DynamoItem): VacancyLocation {
  const ubicacion =
    item.ubicacion && typeof item.ubicacion === "object"
      ? (item.ubicacion as Record<string, unknown>)
      : {};
  const locationText = str(item.location);
  const municipality =
    str(item.municipio) || str(ubicacion.municipality) || str(ubicacion.municipio);
  const state = str(ubicacion.state) || str(ubicacion.estado);
  return {
    ...(municipality ? { municipality } : {}),
    ...(state ? { state } : {}),
    ...(locationText && !state ? { state: locationText } : {}),
    lat: optionalNum(ubicacion.lat) ?? optionalNum(item.lat) ?? 0,
    lng: optionalNum(ubicacion.lng) ?? optionalNum(item.lng) ?? 0,
  };
}

/**
 * Tolerant reader: accepts canonical English fields and legacy Spanish aliases
 * (`titulo`/`title`, `descripcion`/`description`, `modalidad`/`modality`, etc.).
 */
export function fromVacancyItem(item: DynamoItem): Vacancy {
  const pk = str(item.PK);
  const id = str(item.id) || extractIdFromPk(pk, Prefix.VACANCY) || extractIdFromPk(pk, Prefix.JOB);
  const salary = num(item.salary ?? item.salario, 0);
  const salaryMin = optionalNum(item.salaryMin ?? item.salarioMinimo);
  const salaryMax = optionalNum(item.salaryMax ?? item.salarioMaximo);
  const sectors = strArray(item.sectors ?? item.sectores);
  return {
    id,
    title: str(item.title) || str(item.titulo),
    description: str(item.description) || str(item.descripcion),
    companyId:
      str(item.companyId) || str(item.empresaUuid) || str(item.company_id) || str(item.empresaId),
    companyName: str(item.companyName) || str(item.company) || str(item.empresaNombre),
    modality: normalizeVacancyModality(item.modality ?? item.modalidad),
    salary,
    ...(salaryMin !== undefined ? { salaryMin } : {}),
    ...(salaryMax !== undefined ? { salaryMax } : {}),
    confidentialSalary: bool(
      item.confidentialSalary ?? item.salarioConfidencial ?? item.isSalaryConfidential,
    ),
    location: readLocation(item),
    skills: strArray(item.skills ?? item.habilidadesRequeridas),
    sectors,
    screeningQuestions: strArray(item.screeningQuestions ?? item.preguntasFiltro),
    availablePositions: Math.max(1, num(item.availablePositions ?? item.vacantesDisponibles, 1)),
    ...(optionalNum(item.maxApplicants) !== undefined
      ? { maxApplicants: optionalNum(item.maxApplicants) }
      : {}),
    status: normalizeVacancyStatus(item),
    ...(str(item.pdfUrl) ? { pdfUrl: str(item.pdfUrl) } : {}),
    ...(str(item.pdfName) ? { pdfName: str(item.pdfName) } : {}),
    createdAt: str(item.createdAt) || str(item.fechaCreacion),
    ...(str(item.closingAt) || str(item.fechaCierre) || str(item.fechaVigencia)
      ? { closingAt: str(item.closingAt) || str(item.fechaCierre) || str(item.fechaVigencia) }
      : {}),
    ...(str(item.updatedAt) ? { updatedAt: str(item.updatedAt) } : {}),
    flags: {
      expiryAlertSent: bool(item.expiryAlertSent ?? item.alertaCaducidadEnviada),
      highDemandAlertSent: bool(item.highDemandAlertSent ?? item.alertaAltaDemandaEnviada),
      hidden: bool(item.hidden ?? item.oculta),
      deleted: bool(item.deleted ?? item.isDeleted),
    },
    counters: {
      likes: num(item.likesCount, 0),
      bookmarks: num(item.bookmarksCount, 0),
      comments: num(item.commentsCount, 0),
      shares: num(item.sharesCount, 0),
    },
  };
}

/** Canonical writer: English fields + GSI1 index fields from shared key builders. */
export function toVacancyItem(vacancy: Vacancy): DynamoItem {
  return {
    ...Keys.vacancy(vacancy.id),
    ...Keys.vacancyIndex(vacancy.createdAt),
    id: vacancy.id,
    title: vacancy.title,
    description: vacancy.description,
    companyId: vacancy.companyId,
    companyName: vacancy.companyName,
    modality: vacancy.modality,
    salary: vacancy.salary,
    ...(vacancy.salaryMin !== undefined ? { salaryMin: vacancy.salaryMin } : {}),
    ...(vacancy.salaryMax !== undefined ? { salaryMax: vacancy.salaryMax } : {}),
    confidentialSalary: vacancy.confidentialSalary,
    location: vacancy.location,
    skills: vacancy.skills,
    sectors: vacancy.sectors,
    screeningQuestions: vacancy.screeningQuestions,
    availablePositions: vacancy.availablePositions,
    ...(vacancy.maxApplicants !== undefined ? { maxApplicants: vacancy.maxApplicants } : {}),
    status: vacancy.status,
    ...(vacancy.pdfUrl ? { pdfUrl: vacancy.pdfUrl } : {}),
    ...(vacancy.pdfName ? { pdfName: vacancy.pdfName } : {}),
    createdAt: vacancy.createdAt,
    ...(vacancy.closingAt ? { closingAt: vacancy.closingAt } : {}),
    ...(vacancy.updatedAt ? { updatedAt: vacancy.updatedAt } : {}),
    expiryAlertSent: vacancy.flags.expiryAlertSent,
    highDemandAlertSent: vacancy.flags.highDemandAlertSent,
    hidden: vacancy.flags.hidden,
    isDeleted: vacancy.flags.deleted,
    likesCount: vacancy.counters.likes,
    bookmarksCount: vacancy.counters.bookmarks,
    commentsCount: vacancy.counters.comments,
    sharesCount: vacancy.counters.shares,
  };
}
