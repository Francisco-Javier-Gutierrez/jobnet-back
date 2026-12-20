/**
 * DynamoDB item factories (Single Table Design shapes) for characterization tests.
 */

export type DynamoItem = Record<string, unknown>;

export const buildUserProfile = (overrides: DynamoItem = {}): DynamoItem => {
  const userId = String(overrides.userId ?? overrides.id ?? "user-1");
  const role = String(overrides.tipoUsuario ?? "CANDIDATO");
  const status = String(overrides.estadoCuenta ?? "ACTIVO");
  return {
    PK: `USER#${userId}`,
    SK: "PROFILE",
    GSI1PK: "PROFILE",
    GSI1SK: `ROLE#${role}#STATUS#${status}`,
    id: userId,
    tipoUsuario: role,
    estadoCuenta: status,
    email: `${userId}@example.test`,
    nombre: `User ${userId}`,
    fechaCreacion: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
};

export const buildVacancy = (overrides: DynamoItem = {}): DynamoItem => {
  const id = String(overrides.id ?? "job-1");
  return {
    PK: `VACANCY#${id}`,
    SK: "METADATA",
    GSI1PK: "VACANCIES",
    GSI1SK: "2026-01-01T00:00:00.000Z",
    id,
    titulo: "Backend Engineer",
    title: "Backend Engineer",
    descripcion: "Build APIs",
    description: "Build APIs",
    empresaUuid: "org-1",
    company: "Acme Corp",
    estado: "Activa",
    modalidad: "Remoto",
    salario: 50000,
    habilidadesRequeridas: ["TypeScript"],
    sectores: ["Tecnología"],
    fechaCreacion: "2026-01-01T00:00:00.000Z",
    sharesCount: 0,
    likesCount: 0,
    bookmarksCount: 0,
    commentsCount: 0,
    ...overrides,
  };
};

export const buildApplication = (overrides: DynamoItem = {}): DynamoItem => {
  const jobId = String(overrides.jobId ?? "job-1");
  const candidateId = String(overrides.candidateId ?? "cand-1");
  return {
    PK: `JOB#${jobId}`,
    SK: `APP#${candidateId}`,
    jobId,
    candidateId,
    status: "PENDIENTE",
    appliedAt: "2026-01-02T00:00:00.000Z",
    ...overrides,
  };
};

export const buildPost = (overrides: DynamoItem = {}): DynamoItem => {
  const id = String(overrides.id ?? "post-1");
  return {
    PK: `POST#${id}`,
    SK: "METADATA",
    id,
    author: "User cand-1",
    authorUuid: "cand-1",
    content: "Hello JobNet",
    createdAt: "2026-01-02T00:00:00.000Z",
    sharesCount: 0,
    likesCount: 0,
    bookmarksCount: 0,
    commentsCount: 0,
    ...overrides,
  };
};

export const buildIncident = (overrides: DynamoItem = {}): DynamoItem => {
  const id = String(overrides.id ?? "incident-1");
  return {
    PK: `INCIDENT#${id}`,
    SK: "METADATA",
    id,
    targetType: "VACANTE",
    targetId: "job-1",
    jobId: "job-1",
    jobTitle: "Backend Engineer",
    companyId: "org-1",
    companyName: "Acme Corp",
    reporterId: "cand-1",
    reporter: "cand-1@example.test",
    reason: "Contenido fraudulento",
    estatus: "PENDIENTE",
    severity: "media",
    infraccion: "fraude",
    fechaCreacion: "2026-01-03T00:00:00.000Z",
    ...overrides,
  };
};
