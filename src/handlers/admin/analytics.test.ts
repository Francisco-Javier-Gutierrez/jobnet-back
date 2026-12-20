import { describe, it, expect, vi, beforeEach } from "vitest";
import { APIGatewayProxyEvent } from "aws-lambda";

const { mockDynamoSend } = vi.hoisted(() => {
  return {
    mockDynamoSend: vi.fn(),
  };
});

vi.mock("@aws-sdk/client-dynamodb", () => ({
  DynamoDBClient: class {},
}));

vi.mock("@aws-sdk/lib-dynamodb", () => ({
  DynamoDBDocumentClient: {
    from: () => ({
      send: mockDynamoSend,
    }),
  },
  QueryCommand: class {},
  ScanCommand: class {},
}));

import { getAdminAnalytics } from "./analytics";

describe("getAdminAnalytics handler (Panel de Analítica Avanzada [V2])", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const createEvent = (
    role: string = "ADMIN",
    queryStringParameters: Record<string, string> | null = null,
  ): APIGatewayProxyEvent => {
    return {
      headers: {
        "x-user-role": role,
      },
      queryStringParameters,
      body: null,
      isBase64Encoded: false,
      pathParameters: null,
      stageVariables: null,
      requestContext: {} as any,
      resource: "",
      path: "/admin/analytics",
      httpMethod: "GET",
      multiValueHeaders: {},
      multiValueQueryStringParameters: null,
    };
  };

  it("should deny access with 403 if user is not ADMIN", async () => {
    const event = createEvent("CANDIDATO");
    const result: any = await getAdminAnalytics(event, {} as any, () => {});

    expect(result.statusCode).toBe(403);
    const body = JSON.parse(result.body);
    expect(body.error).toContain("Panel de analítica exclusivo para Administradores");
    expect(mockDynamoSend).not.toHaveBeenCalled();
  });

  it("should deny access with 403 if user is MODERATOR", async () => {
    const event = createEvent("MODERATOR");
    const result: any = await getAdminAnalytics(event, {} as any, () => {});

    expect(result.statusCode).toBe(403);
  });

  it("should deny header-only admin access in production", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";

    try {
      const event = createEvent("ADMIN");
      const result: any = await getAdminAnalytics(event, {} as any, () => {});

      expect(result.statusCode).toBe(403);
      expect(mockDynamoSend).not.toHaveBeenCalled();
    } finally {
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previousNodeEnv;
      }
    }
  });

  it("should allow access and return metrics when called by ADMIN", async () => {
    // 1. Vacancies Query result
    mockDynamoSend.mockResolvedValueOnce({
      Items: [
        {
          PK: "VACANCY#v1",
          habilidadesRequeridas: ["Vue 3", "TypeScript", "Tailwind CSS"],
          location: "Toluca, Estado de México",
          modalidad: "Híbrido",
          estado: "ACTIVO",
        },
        {
          PK: "VACANCY#v2",
          habilidadesRequeridas: ["Vue 3", "AWS", "Node.js"],
          location: "Metepec, Estado de México",
          modalidad: "Remoto",
          estado: "ACTIVO",
        },
      ],
    });

    // 2. Organizations Query result
    mockDynamoSend.mockResolvedValueOnce({
      Items: [
        {
          PK: "USER#org1",
          tipoUsuario: "ORGANIZACION",
          fechaCreacion: "2026-08-10T10:00:00Z",
          organizacionVerificada: true,
        },
        {
          PK: "USER#org2",
          tipoUsuario: "ORGANIZACION",
          fechaCreacion: "2026-09-15T12:00:00Z",
          organizacionVerificada: false,
        },
      ],
    });

    // 3. Application Scan Count
    mockDynamoSend.mockResolvedValueOnce({
      Count: 45,
    });

    const event = createEvent("ADMIN");
    const result: any = await getAdminAnalytics(event, {} as any, () => {});

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);
    expect(body.success).toBe(true);
    expect(body.data).toBeDefined();

    // Verify Top 10 Technical Skills
    expect(body.data.topSkills).toBeDefined();
    expect(Array.isArray(body.data.topSkills)).toBe(true);
    expect(body.data.topSkills.length).toBeLessThanOrEqual(10);
    expect(body.data.topSkills[0]).toHaveProperty("name");
    expect(body.data.topSkills[0]).toHaveProperty("count");
    expect(body.data.topSkills[0]).toHaveProperty("percentage");

    // Verify Monthly Organizations Volume
    expect(body.data.monthlyOrganizations).toBeDefined();
    expect(Array.isArray(body.data.monthlyOrganizations)).toBe(true);
    expect(body.data.monthlyOrganizations.length).toBeGreaterThan(0);
    expect(body.data.monthlyOrganizations[0]).toHaveProperty("month");
    expect(body.data.monthlyOrganizations[0]).toHaveProperty("count");

    // Verify Application Rate per job offer
    expect(body.data.applicationRate).toBeDefined();
    expect(body.data.applicationRate).toHaveProperty("averagePerJob");
    expect(body.data.applicationRate).toHaveProperty("byModality");
    expect(body.data.applicationRate).toHaveProperty("totalApplications");

    // Verify KPIs
    expect(body.data.kpis).toBeDefined();
    expect(body.data.kpis).toHaveProperty("totalVacancies");
    expect(body.data.kpis).toHaveProperty("totalOrganizations");
  });

  it("should filter metrics by region when region query parameter is provided", async () => {
    mockDynamoSend.mockResolvedValueOnce({
      Items: [
        {
          PK: "VACANCY#v1",
          habilidadesRequeridas: ["Python", "Docker"],
          location: "Toluca, Estado de México",
          modalidad: "Presencial",
          estado: "ACTIVO",
        },
        {
          PK: "VACANCY#v2",
          habilidadesRequeridas: ["React", "AWS"],
          location: "Guadalajara, Jalisco",
          modalidad: "Presencial",
          estado: "ACTIVO",
        },
      ],
    });

    mockDynamoSend.mockResolvedValueOnce({ Items: [] });
    mockDynamoSend.mockResolvedValueOnce({ Count: 10 });

    const event = createEvent("ADMIN", { region: "Toluca" });
    const result: any = await getAdminAnalytics(event, {} as any, () => {});

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);
    expect(body.data.selectedRegion).toBe("Toluca");
  });

  it("should return an honest empty snapshot when DynamoDB fails", async () => {
    mockDynamoSend.mockRejectedValue(new Error("DynamoDB connection failed"));

    const event = createEvent("ADMIN");
    const result: any = await getAdminAnalytics(event, {} as any, () => {});

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);
    expect(body.success).toBe(true);
    expect(body.data.topSkills).toEqual([]);
    expect(body.data.monthlyOrganizations).toHaveLength(12);
    expect(body.data.monthlyOrganizations.every((month: any) => month.count === 0)).toBe(true);
    expect(body.data.applicationRate.totalApplications).toBe(0);
    expect(body.data.applicationRate.totalJobs).toBe(0);
    expect(body.data.kpis.totalVacancies).toBe(0);
    expect(body.data.kpis.totalOrganizations).toBe(0);
    expect(body.data.kpis.verifiedOrganizations).toBe(0);
    expect(body.data.kpis.totalApplications).toBe(0);
    expect(Array.isArray(body.data.anomalies)).toBe(true);
    expect(body.warnings.length).toBeGreaterThan(0);
  });

  it("should not apply artificial minimums when the database is empty", async () => {
    mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Vacancies
    mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Orgs
    mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Apps
    mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Incidents

    const event = createEvent("ADMIN");
    const result: any = await getAdminAnalytics(event, {} as any, () => {});
    const body = JSON.parse(result.body);

    expect(body.data.topSkills).toEqual([]);
    expect(body.data.kpis).toMatchObject({
      totalVacancies: 0,
      totalOrganizations: 0,
      verifiedOrganizations: 0,
      totalApplications: 0,
      averageApplicationsPerJob: 0,
      topSkillName: "Sin datos",
      topSkillCount: 0,
      monthlyGrowthRate: "0%",
    });
    expect(body.data.applicationRate.byModality).toEqual({
      Remoto: 0,
      Híbrido: 0,
      Presencial: 0,
    });
    expect(body.warnings).toEqual([]);
  });

  it("should count each application once and derive metrics from real data", async () => {
    mockDynamoSend.mockResolvedValueOnce({
      Items: [
        {
          PK: "VACANCY#v1",
          estado: "Activa",
          modalidad: "Remoto",
          municipio: "Toluca",
          habilidadesRequeridas: ["Vue.js"],
          fechaCreacion: new Date().toISOString(),
        },
      ],
    });
    mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Orgs
    mockDynamoSend.mockResolvedValueOnce({
      Items: [
        { PK: "JOB#v1", SK: "APP#c1" },
        { PK: "JOB#v1", SK: "APP#c2" },
        { PK: "USER#c1", SK: "APP#v1" }, // Candidate-side copy must be ignored
      ],
    });
    mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Incidents

    const event = createEvent("ADMIN");
    const result: any = await getAdminAnalytics(event, {} as any, () => {});
    const body = JSON.parse(result.body);

    expect(body.data.kpis.totalVacancies).toBe(1);
    expect(body.data.kpis.totalApplications).toBe(2);
    expect(body.data.kpis.averageApplicationsPerJob).toBe(2);
    expect(body.data.applicationRate.byModality).toEqual({
      Remoto: 2,
      Híbrido: 0,
      Presencial: 0,
    });
    expect(body.data.applicationRate.distribution[0]).toMatchObject({
      range: "0 a 4 postulaciones",
      count: 1,
      percentage: 100,
    });
    expect(body.data.topSkills).toHaveLength(1);
    expect(body.data.topSkills[0].name).toBe("Vue.js");
  });

  it("should detect anomalous concurrency of > 10 vacancies in < 1h", async () => {
    const now = Date.now();
    // 12 vacancies created in the last 30 minutes by org-bot
    const spamVacancies = Array.from({ length: 12 }, (_, i) => ({
      PK: `VACANCY#spam-${i}`,
      empresaUuid: "org-bot-999",
      company: "Bot Network S.A.",
      fechaCreacion: new Date(now - i * 2 * 60 * 1000).toISOString(),
      habilidadesRequeridas: ["TypeScript"],
      estado: "ACTIVO",
    }));

    mockDynamoSend.mockResolvedValueOnce({ Items: spamVacancies }); // Vacancies
    mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Orgs
    mockDynamoSend.mockResolvedValueOnce({ Count: 5 }); // Apps
    mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Incidents

    const event = createEvent("ADMIN");
    const result: any = await getAdminAnalytics(event, {} as any, () => {});

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);
    const detected = body.data.anomalies.find((a: any) => a.organizationId === "org-bot-999");
    expect(detected).toBeDefined();
    expect(detected.type).toBe("RAPID_VACANCIES");
    expect(detected.category).toBe("BOT_SPAM");
    expect(detected.count).toBe(12);
    expect(detected.threshold).toBe(10);
  });

  it("should detect anomalous concurrency of > 5 reports in < 1h", async () => {
    const now = Date.now();
    // 6 incidents created in the last 20 minutes for org-fraud
    const fraudIncidents = Array.from({ length: 6 }, (_, i) => ({
      PK: `INCIDENT#fraud-${i}`,
      companyId: "org-fraud-888",
      companyName: "Fraude Inversiones",
      fechaCreacion: new Date(now - i * 3 * 60 * 1000).toISOString(),
    }));

    mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Vacancies
    mockDynamoSend.mockResolvedValueOnce({ Items: [] }); // Orgs
    mockDynamoSend.mockResolvedValueOnce({ Count: 5 }); // Apps
    mockDynamoSend.mockResolvedValueOnce({ Items: fraudIncidents }); // Incidents

    const event = createEvent("ADMIN");
    const result: any = await getAdminAnalytics(event, {} as any, () => {});

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);
    const detected = body.data.anomalies.find((a: any) => a.organizationId === "org-fraud-888");
    expect(detected).toBeDefined();
    expect(detected.type).toBe("REPORT_SURGE");
    expect(detected.category).toBe("MASS_FRAUD");
    expect(detected.count).toBe(6);
    expect(detected.threshold).toBe(5);
  });
});
