import { extractIdFromPk, Prefix } from "../../../shared/db/keys";

type DynamoItem = Record<string, unknown>;

const asRecord = (value: unknown): DynamoItem =>
  typeof value === "object" && value !== null ? (value as DynamoItem) : {};
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * Maps a persisted vacancy item (legacy Spanish or canonical English fields) to the
 * public/legacy wire item shape expected by existing clients/frontend.
 */
export function toVacancyInputItem(
  item: DynamoItem,
  extra: DynamoItem = {},
): Record<string, unknown> {
  const ubicacion = asRecord(item.ubicacion);
  const origenPreguntas = arr(item.preguntasFiltro).length
    ? arr(item.preguntasFiltro)
    : arr(item.screeningQuestions);
  const preguntas = origenPreguntas;
  const sectores = arr(item.sectores);
  const salarioConfidencial = Boolean(item.salarioConfidencial || item.isSalaryConfidential);
  const id = str(item.PK).startsWith(`${Prefix.VACANCY}#`)
    ? extractIdFromPk(str(item.PK), Prefix.VACANCY)
    : str(item.id);

  return {
    id,
    title: item.titulo || item.title,
    company: item.company || "Empresa",
    empresaUuid: item.empresaUuid || "",
    lat: ubicacion.lat || item.lat || 0,
    lng: ubicacion.lng || item.lng || 0,
    modalidad: item.modalidad || "Presencial",
    ...(salarioConfidencial
      ? {}
      : {
          salario: item.salario || 0,
          salarioMinimo: item.salarioMinimo || 0,
          salarioMaximo: item.salarioMaximo || 0,
        }),
    salarioConfidencial,
    isSalaryConfidential: salarioConfidencial,
    municipio: item.municipio || "Toluca",
    location:
      item.location ||
      (item.municipio ? `${item.municipio}, Estado de México` : "Estado de México"),
    sector: item.sector || (Array.isArray(sectores) && sectores[0]) || "General",
    preguntasFiltro: preguntas,
    screeningQuestions: preguntas,
    habilidadesRequeridas: item.habilidadesRequeridas || [],
    sectores: item.sectores || [],
    descripcion: item.descripcion || "Sin descripción",
    pdfUrl: item.pdfUrl || "",
    pdfName: item.pdfName || "",
    aptitudes: item.aptitudes || "",
    experienciaAnos: item.experienciaAnos || 0,
    vacantesDisponibles: item.vacantesDisponibles ? Number(item.vacantesDisponibles) : 1,
    maxPostulantes: item.maxPostulantes ? Number(item.maxPostulantes) : null,
    estado: item.estado || "Activa",
    banderaRevisionObligatoria: Boolean(item.banderaRevisionObligatoria),
    suspendida: Boolean(item.suspendida),
    createdAt: item.fechaCreacion || item.createdAt,
    fechaCierre: item.fechaCierre || item.fechaVigencia,
    fechaVigencia: item.fechaVigencia || item.fechaCierre,
    alertaCaducidadEnviada: Boolean(item.alertaCaducidadEnviada),
    alertaAltaDemandaEnviada: Boolean(item.alertaAltaDemandaEnviada),
    sharesCount: num(item.sharesCount),
    isDeleted: item.isDeleted || false,
    oculta: item.oculta || false,
    ...extra,
  };
}
