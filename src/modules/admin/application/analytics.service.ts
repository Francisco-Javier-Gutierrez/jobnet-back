import { QueryCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import type { QueryCommandInput, ScanCommandInput } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Prefix } from "../../../shared/db/keys";
import { logger } from "../../../shared/logging";
import { detectAnomalousConcurrency } from "../../../utils/anomalyDetector";

type UnknownRecord = Record<string, unknown>;
type Modality = "Remoto" | "Híbrido" | "Presencial";

interface ActiveVacancy {
  item: UnknownRecord;
  id: string;
  region: string;
  modality: Modality;
  applications: number;
  skills: string[];
}

interface TopSkill {
  name: string;
  count: number;
  percentage: number;
  category: string;
}

export interface MonthlyOrganization {
  month: string;
  label: string;
  count: number;
}

interface ModalityTotals {
  vacancies: number;
  applications: number;
}

export interface AnalyticsSnapshot {
  warnings: string[];
  data: {
    regions: string[];
    selectedRegion: string;
    topSkills: TopSkill[];
    monthlyOrganizations: MonthlyOrganization[];
    applicationRate: {
      averagePerJob: number;
      totalApplications: number;
      totalJobs: number;
      byModality: Record<Modality, number>;
      distribution: Array<{ range: string; count: number; percentage: number }>;
    };
    anomalies: ReturnType<typeof detectAnomalousConcurrency>;
    kpis: {
      totalVacancies: number;
      totalOrganizations: number;
      verifiedOrganizations: number;
      totalApplications: number;
      averageApplicationsPerJob: number;
      topSkillName: string;
      topSkillCount: number;
      monthlyGrowthRate: string;
      activeAnomaliesCount: number;
    };
  };
}

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const log = logger.child({ module: "admin.analytics" });

const MONTH_NAMES = [
  "Ene",
  "Feb",
  "Mar",
  "Abr",
  "May",
  "Jun",
  "Jul",
  "Ago",
  "Sep",
  "Oct",
  "Nov",
  "Dic",
];

const INACTIVE_VACANCY_STATES = ["cerrada", "eliminada", "pausada", "suspendida"];

const VACANCY_KEY_PREFIX = `${Prefix.VACANCY}#`;
const JOB_KEY_PREFIX = `${Prefix.JOB}#`;
const INCIDENT_KEY_PREFIX = `${Prefix.INCIDENT}#`;
const APP_KEY_PREFIX = "APP#";

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const stripEntityPrefix = (value: string): string => {
  const upper = value.toUpperCase();
  for (const prefix of [VACANCY_KEY_PREFIX, JOB_KEY_PREFIX]) {
    if (upper.startsWith(prefix)) {
      return value.slice(prefix.length);
    }
  }
  return value;
};

const normalizeText = (value: unknown): string =>
  typeof value === "string"
    ? value
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim()
    : "";

const isActiveVacancy = (vacancy: UnknownRecord): boolean => {
  if (!vacancy || vacancy.isDeleted) return false;
  const estado = normalizeText(vacancy.estado || "activa");
  return !INACTIVE_VACANCY_STATES.includes(estado);
};

const normalizeModality = (raw: unknown): Modality => {
  const value = normalizeText(raw);
  if (value.includes("remot")) return "Remoto";
  if (value.includes("hibrid")) return "Híbrido";
  return "Presencial";
};

const getVacancyLocationText = (vacancy: UnknownRecord): string => {
  const ubicacion = vacancy.ubicacion;
  const ubicacionRecord =
    ubicacion && typeof ubicacion === "object" ? (ubicacion as UnknownRecord) : undefined;
  const parts: unknown[] = [
    vacancy.municipio,
    vacancy.location,
    vacancy.ciudad,
    typeof ubicacion === "string" ? ubicacion : undefined,
    ubicacionRecord?.estado,
    ubicacionRecord?.ciudad,
    ubicacionRecord?.region,
    ubicacionRecord?.name,
  ];

  return parts
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join(", ");
};

const resolveRegion = (vacancy: UnknownRecord): string => {
  const raw = normalizeText(getVacancyLocationText(vacancy));

  if (raw.includes("toluca")) return "Toluca";
  if (raw.includes("metepec")) return "Metepec";
  if (raw.includes("naucalpan")) return "Naucalpan";
  if (raw.includes("cdmx") || raw.includes("ciudad de mexico")) return "Ciudad de México";
  if (raw.includes("queretaro") || raw.includes("qro")) return "Querétaro";
  if (normalizeModality(vacancy.modalidad) === "Remoto" || raw.includes("remoto")) {
    return "Remoto Nacional";
  }
  return "Estado de México";
};

const getVacancyId = (vacancy: UnknownRecord): string => {
  const raw = String(vacancy.PK || vacancy.id || vacancy.vacancyId || "");
  return stripEntityPrefix(raw);
};

