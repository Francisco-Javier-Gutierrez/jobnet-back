#!/usr/bin/env node
/**
 * Backfill idempotente de campos canónicos (F2).
 *
 * Uso:
 *   node scripts/migrations/backfill-canonical-fields.mjs --table JobNet-MainTable            # dry-run
 *   node scripts/migrations/backfill-canonical-fields.mjs --table JobNet-MainTable --apply
 *
 * Requisitos: credenciales AWS (perfil/entorno) y variable/flag de tabla.
 * Seguridad: sin --apply solo cuenta e informa; nunca borra atributos legacy.
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const tableArgIndex = args.indexOf("--table");
const tableName =
  (tableArgIndex >= 0 ? args[tableArgIndex + 1] : undefined) || process.env.DYNAMODB_TABLE;

if (!tableName) {
  console.error("Falta --table <nombre> o la variable DYNAMODB_TABLE.");
  process.exit(1);
}

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const stats = {
  notificationsUrl: { scanned: 0, affected: 0, updated: 0 },
  applications: { scanned: 0, affected: 0, copied: 0 },
  rankings: { affected: 0, copied: 0 },
  incidents: { scanned: 0, affected: 0, updated: 0 },
  profiles: { scanned: 0, affected: 0, updated: 0 },
  verifications: { scanned: 0, affected: 0, copied: 0 },
  vacancies: { scanned: 0, affected: 0, updated: 0 },
};

async function scanAll(filterExpression, expressionAttributeValues) {
  const items = [];
  let exclusiveStartKey;
  do {
    const res = await client.send(
      new ScanCommand({
        TableName: tableName,
        FilterExpression: filterExpression,
        ExpressionAttributeValues: expressionAttributeValues,
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    items.push(...(res.Items ?? []));
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}

async function backfillNotifications() {
  const items = await scanAll("begins_with(SK, :prefix)", { ":prefix": "NOTIFICATION#" });
  stats.notificationsUrl.scanned = items.length;
  for (const item of items) {
    if (!item.url && item.targetUrl) {
      stats.notificationsUrl.affected += 1;
      if (apply) {
        await client.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { PK: item.PK, SK: item.SK },
            UpdateExpression: "SET #url = :url",
            ConditionExpression: "attribute_not_exists(#url)",
            ExpressionAttributeNames: { "#url": "url" },
            ExpressionAttributeValues: { ":url": item.targetUrl },
          }),
        );
        stats.notificationsUrl.updated += 1;
      }
    }
  }
}

async function copyIfAbsent(targetTable, sourceItem, newPk, newSk) {
  const existing = await client.send(
    new GetCommand({ TableName: targetTable, Key: { PK: newPk, SK: newSk } }),
  );
  if (existing.Item) return false;
  if (apply) {
    const { PK: _pk, SK: _sk, ...rest } = sourceItem;
    await client.send(
      new PutCommand({
        TableName: targetTable,
        Item: { ...rest, PK: newPk, SK: newSk },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
  }
  return true;
}

async function backfillApplicationsAndRankings() {
  const jobItems = await scanAll("begins_with(PK, :jobPrefix)", { ":jobPrefix": "JOB#" });
  stats.applications.scanned = jobItems.length;
  for (const item of jobItems) {
    const jobId = String(item.PK).slice("JOB#".length);
    if (item.SK === "AI_RANKING" || item.SK === "AI_COOLDOWN") {
      stats.rankings.affected += 1;
      if (await copyIfAbsent(tableName, item, `VACANCY#${jobId}`, item.SK)) {
        stats.rankings.copied += 1;
      }
      continue;
    }
    if (String(item.SK).startsWith("APP#")) {
      stats.applications.affected += 1;
      if (await copyIfAbsent(tableName, item, `VACANCY#${jobId}`, item.SK)) {
        stats.applications.copied += 1;
      }
    }
  }
}

async function updateFields(item, fields) {
  const entries = Object.entries(fields);
  if (entries.length === 0 || !apply) return false;
  const names = {};
  const values = {};
  const assignments = entries.map(([key, value], index) => {
    const nameToken = `#f${index}`;
    const valueToken = `:v${index}`;
    names[nameToken] = key;
    values[valueToken] = value;
    return `${nameToken} = ${valueToken}`;
  });
  await client.send(
    new UpdateCommand({
      TableName: tableName,
      Key: { PK: item.PK, SK: item.SK },
      UpdateExpression: `SET ${assignments.join(", ")}`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    }),
  );
  return true;
}

const ROLE_ALIASES = {
  CANDIDATE: "CANDIDATO",
  COMPANY: "ORGANIZACION",
  EMPRESA: "ORGANIZACION",
  MODERADOR: "MODERATOR",
  ADMIN: "ADMIN",
};

function normalizeRole(value) {
  const raw = String(value || "").trim().toUpperCase();
  if (!raw) return "";
  return ROLE_ALIASES[raw] || raw;
}

async function backfillProfiles() {
  const items = await scanAll("SK = :sk AND begins_with(PK, :prefix)", {
    ":sk": "PROFILE",
    ":prefix": "USER#",
  });
  stats.profiles.scanned = items.length;
  for (const item of items) {
    const fields = {};
    const role = normalizeRole(item.role ?? item.tipoUsuario ?? item.userRole);
    const accountStatus = item.accountStatus || item.estadoCuenta || "ACTIVO";
    if (role && !item.role) fields.role = role;
    if (accountStatus && !item.accountStatus) fields.accountStatus = accountStatus;
    const name =
      item.name || item.nombre || item.nombreComercial || item.razonSocial || undefined;
    if (name && !item.name) fields.name = name;
    const photoUrl = item.photoUrl || item.fotoPerfil || item.avatarUrl;
    if (photoUrl && !item.photoUrl) fields.photoUrl = photoUrl;
    const bio = item.bio || item.biografia;
    if (bio && !item.bio) fields.bio = bio;
    const phone = item.phone || item.telefono;
    if (phone && !item.phone) fields.phone = phone;
    if (Array.isArray(item.skills) === false && Array.isArray(item.habilidades)) {
      fields.skills = item.habilidades;
    }
    if (typeof item.organizationVerified !== "boolean") {
      const verified = item.organizacionVerificada === true;
      if (item.organizacionVerificada !== undefined || role === "ORGANIZACION") {
        fields.organizationVerified = verified;
      }
    }
    const verificationStatus = item.verificationStatus || item.estatusVerificacion;
    if (verificationStatus && !item.verificationStatus) {
      fields.verificationStatus = verificationStatus;
    }
    const verificationMethod = item.verificationMethod || item.metodoVerificacion;
    if (verificationMethod && !item.verificationMethod) {
      fields.verificationMethod = verificationMethod;
    }
    const corporateDomain = item.corporateDomain || item.dominioCorporativo;
    if (corporateDomain && !item.corporateDomain) fields.corporateDomain = corporateDomain;
    const rfc = item.rfc || item.taxId;
    if (rfc && !item.rfc) fields.rfc = rfc;
    const legalName = item.legalName || item.razonSocial;
    if (legalName && !item.legalName) fields.legalName = legalName;
    const commercialName = item.commercialName || item.nombreComercial;
    if (commercialName && !item.commercialName) fields.commercialName = commercialName;
    const createdAt = item.createdAt || item.fechaCreacion;
    if (createdAt && !item.createdAt) fields.createdAt = createdAt;
    const updatedAt = item.updatedAt || item.fechaActualizacion;
    if (updatedAt && !item.updatedAt) fields.updatedAt = updatedAt;
    if (!item.GSI1PK) fields.GSI1PK = "PROFILE";
    if (!item.GSI1SK && role && accountStatus) {
      fields.GSI1SK = `ROLE#${role}#STATUS#${accountStatus}`;
    }
    if (Object.keys(fields).length > 0) {
      stats.profiles.affected += 1;
      if (await updateFields(item, fields)) stats.profiles.updated += 1;
    }
  }
}

async function backfillVerificationRequests() {
  const items = await scanAll("SK = :sk AND begins_with(PK, :prefix)", {
    ":sk": "METADATA",
    ":prefix": "VERIFICATION_REQUEST#",
  });
  stats.verifications.scanned = items.length;
  for (const item of items) {
    const requestId = String(item.PK).slice("VERIFICATION_REQUEST#".length);
    const companyId = String(item.companyId || item.company_id || item.usuarioUuid || requestId);
    if (!companyId) continue;
    stats.verifications.affected += 1;
    const existing = await client.send(
      new GetCommand({
        TableName: tableName,
        Key: { PK: `VERIFICATION#${companyId}`, SK: "METADATA" },
      }),
    );
    if (existing.Item) continue;
    if (apply) {
      const { PK: _pk, SK: _sk, ...rest } = item;
      const status = String(item.status || item.estatus || "PENDIENTE");
      const submittedAt = String(item.submittedAt || item.createdAt || item.fechaCreacion || "");
      await client.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...rest,
            PK: `VERIFICATION#${companyId}`,
            SK: "METADATA",
            companyId,
            status,
            submittedAt,
            ...(item.GSI1PK
              ? {}
              : {
                  GSI1PK: "VERIFICATIONS",
                  GSI1SK: `STATUS#${status}#${submittedAt}`,
                }),
          },
          ConditionExpression: "attribute_not_exists(PK)",
        }),
      );
    }
    stats.verifications.copied += 1;
  }
}

const VACANCY_STATUS_MAP = {
  ACTIVA: "ACTIVA",
  ACTIVO: "ACTIVA",
  PAUSADA: "PAUSADA",
  PAUSADO: "PAUSADA",
  OCULTA: "PAUSADA",
  OCULTO: "PAUSADA",
  HIDDEN: "PAUSADA",
  CERRADA: "CERRADA",
  CLOSED: "CERRADA",
  ELIMINADA: "ELIMINADA",
  DELETED: "ELIMINADA",
  SUSPENDIDA: "SUSPENDIDA",
  SUSPENDED: "SUSPENDIDA",
  EVALUACION: "EVALUACION",
  EN_REVISION: "EVALUACION",
  UNDER_REVIEW: "EVALUACION",
};

async function backfillVacancies() {
  const items = await scanAll(
    "SK = :sk AND (begins_with(PK, :vacancyPrefix) OR begins_with(PK, :jobPrefix))",
    {
      ":sk": "METADATA",
      ":vacancyPrefix": "VACANCY#",
      ":jobPrefix": "JOB#",
    },
  );
  stats.vacancies.scanned = items.length;
  for (const item of items) {
    const fields = {};
    const rawStatus = String(item.status || item.estado || item.estatus || "")
      .trim()
      .toUpperCase();
    const mappedStatus = VACANCY_STATUS_MAP[rawStatus];
    if (mappedStatus && item.status !== mappedStatus) fields.status = mappedStatus;
    if (item.hidden === undefined && (item.oculta === true || rawStatus === "OCULTA")) {
      fields.hidden = true;
    }
    if (
      item.isDeleted === undefined &&
      (item.isDeleted === true || item.eliminada === true || rawStatus === "ELIMINADA")
    ) {
      fields.isDeleted = true;
    }
    const id =
      item.id ||
      String(item.PK).replace(/^VACANCY#/, "").replace(/^JOB#/, "");
    if (id && !item.id) fields.id = id;
    const createdAt = item.createdAt || item.fechaCreacion;
    if (createdAt && !item.createdAt) fields.createdAt = createdAt;
    if (Object.keys(fields).length > 0) {
      stats.vacancies.affected += 1;
      if (await updateFields(item, fields)) stats.vacancies.updated += 1;
    }
  }
}

async function backfillIncidentIndex() {
  const items = await scanAll("SK = :sk AND begins_with(PK, :prefix)", {
    ":sk": "METADATA",
    ":prefix": "INCIDENT#",
  });
  stats.incidents.scanned = items.length;
  for (const item of items) {
    if (item.GSI1PK) continue;
    const status = String(item.status || item.estatus || "PENDIENTE").toUpperCase();
    const createdAt = item.createdAt || item.fechaCreacion || "";
    if (!createdAt) continue;
    stats.incidents.affected += 1;
    if (apply) {
      await client.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: item.PK, SK: item.SK },
          UpdateExpression: "SET GSI1PK = :gpk, GSI1SK = :gsk, #status = :status",
          ConditionExpression: "attribute_not_exists(GSI1PK)",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":gpk": "INCIDENTS",
            ":gsk": `STATUS#${status}#${createdAt}`,
            ":status": status,
          },
        }),
      );
      stats.incidents.updated += 1;
    }
  }
}

try {
  await backfillNotifications();
  await backfillApplicationsAndRankings();
  await backfillIncidentIndex();
  await backfillProfiles();
  await backfillVerificationRequests();
  await backfillVacancies();
  console.log(
    JSON.stringify({ mode: apply ? "APPLY" : "DRY_RUN", table: tableName, stats }, null, 2),
  );
  if (!apply) {
    console.log("Dry-run completado. Repite con --apply para escribir los cambios.");
  }
} catch (error) {
  console.error("Backfill falló:", error);
  process.exitCode = 1;
}
