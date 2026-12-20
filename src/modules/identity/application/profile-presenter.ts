/** Pure profile DTO presenter with legacy alias normalization and completeness score. */

type DynamoRecord = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export function enrichProfileItem(item: DynamoRecord | null | undefined): DynamoRecord | null {
  if (!item) return null;

  const experiencia = asArray(item.experiencia);
  const educacion = asArray(item.educacion);
  const habilidades = asArray(item.habilidades);
  const habilidadesCertificadas = asArray(item.habilidadesCertificadas);
  const portafolio = asArray(item.portafolio);

  let filledFields = 0;
  const totalFields = 6;
  if (item.nombre || item.name) filledFields++;
  if (item.bio || item.biografia) filledFields++;
  if (item.fotoPerfil || item.avatarUrl) filledFields++;
  if (item.cvUrl || item.cvPdfUrl) filledFields++;
  if (habilidades.length > 0) filledFields++;
  if (experiencia.length > 0) filledFields++;
  const completenessPercentage = Math.round((filledFields / totalFields) * 100);

  const enlacesWeb = item.enlacesWeb;
  const links =
    item.links ||
    (enlacesWeb && typeof enlacesWeb === "object"
      ? Object.entries(enlacesWeb as Record<string, unknown>).map(([label, url]) => ({
          label,
          url,
        }))
      : []);
  const cvUrl = item.cvUrl || item.cvPdfUrl || "";

  return {
    ...item,
    experiencia,
    educacion,
    habilidades,
    habilidadesCertificadas,
    portafolio,
    documentosAdicionales: item.documentosAdicionales || item.documentosProfesionales || [],
    documentosProfesionales: item.documentosProfesionales || item.documentosAdicionales || [],
    links,
    enlacesWeb: item.enlacesWeb || item.links || {},
    fotoPerfil: item.fotoPerfil || item.avatarUrl || "",
    cvUrl,
    cvName: item.cvName || (item.cvUrl ? "Currículum.pdf" : ""),
    hasCv: Boolean(item.cvUrl || item.cvPdfUrl),
    completenessPercentage,
  };
}

/** Safe string reader used by presenters for string-typed legacy fields. */
export const readString = str;