const extractVacancySkills = (vacancy: UnknownRecord): string[] => {
  let raw: unknown[];
  if (Array.isArray(vacancy.habilidadesRequeridas)) {
    raw = vacancy.habilidadesRequeridas as unknown[];
  } else if (Array.isArray(vacancy.skills)) {
    raw = vacancy.skills as unknown[];
  } else if (typeof vacancy.habilidadesRequeridas === "string") {
    raw = vacancy.habilidadesRequeridas.split(",");
  } else {
    raw = [];
  }

  return raw.map((skill) => String(skill ?? "").trim()).filter(Boolean);
};

function getSkillCategory(skill: string): string {
  const s = skill.toLowerCase();
  if (
    s.includes("vue") ||
    s.includes("react") ||
    s.includes("nuxt") ||
    s.includes("angular") ||
    s.includes("frontend") ||
    s.includes("html") ||
    s.includes("css")
  ) {
    return "Frontend";
  }
  if (s.includes("aws") || s.includes("cloud") || s.includes("azure") || s.includes("gcp")) {
    return "Cloud";
  }
  if (
    s.includes("node") ||
    s.includes("express") ||
    s.includes("java") ||
    s.includes("spring") ||
    s.includes("c#") ||
    s.includes(".net") ||
    s.includes("php")
  ) {
    return "Backend";
  }
  if (
    s.includes("docker") ||
    s.includes("ci/cd") ||
    s.includes("git") ||
    s.includes("terraform") ||
    s.includes("kubernetes") ||
    s.includes("devops") ||
    s.includes("linux")
  ) {
    return "DevOps";
  }
  if (
    s.includes("python") ||
    s.includes("data") ||
    s.includes("ai") ||
    s.includes("machine") ||
    s.includes("ia")
  ) {
    return "Data / AI";
  }
  if (s.includes("figma") || s.includes("design") || s.includes("ui") || s.includes("ux")) {
    return "UI / UX";
  }
  if (
    s.includes("sql") ||
    s.includes("mongo") ||
    s.includes("dynamo") ||
    s.includes("postgres") ||
    s.includes("database")
  ) {
    return "Base de Datos";
  }
  return "Tecnología";
}

interface PageResponse {
  Items?: unknown[];
  LastEvaluatedKey?: Record<string, unknown>;
}

async function queryAll(params: QueryCommandInput, maxPages = 50): Promise<UnknownRecord[]> {
  const items: UnknownRecord[] = [];
  let lastEvaluatedKey: Record<string, unknown> | undefined;
  let page = 0;

  do {
    const response = (await docClient.send(
      new QueryCommand({
        ...params,
        ...(lastEvaluatedKey ? { ExclusiveStartKey: lastEvaluatedKey } : {}),
      }),
    )) as PageResponse | undefined;
    items.push(...((response?.Items ?? []) as UnknownRecord[]));
    lastEvaluatedKey = response?.LastEvaluatedKey;
    page += 1;
  } while (lastEvaluatedKey && page < maxPages);

  return items;
}

async function scanAll(params: ScanCommandInput, maxPages = 50): Promise<UnknownRecord[]> {
  const items: UnknownRecord[] = [];
  let lastEvaluatedKey: Record<string, unknown> | undefined;
  let page = 0;

  do {
    const response = (await docClient.send(
      new ScanCommand({
        ...params,
        ...(lastEvaluatedKey ? { ExclusiveStartKey: lastEvaluatedKey } : {}),
      }),
    )) as PageResponse | undefined;
    items.push(...((response?.Items ?? []) as UnknownRecord[]));
    lastEvaluatedKey = response?.LastEvaluatedKey;
    page += 1;
  } while (lastEvaluatedKey && page < maxPages);

  return items;
}

async function fetchVacancies(warnings: string[]): Promise<UnknownRecord[]> {
  try {
    return await queryAll({
      TableName: tableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :gsiPk",
      ExpressionAttributeValues: {
        ":gsiPk": Prefix.VACANCIES_INDEX,
      },
    });
  } catch {
    // Fallback to scan if GSI1 is not available locally
    try {
      return await scanAll({
        TableName: tableName,
        FilterExpression: "begins_with(PK, :prefix)",
        ExpressionAttributeValues: {
          ":prefix": VACANCY_KEY_PREFIX,
        },
      });
    } catch (err: unknown) {
      log.warn("Could not query vacancies for analytics", { error: errorMessage(err) });
      warnings.push("No se pudieron leer las vacantes desde la base de datos.");
      return [];
    }
  }
}

