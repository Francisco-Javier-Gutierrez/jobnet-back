import { describe, it, expect, beforeEach } from "vitest";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { createInMemoryDynamo } from "../fakes/in-memory-dynamo";
import type { InMemoryDynamo } from "../fakes/in-memory-dynamo";
import { UserRepository } from "../../src/modules/identity/infrastructure/user.repository";
import {
  fromUserProfileItem,
  toUserProfileItem,
} from "../../src/modules/identity/infrastructure/user-profile.mapper";
import type { UserProfile } from "../../src/modules/identity/domain/user-profile";
import { VacancyRepository } from "../../src/modules/jobs/infrastructure/vacancy.repository";
import {
  fromVacancyItem,
  normalizeVacancyModality,
  normalizeVacancyStatus,
  toVacancyItem,
} from "../../src/modules/jobs/infrastructure/vacancy.mapper";
import { VacancyStatus } from "../../src/modules/jobs/domain/vacancy";
import type { Vacancy } from "../../src/modules/jobs/domain/vacancy";

const TABLE = "TestTable";

const depsFor = (fake: InMemoryDynamo) => ({
  client: fake as unknown as DynamoDBDocumentClient,
  tableName: TABLE,
});

const sampleProfile = (overrides: Partial<UserProfile> = {}): UserProfile => ({
  id: "u-1",
  email: "u1@example.test",
  name: "User One",
  role: "ORGANIZACION",
  accountStatus: "ACTIVO",
  photoUrl: "https://cdn.test/pic.png",
  bio: "Bio",
  skills: ["TypeScript"],
  organization: {
    verified: true,
    verificationStatus: "VERIFICADA",
    verificationMethod: "AUTOMATICO_DOMINIO_CORPORATIVO",
    corporateDomain: "acme.test",
    rfc: "ACM010101AAA",
    legalName: "Acme SA",
    commercialName: "Acme",
  },
  createdAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const sampleVacancy = (overrides: Partial<Vacancy> = {}): Vacancy => ({
  id: "job-1",
  title: "Backend Engineer",
  description: "Build APIs",
  companyId: "org-1",
  companyName: "Acme",
  modality: "REMOTO",
  salary: 50000,
  salaryMin: 40000,
  salaryMax: 60000,
  confidentialSalary: false,
  location: { municipality: "Toluca", state: "Estado de México", lat: 19.28, lng: -99.65 },
  skills: ["TypeScript", "AWS"],
  sectors: ["Tecnología"],
  screeningQuestions: ["¿Tienes experiencia?"],
  availablePositions: 2,
  status: VacancyStatus.ACTIVE,
  createdAt: "2026-01-01T00:00:00.000Z",
  closingAt: "2026-02-01T00:00:00.000Z",
  flags: { expiryAlertSent: false, highDemandAlertSent: false, hidden: false, deleted: false },
  counters: { likes: 1, bookmarks: 2, comments: 3, shares: 4 },
  ...overrides,
});

describe("identity: user-profile mapper & UserRepository", () => {
  let fake: InMemoryDynamo;
  let repo: UserRepository;

  beforeEach(() => {
    fake = createInMemoryDynamo();
    repo = new UserRepository(depsFor(fake));
  });

  it("maps legacy Spanish profile items to canonical domain", () => {
    const profile = fromUserProfileItem({
      PK: "USER#legacy-1",
      SK: "PROFILE",
      tipoUsuario: "empresa",
      estadoCuenta: "ACTIVO",
      nombreComercial: "Legacy Co",
      correo: "legacy@corp.test",
      fotoPerfil: "https://cdn/logo.png",
      biografia: "Legacy bio",
      telefono: "555",
      habilidades: ["Ventas"],
      organizacionVerificada: true,
      estatusVerificacion: "VERIFICADA",
      razonSocial: "Legacy SA",
      dominioCorporativo: "legacy.test",
      fechaCreacion: "2025-01-01T00:00:00.000Z",
    });
    expect(profile).toMatchObject({
      id: "legacy-1",
      email: "legacy@corp.test",
      name: "Legacy Co",
      role: "ORGANIZACION",
      accountStatus: "ACTIVO",
      photoUrl: "https://cdn/logo.png",
      bio: "Legacy bio",
      phone: "555",
      skills: ["Ventas"],
      organization: {
        verified: true,
        verificationStatus: "VERIFICADA",
        corporateDomain: "legacy.test",
        legalName: "Legacy SA",
        commercialName: "Legacy Co",
      },
      createdAt: "2025-01-01T00:00:00.000Z",
    });
  });

  it("writes canonical fields and GSI1 index", () => {
    const item = toUserProfileItem(sampleProfile());
    expect(item).toMatchObject({
      PK: "USER#u-1",
      SK: "PROFILE",
      GSI1PK: "PROFILE",
      GSI1SK: "ROLE#ORGANIZACION#STATUS#ACTIVO",
      id: "u-1",
      role: "ORGANIZACION",
      accountStatus: "ACTIVO",
      name: "User One",
      organizationVerified: true,
    });
    expect(item).not.toHaveProperty("tipoUsuario");
    expect(item).not.toHaveProperty("estadoCuenta");
  });

  it("saves, reads and updates profiles through the repository", async () => {
    await repo.saveProfile(sampleProfile());
    const loaded = await repo.getProfile("u-1");
    expect(loaded).toMatchObject({ id: "u-1", name: "User One", role: "ORGANIZACION" });

    const updated = await repo.updateProfileFields("u-1", {
      name: "Renamed",
      accountStatus: "REVISION",
    });
    expect(updated).toMatchObject({ id: "u-1", name: "Renamed", accountStatus: "REVISION" });
    expect(await repo.getProfile("missing")).toBeNull();
    expect(await repo.getRawProfile("u-1")).toMatchObject({ name: "Renamed" });
  });

  it("enforces createProfileIfAbsent and lists profiles by role/status GSI", async () => {
    await repo.createProfileIfAbsent(sampleProfile());
    await expect(repo.createProfileIfAbsent(sampleProfile())).rejects.toMatchObject({
      name: "ConditionalCheckFailedException",
    });

    await repo.saveProfile(
      sampleProfile({ id: "u-2", role: "CANDIDATO", accountStatus: "ACTIVO", name: "Cand" }),
    );
    const orgs = await repo.listProfilesByRole("ORGANIZACION");
    expect(orgs.map((p) => p.id)).toEqual(["u-1"]);
    const activeOrgs = await repo.listProfilesByRole("ORGANIZACION", "ACTIVO");
    expect(activeOrgs).toHaveLength(1);
    expect(await repo.listProfilesByRole("ORGANIZACION", "SUSPENDIDA")).toEqual([]);
    const all = await repo.listAllProfiles();
    expect(all).toHaveLength(2);
  });
});

describe("jobs: vacancy mapper & VacancyRepository", () => {
  let fake: InMemoryDynamo;
  let repo: VacancyRepository;

  beforeEach(() => {
    fake = createInMemoryDynamo();
    repo = new VacancyRepository(depsFor(fake));
  });

  it("normalizes legacy statuses and modalities", () => {
    expect(normalizeVacancyStatus({ estado: "Pausada" })).toBe(VacancyStatus.PAUSED);
    expect(normalizeVacancyStatus({ estado: "EVALUACION" })).toBe(VacancyStatus.UNDER_REVIEW);
    expect(normalizeVacancyStatus({ estado: "Activa", isDeleted: true })).toBe(
      VacancyStatus.DELETED,
    );
    expect(normalizeVacancyStatus({})).toBe(VacancyStatus.ACTIVE);
    expect(normalizeVacancyModality("Híbrido")).toBe("HIBRIDO");
    expect(normalizeVacancyModality("remoto")).toBe("REMOTO");
    expect(normalizeVacancyModality("Presencial")).toBe("PRESENCIAL");
  });

  it("reads legacy Spanish vacancy items with alias fields", () => {
    const vacancy = fromVacancyItem({
      PK: "VACANCY#legacy-job",
      SK: "METADATA",
      titulo: "Legacy Title",
      descripcion: "Legacy description",
      empresaUuid: "org-9",
      company: "Legacy Co",
      modalidad: "Híbrido",
      salario: "25000",
      salarioMinimo: "20000",
      salarioMaximo: 30000,
      salarioConfidencial: true,
      municipio: "Toluca",
      ubicacion: { lat: 19.2, lng: -99.6 },
      habilidadesRequeridas: ["SQL"],
      sectores: ["Finanzas"],
      preguntasFiltro: ["Q1"],
      vacantesDisponibles: "3",
      estado: "Pausada",
      fechaCreacion: "2025-05-01T00:00:00.000Z",
      fechaCierre: "2025-06-01T00:00:00.000Z",
      alertaCaducidadEnviada: true,
      oculta: true,
      likesCount: 4,
      bookmarksCount: 5,
      commentsCount: 6,
      sharesCount: 7,
    });
    expect(vacancy).toMatchObject({
      id: "legacy-job",
      title: "Legacy Title",
      description: "Legacy description",
      companyId: "org-9",
      companyName: "Legacy Co",
      modality: "HIBRIDO",
      salary: 25000,
      salaryMin: 20000,
      salaryMax: 30000,
      confidentialSalary: true,
      location: { municipality: "Toluca", lat: 19.2, lng: -99.6 },
      skills: ["SQL"],
      sectors: ["Finanzas"],
      screeningQuestions: ["Q1"],
      availablePositions: 3,
      status: "PAUSADA",
      closingAt: "2025-06-01T00:00:00.000Z",
      flags: { expiryAlertSent: true, hidden: true, deleted: false, highDemandAlertSent: false },
      counters: { likes: 4, bookmarks: 5, comments: 6, shares: 7 },
    });
  });

  it("writes canonical vacancy items with GSI1 index", () => {
    const item = toVacancyItem(sampleVacancy());
    expect(item).toMatchObject({
      PK: "VACANCY#job-1",
      SK: "METADATA",
      GSI1PK: "VACANCIES",
      GSI1SK: "2026-01-01T00:00:00.000Z",
      id: "job-1",
      title: "Backend Engineer",
      companyId: "org-1",
      modality: "REMOTO",
      status: "ACTIVA",
      likesCount: 1,
      sharesCount: 4,
    });
    expect(item).not.toHaveProperty("titulo");
    expect(item).not.toHaveProperty("empresaUuid");
  });

  it("saves, reads canonical and legacy items, updates, soft-deletes and pages the index", async () => {
    await repo.save(sampleVacancy());
    expect(await repo.getById("job-1")).toMatchObject({ id: "job-1", title: "Backend Engineer" });

    // Legacy JOB#<id> fallback read
    fake.seed([
      {
        PK: "JOB#legacy-job",
        SK: "METADATA",
        titulo: "Legacy Job",
        empresaUuid: "org-legacy",
        estado: "Activa",
        fechaCreacion: "2025-01-01T00:00:00.000Z",
      },
    ]);
    expect(await repo.getById("legacy-job")).toMatchObject({
      id: "legacy-job",
      title: "Legacy Job",
      companyId: "org-legacy",
    });

    const updated = await repo.updateFields("job-1", { title: "Senior Backend Engineer" });
    expect(updated?.title).toBe("Senior Backend Engineer");

    await repo.save(sampleVacancy({ id: "job-2", createdAt: "2026-01-02T00:00:00.000Z" }));
    const page = await repo.listByIndexPage(10);
    expect(page.items.map((v) => v.id).sort()).toEqual(["job-1", "job-2"]);

    await repo.softDelete("job-2", "2026-03-01T00:00:00.000Z");
    expect(await repo.getById("job-2")).toMatchObject({
      status: VacancyStatus.DELETED,
      flags: { deleted: true, hidden: true },
    });
  });
});
