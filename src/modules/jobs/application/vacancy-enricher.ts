/** Pure job/vacancy DTO presenter (legacy `dtoEnricher` domain migration). */

export interface JobItemInput {
  PK?: string;
  id?: string;
  titulo?: string;
  title?: string;
  company?: string;
  empresaUuid?: string;
  ubicacion?: { lat?: number; lng?: number };
  lat?: number;
  lng?: number;
  modalidad?: string;
  salario?: number;
  habilidadesRequeridas?: string[];
  sectores?: string[];
  descripcion?: string;
  pdfUrl?: string;
  pdfName?: string;
  estado?: string;
  fechaCreacion?: string;
  createdAt?: string;
  sector?: string;
  salarioConfidencial?: boolean;
  isSalaryConfidential?: boolean;
  municipio?: string;
  location?: string;
  preguntasFiltro?: string[];
  screeningQuestions?: string[];
  fechaCierre?: string;
  fechaVigencia?: string;
  alertaCaducidadEnviada?: boolean;
  alertaAltaDemandaEnviada?: boolean;
  [key: string]: unknown;
}

export interface EstadoBadge {
  code: string;
  label: string;
  badgeColor: string;
  icon: string;
}

export interface JobUserContext {
  isApplied: boolean;
  applicationId: string | null;
  applicationStatus: string | null;
  isBookmarked: boolean;
  canApply: boolean;
}

export interface EnrichedJobItem {
  id: string;
  title: string;
  company: string;
  empresaUuid: string;
  lat: number;
  lng: number;
  modalidad: string;
  salario: number;
  salarioFormatted: string;
  salarioConfidencial?: boolean;
  isSalaryConfidential?: boolean;
  municipio?: string;
  location?: string;
  preguntasFiltro?: string[];
  screeningQuestions?: string[];
  habilidadesRequeridas: string[];
  sectores: string[];
  descripcion: string;
  pdfUrl: string;
  pdfName?: string;
  estado: string;
  estadoBadge: EstadoBadge;
  ubicacionFormatted: string;
  createdAt: string;
  fechaCierre?: string;
  fechaVigencia?: string;
  diasParaVencer?: number;
  alertaCaducidadEnviada?: boolean;
  alertaAltaDemandaEnviada?: boolean;
  userContext?: JobUserContext;
  likesList?: string[];
  bookmarksList?: string[];
  likesCount?: number;
  bookmarksCount?: number;
  commentsCount?: number;
  sharesCount?: number;
  [key: string]: unknown;
}

export function formatSalary(salario?: number, isConfidential?: boolean): string {
  if (isConfidential) return "Salario confidencial";
  if (!salario || salario <= 0) return "A convenir";
  return `$${salario.toLocaleString("es-MX")} MXN / mes`;
}

export function getEstadoBadge(estado?: string): EstadoBadge {
  const code = (estado || "Activa").toUpperCase();
  switch (code) {
    case "EVALUACION":
    case "EN_REVISION":
      return {
        code: "EVALUACION",
        label: "Bajo Evaluación",
        badgeColor: "amber",
        icon: "hourglass_empty",
      };
    case "CERRADA":
    case "INACTIVA":
      return { code: "CERRADA", label: "Cerrada", badgeColor: "rose", icon: "lock" };
    case "SUSPENDIDA":
      return { code: "SUSPENDIDA", label: "Suspendida", badgeColor: "rose", icon: "block" };
    case "ACTIVA":
    default:
      return {
        code: "ACTIVA",
        label: "Publicada",
        badgeColor: "emerald",
        icon: "check_circle",
      };
  }
}

export function formatUbicacion(item: JobItemInput): string {
  if (item.sector) return item.sector;
  const lat = item.ubicacion?.lat ?? item.lat;
  const lng = item.ubicacion?.lng ?? item.lng;
  if (lat !== undefined && lng !== undefined && (lat !== 0 || lng !== 0)) {
    return `Coordenadas (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
  }
  return "Ubicación no especificada";
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export function enrichJobItem(
  item: JobItemInput,
  appliedJobsMap?: Map<string, { applicationId: string; status: string }>,
  bookmarkedJobIds?: Set<string>,
): EnrichedJobItem {
  const pk = typeof item.PK === "string" ? item.PK : "";
  const id = item.id || (pk ? pk.replace(/^VACANCY#/, "") : "");
  const title = item.titulo || item.title || "Sin título";
  const company = item.company || "Empresa";
  const estado = item.estado || "Activa";

  const isApplied = appliedJobsMap ? appliedJobsMap.has(id) : false;
  const applicationData = appliedJobsMap ? appliedJobsMap.get(id) : null;
  const isBookmarked = bookmarkedJobIds ? bookmarkedJobIds.has(id) : false;

  const isSalaryConfidential = Boolean(item.salarioConfidencial || item.isSalaryConfidential);
  const preguntasFiltro = Array.isArray(item.preguntasFiltro)
    ? item.preguntasFiltro
    : Array.isArray(item.screeningQuestions)
      ? item.screeningQuestions
      : [];
  const municipio =
    item.municipio ||
    (item.location ? item.location.replace(", Estado de México", "").trim() : "Toluca");
  const location =
    item.location || (municipio ? `${municipio}, Estado de México` : "Estado de México");
  const sector = item.sector || (item.sectores && item.sectores[0]) || "General";

  const createdAt = item.fechaCreacion || item.createdAt || new Date().toISOString();
  const fechaCierre =
    item.fechaCierre ||
    item.fechaVigencia ||
    new Date(new Date(createdAt).getTime() + 30 * ONE_DAY_MS).toISOString();
  const diasParaVencer = Math.ceil((new Date(fechaCierre).getTime() - Date.now()) / ONE_DAY_MS);

  const enriched: EnrichedJobItem = {
    ...item,
    id,
    title,
    company,
    empresaUuid: item.empresaUuid || "",
    lat: item.ubicacion?.lat ?? item.lat ?? 0,
    lng: item.ubicacion?.lng ?? item.lng ?? 0,
    modalidad: item.modalidad || "Presencial",
    salario: isSalaryConfidential ? 0 : item.salario || 0,
    salarioFormatted: formatSalary(item.salario, isSalaryConfidential),
    salarioConfidencial: isSalaryConfidential,
    isSalaryConfidential,
    municipio,
    location,
    sector,
    preguntasFiltro,
    screeningQuestions: preguntasFiltro,
    habilidadesRequeridas: item.habilidadesRequeridas || [],
    sectores: item.sectores || [],
    descripcion: item.descripcion || "Sin descripción",
    pdfUrl: item.pdfUrl || "",
    pdfName: item.pdfName || "",
    aptitudes: typeof item.aptitudes === "string" ? item.aptitudes : "",
    experienciaAnos: typeof item.experienciaAnos === "number" ? item.experienciaAnos : 0,
    estado,
    estadoBadge: getEstadoBadge(estado),
    ubicacionFormatted: formatUbicacion(item),
    createdAt,
    fechaCierre,
    fechaVigencia: fechaCierre,
    diasParaVencer,
    alertaCaducidadEnviada: Boolean(item.alertaCaducidadEnviada),
    alertaAltaDemandaEnviada: Boolean(item.alertaAltaDemandaEnviada),
  };

  if (appliedJobsMap !== undefined || bookmarkedJobIds !== undefined) {
    enriched.userContext = {
      isApplied,
      applicationId: applicationData?.applicationId || null,
      applicationStatus: applicationData?.status || null,
      isBookmarked,
      canApply: estado.toUpperCase() === "ACTIVA" && !isApplied,
    };
  }

  return enriched;
}