async function fetchOrganizations(warnings: string[]): Promise<UnknownRecord[]> {
  try {
    return await queryAll({
      TableName: tableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :gsiPk AND begins_with(GSI1SK, :gsiSk)",
      ExpressionAttributeValues: {
        ":gsiPk": Prefix.PROFILE_INDEX,
        ":gsiSk": `${Prefix.ROLE}#ORGANIZACION#`,
      },
    });
  } catch {
    try {
      return await scanAll({
        TableName: tableName,
        FilterExpression: "tipoUsuario = :orgType",
        ExpressionAttributeValues: {
          ":orgType": "ORGANIZACION",
        },
      });
    } catch (err: unknown) {
      log.warn("Could not query organizations for analytics", { error: errorMessage(err) });
      warnings.push("No se pudieron leer las organizaciones desde la base de datos.");
      return [];
    }
  }
}

async function fetchApplications(warnings: string[]): Promise<UnknownRecord[]> {
  try {
    return await scanAll({
      TableName: tableName,
      FilterExpression: "begins_with(PK, :jobPrefix) AND begins_with(SK, :appPrefix)",
      ExpressionAttributeValues: {
        ":jobPrefix": JOB_KEY_PREFIX,
        ":appPrefix": APP_KEY_PREFIX,
      },
      ProjectionExpression: "PK, SK",
    });
  } catch (err: unknown) {
    log.warn("Could not count applications", { error: errorMessage(err) });
    warnings.push("No se pudieron leer las postulaciones desde la base de datos.");
    return [];
  }
}

async function fetchIncidents(warnings: string[]): Promise<UnknownRecord[]> {
  try {
    return await scanAll({
      TableName: tableName,
      FilterExpression: "begins_with(PK, :incPrefix)",
      ExpressionAttributeValues: {
        ":incPrefix": INCIDENT_KEY_PREFIX,
      },
    });
  } catch (err: unknown) {
    log.warn("Could not query incidents for anomaly detection", { error: errorMessage(err) });
    warnings.push("No se pudieron leer los incidentes para el detector de anomalías.");
    return [];
  }
}

