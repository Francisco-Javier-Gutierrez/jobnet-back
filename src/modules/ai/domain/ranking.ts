import { z } from "zod";
import type { RankingResponse } from "./ai";

export interface CandidateRankingInput {
  candidateId: string;
  name: string;
  titularProfesional?: string;
  bio?: string;
  skills?: string[];
  experience?: unknown[];
  education?: unknown[];
  coverLetter?: string;
}

export interface VacancyRankingInput {
  id: string;
  title: string;
  description: string;
  requirements?: string | string[];
  skills?: string[];
  modality?: string;
  salary?: string;
}

export type CandidateTier = "TOP_MATCH" | "FUERTE_CANDIDATO" | "AJUSTE_MODERADO" | "BAJO_AJUSTE";

export interface CandidateAiMatch {
  candidateId: string;
  name: string;
  titularProfesional: string;
  matchPercentage: number;
  tier: CandidateTier;
  tierLabel: string;
  strengths: string[];
  gaps: string[];
  justification: string;
}

export interface VacancyAiRankingResult {
  jobId: string;
  jobTitle: string;
  totalEvaluated: number;
  evaluatedAt: string;
  ranking: CandidateAiMatch[];
  summary: string;
}

export const VacancyRankingInputSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  requirements: z.union([z.string(), z.array(z.string())]).optional(),
  skills: z.array(z.string()).optional(),
  modality: z.string().optional(),
  salary: z.string().optional(),
});

export const CandidateRankingInputSchema = z.object({
  candidateId: z.string(),
  name: z.string(),
  titularProfesional: z.string().optional(),
  bio: z.string().optional(),
  skills: z.array(z.string()).optional(),
  experience: z.array(z.unknown()).optional(),
  education: z.array(z.unknown()).optional(),
  coverLetter: z.string().optional(),
});

const TIER_LABELS: Record<CandidateTier, string> = {
  TOP_MATCH: "Top Match",
  FUERTE_CANDIDATO: "Fuerte Candidato",
  AJUSTE_MODERADO: "Ajuste Moderado",
  BAJO_AJUSTE: "Bajo Ajuste",
};

const VALID_TIERS: CandidateTier[] = [
  "TOP_MATCH",
  "FUERTE_CANDIDATO",
  "AJUSTE_MODERADO",
  "BAJO_AJUSTE",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function isCandidateTier(value: string | undefined): value is CandidateTier {
  return value !== undefined && VALID_TIERS.some((tier) => tier === value);
}

function summarizeExperience(experience: unknown[]): string {
  return experience
    .slice(0, 3)
    .map((entry) => {
      const record = isRecord(entry) ? entry : {};
      const puesto = readString(record, "puesto") || readString(record, "cargo") || "Puesto";
      const empresa = readString(record, "empresa") || "";
      return `${puesto} en ${empresa}`;
    })
    .join("; ");
}

export function buildRankingPrompts(
  vacancy: VacancyRankingInput,
  candidates: CandidateRankingInput[],
): { systemPrompt: string; userPrompt: string } {
  const candidatesDataForPrompt = candidates.map((c, i) => ({
    indice: i + 1,
    candidateId: c.candidateId,
    name: c.name,
    titular: c.titularProfesional || "Sin titular",
    bio: c.bio || "",
    skills: c.skills || [],
    experienceCount: Array.isArray(c.experience) ? c.experience.length : 0,
    experienceHighlights: Array.isArray(c.experience) ? summarizeExperience(c.experience) : "",
    coverLetterExcerpt: c.coverLetter ? c.coverLetter.substring(0, 250) : "",
  }));

  const systemPrompt = `
Eres un Consultor Senior de Reclutamiento y Selección de Talento (ATS AI) en JobNet.
Tu objetivo es analizar una vacante laboral y comparar objetivamente a todos los candidatos postulados.

Reglas de evaluación técnica y objetiva:
1. Asigna un porcentaje de afinidad realista (0 a 100%) a cada candidato en base a:
   - Coincidencia de habilidades técnicas clave requeridas vs declaradas.
   - Relevancia de su trayectoria / experiencia profesional frente a las funciones del puesto.
   - Mensaje de presentación y coherencia del perfil.
2. Clasifica a cada candidato en uno de 4 niveles ("tier"):
   - "TOP_MATCH" (85% a 100%): Cumple o supera los requisitos clave con experiencia sólida.
   - "FUERTE_CANDIDATO" (70% a 84%): Cumple la mayoría de requisitos, perfil muy viable.
   - "AJUSTE_MODERADO" (50% a 69%): Cumple parte de los requisitos, pero faltan habilidades clave.
   - "BAJO_AJUSTE" (0% a 49%): Perfil lejano al puesto o sin experiencia afín.
3. Proporciona una justificación concisa (2 a 3 oraciones claras) explicando exactamente por qué se considera así.
4. Identifica de 1 a 3 fortalezas clave ("strengths") y hasta 2 brechas potenciales ("gaps").
5. Ordena la lista de candidatos de mayor a menor porcentaje de coincidencia.

Responde ÚNICAMENTE con un JSON con esta estructura exacta:
{
  "summary": "Breve resumen ejecutivo del pool de candidatos para esta vacante (1 o 2 oraciones)",
  "ranking": [
    {
      "candidateId": "id del candidato",
      "name": "nombre",
      "titularProfesional": "titular",
      "matchPercentage": 92,
      "tier": "TOP_MATCH",
      "strengths": ["Habilidad 1", "Habilidad 2"],
      "gaps": ["Área a explorar en entrevista"],
      "justification": "Explicación concisa y profesional del ajuste."
    }
  ]
}
`;

  const userPrompt = `
VACANTE A EVALUAR:
- Título: ${vacancy.title}
- Descripción: ${vacancy.description}
- Requisitos: ${Array.isArray(vacancy.requirements) ? vacancy.requirements.join(", ") : vacancy.requirements || "No especificados"}
- Habilidades Requeridas: ${vacancy.skills?.join(", ") || "No especificadas"}
- Modalidad: ${vacancy.modality || "No especificada"}

CANDIDATOS POSTULADOS (${candidates.length}):
${JSON.stringify(candidatesDataForPrompt, null, 2)}
`;

  return { systemPrompt, userPrompt };
}

export function formatRankingResponse(
  vacancy: VacancyRankingInput,
  parsed: RankingResponse,
  now: string,
): VacancyAiRankingResult {
  const formattedRanking: CandidateAiMatch[] = parsed.ranking.map((item) => {
    const matchPct = Math.min(100, Math.max(0, Math.round(Number(item.matchPercentage) || 50)));
    const tier: CandidateTier = isCandidateTier(item.tier)
      ? item.tier
      : matchPct >= 85
        ? "TOP_MATCH"
        : matchPct >= 70
          ? "FUERTE_CANDIDATO"
          : matchPct >= 50
            ? "AJUSTE_MODERADO"
            : "BAJO_AJUSTE";

    return {
      candidateId: item.candidateId,
      name: item.name ?? "",
      titularProfesional: item.titularProfesional || "Candidato",
      matchPercentage: matchPct,
      tier,
      tierLabel: TIER_LABELS[tier],
      strengths: item.strengths ?? [],
      gaps: item.gaps ?? [],
      justification:
        item.justification || "Evaluado por IA en base a los requerimientos del puesto.",
    };
  });

  // Ordenar explícitamente de mayor a menor porcentaje
  formattedRanking.sort((a, b) => b.matchPercentage - a.matchPercentage);

  return {
    jobId: vacancy.id,
    jobTitle: vacancy.title,
    totalEvaluated: formattedRanking.length,
    evaluatedAt: now,
    ranking: formattedRanking,
    summary: parsed.summary || "Análisis comparativo de candidatos generado exitosamente con IA.",
  };
}

export function generateFallbackRanking(
  vacancy: VacancyRankingInput,
  candidates: CandidateRankingInput[],
  now: string,
  summaryText?: string,
): VacancyAiRankingResult {
  const vacancySkills = (vacancy.skills || []).map((s) => s.toLowerCase());
  const fallbackList: CandidateAiMatch[] = candidates.map((c, idx) => {
    const cSkills = (c.skills || []).map((s) => s.toLowerCase());
    const common = vacancySkills.filter((vs) => cSkills.includes(vs));
    const matchPct =
      vacancySkills.length > 0
        ? Math.round((common.length / vacancySkills.length) * 100)
        : Math.max(50, 95 - idx * 10);
    const tier: CandidateTier =
      matchPct >= 80 ? "TOP_MATCH" : matchPct >= 60 ? "FUERTE_CANDIDATO" : "AJUSTE_MODERADO";

    return {
      candidateId: c.candidateId,
      name: c.name,
      titularProfesional: c.titularProfesional || "Candidato",
      matchPercentage: matchPct,
      tier,
      tierLabel: TIER_LABELS[tier],
      strengths: common.length > 0 ? common : c.skills?.slice(0, 3) || ["Perfil afín"],
      gaps: [],
      justification:
        common.length > 0
          ? `Coincidencia técnica directa en ${common.length} habilidades clave requeridas para la vacante.`
          : "Evaluación preliminar basada en perfil registrado.",
    };
  });

  fallbackList.sort((a, b) => b.matchPercentage - a.matchPercentage);

  return {
    jobId: vacancy.id,
    jobTitle: vacancy.title,
    totalEvaluated: fallbackList.length,
    evaluatedAt: now,
    ranking: fallbackList,
    summary: summaryText || "Comparativa generada con base en afinidad de habilidades.",
  };
}