export async function buildAdminAnalytics(targetRegion: string): Promise<AnalyticsSnapshot> {
  const warnings: string[] = [];

  // 1. Fetch active vacancies for skills, regional and application analysis
  const vacanciesItems = await fetchVacancies(warnings);

  // 2. Fetch Organizations for volume and verification analysis
  const orgItems = await fetchOrganizations(warnings);

  // 3. Fetch applications (employer-side only to avoid double counting)
  const applicationItems = await fetchApplications(warnings);

  const applicationsByJob = new Map<string, number>();
  applicationItems.forEach((application) => {
    const pk = typeof application.PK === "string" ? application.PK : "";
    if (!pk.startsWith(JOB_KEY_PREFIX)) return;

    const jobId = stripEntityPrefix(pk.slice(JOB_KEY_PREFIX.length));
    if (!jobId) return;

    applicationsByJob.set(jobId, (applicationsByJob.get(jobId) || 0) + 1);
  });

  // 4. Prepare active vacancies and filter by the requested region
  const activeVacancies: ActiveVacancy[] = vacanciesItems.filter(isActiveVacancy).map((vacancy) => {
    const id = getVacancyId(vacancy);
    return {
      item: vacancy,
      id,
      region: resolveRegion(vacancy),
      modality: normalizeModality(vacancy.modalidad),
      applications: applicationsByJob.get(id) || 0,
      skills: extractVacancySkills(vacancy),
    };
  });

  const matchesRegion = (regionName: string): boolean =>
    targetRegion === "ALL" ||
    targetRegion === "Todas las Regiones" ||
    normalizeText(regionName) === normalizeText(targetRegion);

  const scopedVacancies = activeVacancies.filter((vacancy) => matchesRegion(vacancy.region));

  const regionNames = new Set<string>();
  activeVacancies.forEach((vacancy) => regionNames.add(vacancy.region));
  const regions = [
    "Todas las Regiones",
    ...Array.from(regionNames).sort((a, b) => a.localeCompare(b, "es")),
  ];

  // 5. Aggregate technical skills (only real vacancies, no seed data)
  const skillCounts: Record<string, number> = {};
  scopedVacancies.forEach((vacancy) => {
    const uniqueSkills = new Set(vacancy.skills);
    uniqueSkills.forEach((skill) => {
      skillCounts[skill] = (skillCounts[skill] || 0) + 1;
    });
  });

  const topSkills = Object.entries(skillCounts)
    .map(([name, count]) => ({
      name,
      count,
      percentage:
        scopedVacancies.length > 0 ? Math.round((count / scopedVacancies.length) * 100) : 0,
      category: getSkillCategory(name),
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "es"))
    .slice(0, 10);

  // 6. Monthly organizations: last 12 calendar months, including zero months
  const monthCounts: Record<string, number> = {};

  orgItems.forEach((org) => {
    const rawDate = org.fechaCreacion || org.createdAt || "";
    if (!rawDate) return;

    const date =
      typeof rawDate === "string" || typeof rawDate === "number"
        ? new Date(rawDate)
        : new Date(String(rawDate));
    if (isNaN(date.getTime())) return;

    const key = `${MONTH_NAMES[date.getMonth()]} ${date.getFullYear()}`;
    monthCounts[key] = (monthCounts[key] || 0) + 1;
  });

  const now = new Date();
  const monthlyOrganizations = Array.from({ length: 12 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - (11 - index), 1);
    const month = `${MONTH_NAMES[date.getMonth()]} ${date.getFullYear()}`;
    return {
      month,
      label: month,
      count: monthCounts[month] || 0,
    };
  });

  const currentMonthCount = monthlyOrganizations[11]?.count || 0;
  const previousMonthCount = monthlyOrganizations[10]?.count || 0;

  let monthlyGrowthRate = "N/D";
  if (previousMonthCount > 0) {
    const growth = ((currentMonthCount - previousMonthCount) / previousMonthCount) * 100;
    monthlyGrowthRate = `${growth >= 0 ? "+" : ""}${growth.toFixed(1)}%`;
  } else if (currentMonthCount === 0) {
    monthlyGrowthRate = "0%";
  }

  // 7. Application rate and distribution from real applications
  const totalVacancies = scopedVacancies.length;
  const totalApplications = scopedVacancies.reduce((sum, vacancy) => sum + vacancy.applications, 0);
  const averagePerJob =
    totalVacancies > 0 ? Number((totalApplications / totalVacancies).toFixed(1)) : 0;

  const modalityTotals: Record<Modality, ModalityTotals> = {
    Remoto: { vacancies: 0, applications: 0 },
    Híbrido: { vacancies: 0, applications: 0 },
    Presencial: { vacancies: 0, applications: 0 },
  };

  scopedVacancies.forEach((vacancy) => {
    const totals = modalityTotals[vacancy.modality];
    totals.vacancies += 1;
    totals.applications += vacancy.applications;
  });

  const byModality: Record<Modality, number> = {
    Remoto:
      modalityTotals.Remoto.vacancies > 0
        ? Number((modalityTotals.Remoto.applications / modalityTotals.Remoto.vacancies).toFixed(1))
        : 0,
    Híbrido:
      modalityTotals.Híbrido.vacancies > 0
        ? Number(
            (modalityTotals.Híbrido.applications / modalityTotals.Híbrido.vacancies).toFixed(1),
          )
        : 0,
    Presencial:
      modalityTotals.Presencial.vacancies > 0
        ? Number(
            (modalityTotals.Presencial.applications / modalityTotals.Presencial.vacancies).toFixed(
              1,
            ),
          )
        : 0,
  };

  const distributionBuckets = [
    { range: "0 a 4 postulaciones", min: 0, max: 4 },
    { range: "5 a 9 postulaciones", min: 5, max: 9 },
    { range: "10 a 19 postulaciones", min: 10, max: 19 },
    { range: "20+ postulaciones", min: 20, max: Number.POSITIVE_INFINITY },
  ];

  const distribution = distributionBuckets.map((bucket) => {
    const count = scopedVacancies.filter(
      (vacancy) => vacancy.applications >= bucket.min && vacancy.applications <= bucket.max,
    ).length;

    return {
      range: bucket.range,
      count,
      percentage: totalVacancies > 0 ? Number(((count / totalVacancies) * 100).toFixed(1)) : 0,
    };
  });

  const applicationRate = {
    averagePerJob,
    totalApplications,
    totalJobs: totalVacancies,
    byModality,
    distribution,
  };

  // 8. Internal Anomaly Detection Algorithm (< 1 hour window)
  const incidentItems = await fetchIncidents(warnings);

  const finalAnomalies = detectAnomalousConcurrency(
    activeVacancies.map((vacancy) => vacancy.item),
    incidentItems,
  );

  const verifiedOrgsCount = orgItems.filter(
    (org) => org.organizacionVerificada || normalizeText(org.estatusVerificacion) === "verificada",
  ).length;

  return {
    warnings,
    data: {
      regions,
      selectedRegion: targetRegion,
      topSkills,
      monthlyOrganizations,
      applicationRate,
      anomalies: finalAnomalies,
      kpis: {
        totalVacancies,
        totalOrganizations: orgItems.length,
        verifiedOrganizations: verifiedOrgsCount,
        totalApplications,
        averageApplicationsPerJob: averagePerJob,
        topSkillName: topSkills[0]?.name || "Sin datos",
        topSkillCount: topSkills[0]?.count || 0,
        monthlyGrowthRate,
        activeAnomaliesCount: finalAnomalies.length,
      },
    },
  };
}
