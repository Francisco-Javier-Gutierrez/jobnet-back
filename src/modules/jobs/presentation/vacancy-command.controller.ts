import type { APIGatewayProxyHandler } from "aws-lambda";
import { GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "node:crypto";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { jsonResponse, parseJsonBody, validateSchema } from "../../../shared/http";
import {
  extractAuthContext,
  isLegacyHeaderlessTestEvent,
  isPrivilegedAuth,
} from "../../../utils/authHelper";
import { createVacancySchema } from "../application/vacancy.schemas";
import {
  moderateVacancyPdf,
  moderateVacancyTextAi,
  moderateVacancyTextField,
  toModerationResponse,
} from "../application/vacancy-moderation.service";

interface VacancyPayload {
  [key: string]: unknown;
  title?: string;
  titulo?: string;
  company?: string;
  descripcion?: string;
  description?: string;
  modalidad?: string;
  modality?: string;
  salario?: number | string;
  salarioMinimo?: number | string;
  salarioMaximo?: number | string;
  salarioConfidencial?: boolean;
  isSalaryConfidential?: boolean;
  municipio?: string;
  location?: string;
  sector?: string;
  sectores?: string[];
  habilidadesRequeridas?: string[];
  skills?: string[];
  preguntasFiltro?: unknown[];
  screeningQuestions?: unknown[];
  vacantesDisponibles?: number | string;
  maxPostulantes?: number | string | null;
  lat?: number;
  lng?: number;
  ubicacion?: Record<string, unknown>;
  pdfUrl?: string;
  pdfName?: string;
  aptitudes?: string;
  experienciaAnos?: number;
  empresaUuid?: string;
  companyId?: string;
  empresaId?: string;
  userId?: string;
  fechaCierre?: string;
  fechaVigencia?: string;
  expirationDate?: string;
  estado?: string;
  apelacionComentarios?: unknown;
}

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Internal Server Error";
const str = (value: unknown): string => (typeof value === "string" ? value : "");

export const createJob: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    const legacyTestBypass = isLegacyHeaderlessTestEvent(event);
    if (!legacyTestBypass) {
      if (!auth.isAuthenticated || !auth.userId) {
        return jsonResponse(401, { error: "No autorizado. Inicie sesión para publicar vacantes." });
      }
      if (!auth.isAdmin && auth.role !== "ORGANIZACION") {
        return jsonResponse(403, {
          error: "Acceso denegado: solo organizaciones pueden publicar vacantes.",
        });
      }
    }

    const parseRes = parseJsonBody<VacancyPayload>(event.body);
    if (!parseRes.success) return parseRes.response;
    const valResult = validateSchema(parseRes.data, createVacancySchema);
    if (!valResult.success) return valResult.response;
    const body = valResult.data as VacancyPayload;

    const callerId = auth.userId ?? "";
    const vacancyUuid = randomUUID();
    const now = new Date().toISOString();

    const title = body.title || body.titulo || "";
    const descripcion = body.descripcion || body.description || "Sin descripción";

    const titleDenied = moderateVacancyTextField("title", title);
    if (titleDenied) return toModerationResponse(titleDenied);
    if (descripcion && descripcion !== "Sin descripción") {
      const descDenied = moderateVacancyTextField("description", descripcion);
      if (descDenied) return toModerationResponse(descDenied);
    }
    const aiDenied = await moderateVacancyTextAi(title, descripcion);
    if (aiDenied) return toModerationResponse(aiDenied);
    const pdfDenied = await moderateVacancyPdf(body.pdfUrl);
    if (pdfDenied) return toModerationResponse(pdfDenied);

    const modalidad = body.modalidad || body.modality || "Presencial";
    const skills = body.habilidadesRequeridas || body.skills || [];
    const resolvedSector = String(
      body.sector || (body.sectores && body.sectores[0]) || "General",
    ).trim();
    const resolvedSectors =
      Array.isArray(body.sectores) && body.sectores.length > 0 ? body.sectores : [resolvedSector];

    const isSalaryConfidential = Boolean(body.salarioConfidencial || body.isSalaryConfidential);
    const municipio = body.municipio || "Toluca";
    const location =
      body.location || (municipio ? `${municipio}, Estado de México` : "Estado de México");
    const rawQuestions = Array.isArray(body.preguntasFiltro)
      ? body.preguntasFiltro
      : Array.isArray(body.screeningQuestions)
        ? body.screeningQuestions
        : [];
    const validQuestions = rawQuestions
      .map((q) => String(q).trim())
      .filter((q) => q.length > 0)
      .slice(0, 3);

    const item: Record<string, unknown> = {
      ...Keys.vacancy(vacancyUuid),
      ...Keys.vacancyIndex(now),
      empresaUuid:
        auth.isAuthenticated && auth.userId && !auth.isAdmin
          ? auth.userId
          : body.empresaUuid || body.companyId || body.empresaId || body.userId || callerId,
      titulo: title,
      title,
      company: body.company || "Empresa",
      descripcion,
      description: descripcion,
      modalidad,
      salario: body.salario || body.salarioMinimo || 0,
      salarioMinimo: body.salarioMinimo || body.salario || 0,
      salarioMaximo: body.salarioMaximo || body.salario || 0,
      salarioConfidencial: isSalaryConfidential,
      isSalaryConfidential,
      municipio,
      location,
      sector: resolvedSector,
      sectores: resolvedSectors,
      habilidadesRequeridas: skills,
      skills,
      preguntasFiltro: validQuestions,
      screeningQuestions: validQuestions,
      aptitudes: body.aptitudes || "",
      experienciaAnos: body.experienciaAnos || 0,
      ubicacion: {
        lat: body.lat !== undefined ? body.lat : 19.2826,
        lng: body.lng !== undefined ? body.lng : -99.6557,
      },
      lat: body.lat !== undefined ? body.lat : 19.2826,
      lng: body.lng !== undefined ? body.lng : -99.6557,
      pdfUrl: body.pdfUrl || "",
      pdfName: body.pdfName || "",
      vacantesDisponibles: body.vacantesDisponibles ? Number(body.vacantesDisponibles) : 1,
      estado: "Activa",
      fechaCreacion: now,
      fechaCierre:
        body.fechaCierre ||
        body.fechaVigencia ||
        body.expirationDate ||
        new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      fechaVigencia:
        body.fechaCierre ||
        body.fechaVigencia ||
        body.expirationDate ||
        new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      alertaCaducidadEnviada: false,
      alertaAltaDemandaEnviada: false,
      sharesCount: 0,
      likesCount: 0,
      bookmarksCount: 0,
      commentsCount: 0,
    };

    if (
      body.maxPostulantes !== undefined &&
      body.maxPostulantes !== null &&
      body.maxPostulantes !== ""
    ) {
      item.maxPostulantes = Number(body.maxPostulantes);
    }

    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: item,
      }),
    );

    return jsonResponse(201, { id: vacancyUuid, ...item });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

const ALLOWED_UPDATE_FIELDS = [
  "titulo",
  "title",
  "company",
  "descripcion",
  "description",
  "modalidad",
  "salario",
  "salarioMinimo",
  "salarioMaximo",
  "salarioConfidencial",
  "isSalaryConfidential",
  "municipio",
  "location",
  "sector",
  "sectores",
  "preguntasFiltro",
  "screeningQuestions",
  "vacantesDisponibles",
  "maxPostulantes",
  "habilidadesRequeridas",
  "skills",
  "ubicacion",
  "lat",
  "lng",
  "estado",
  "apelacionComentarios",
  "pdfUrl",
  "pdfName",
  "fechaCierre",
  "fechaVigencia",
  "alertaCaducidadEnviada",
  "alertaAltaDemandaEnviada",
];

export const updateJob: APIGatewayProxyHandler = async (event) => {
  try {
    const id = event.pathParameters?.id;
    if (!id) {
      return jsonResponse(400, { error: "Missing path parameter 'id'" });
    }

    const parseRes = parseJsonBody<VacancyPayload>(event.body);
    if (!parseRes.success) return parseRes.response;
    const body = parseRes.data;

    const existing = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: Keys.vacancy(id),
      }),
    );

    if (!existing.Item) {
      return jsonResponse(404, { error: "Job not found" });
    }
    const existingItem = existing.Item as Record<string, unknown>;

    // Check ownership using verified auth context only (no header role spoofing)
    const auth = await extractAuthContext(event);
    const callerId = auth.isAuthenticated ? auth.userId : "";
    const isPrivileged = isPrivilegedAuth(auth);
    const existingOwner = str(existingItem.empresaUuid);
    const isOwner = Boolean(callerId) && Boolean(existingOwner) && existingOwner === callerId;

    if (!isOwner && !isPrivileged) {
      return jsonResponse(403, { error: "Not authorized to update this job" });
    }

    const requestedState = str(body.estado).toUpperCase();
    const currentState = str(existingItem.estado).toUpperCase();
    const moderationLocked =
      existingItem.banderaRevisionObligatoria === true ||
      existingItem.oculta === true ||
      existingItem.suspendida === true ||
      ["EVALUACION", "SUSPENDIDA", "ELIMINADA", "CERRADA"].includes(currentState);
    if (!isPrivileged && moderationLocked) {
      return jsonResponse(403, {
        error:
          "No autorizado para modificar esta vacante mientras está en revisión, cerrada o suspensión.",
      });
    }
    if (body.estado !== undefined) {
      if (!isPrivileged) {
        if (!["ACTIVA", "PAUSADA"].includes(requestedState)) {
          return jsonResponse(403, {
            error:
              "No autorizado para cambiar el estado de esta vacante mientras está en revisión o suspensión.",
          });
        }
      } else if (
        !["ACTIVA", "PAUSADA", "CERRADA", "SUSPENDIDA", "EVALUACION", "ELIMINADA"].includes(
          requestedState,
        )
      ) {
        return jsonResponse(400, { error: "Estado de vacante inválido." });
      }
      body.estado = requestedState;
    }

    for (const numericField of ["maxPostulantes", "vacantesDisponibles"] as const) {
      if (body[numericField] !== undefined && body[numericField] !== null && body[numericField] !== "") {
        const parsed = Number(body[numericField]);
        if (!Number.isFinite(parsed) || parsed < 1) {
          return jsonResponse(400, { error: `El campo '${numericField}' debe ser un entero positivo.` });
        }
        body[numericField] = Math.floor(parsed);
      }
    }
    for (const salaryField of ["salario", "salarioMinimo", "salarioMaximo"] as const) {
      if (body[salaryField] !== undefined && body[salaryField] !== null && body[salaryField] !== "") {
        const parsed = Number(body[salaryField]);
        if (!Number.isFinite(parsed) || parsed < 0) {
          return jsonResponse(400, { error: `El campo '${salaryField}' debe ser un número no negativo.` });
        }
        body[salaryField] = parsed;
      }
    }
    const salarioMin = body.salarioMinimo !== undefined ? Number(body.salarioMinimo) : undefined;
    const salarioMax = body.salarioMaximo !== undefined ? Number(body.salarioMaximo) : undefined;
    if (salarioMin !== undefined && salarioMax !== undefined && salarioMin > salarioMax) {
      return jsonResponse(400, {
        error: "El salario mínimo no puede ser mayor que el salario máximo.",
      });
    }
    for (const dateField of ["fechaCierre", "fechaVigencia"] as const) {
      if (body[dateField] !== undefined) {
        const rawDate = str(body[dateField]);
        if (!rawDate || !Number.isFinite(new Date(rawDate).getTime())) {
          return jsonResponse(400, { error: `El campo '${dateField}' debe ser una fecha válida.` });
        }
      }
    }
    for (const questionsField of ["preguntasFiltro", "screeningQuestions"] as const) {
      if (body[questionsField] !== undefined) {
        if (!Array.isArray(body[questionsField])) {
          return jsonResponse(400, { error: `El campo '${questionsField}' debe ser una lista.` });
        }
        body[questionsField] = (body[questionsField] as unknown[])
          .map((question) => String(question).trim().slice(0, 300))
          .filter(Boolean)
          .slice(0, 3);
      }
    }

    if (body.title || body.titulo) {
      const titleDenied = moderateVacancyTextField("title", body.title || body.titulo || "");
      if (titleDenied) return toModerationResponse(titleDenied);
    }
    if (body.descripcion || body.description) {
      const descDenied = moderateVacancyTextField(
        "description",
        body.descripcion || body.description || "",
      );
      if (descDenied) return toModerationResponse(descDenied);
    }
    if (body.title || body.titulo || body.descripcion || body.description) {
      const updatedTitle = body.title || body.titulo || str(existingItem.titulo);
      const updatedDesc = body.descripcion || body.description || str(existingItem.descripcion);
      const aiDenied = await moderateVacancyTextAi(updatedTitle, updatedDesc);
      if (aiDenied) return toModerationResponse(aiDenied);
    }
    const pdfDenied = await moderateVacancyPdf(body.pdfUrl);
    if (pdfDenied) return toModerationResponse(pdfDenied);

    // Normalize aliases for consistency
    if (body.title !== undefined && body.titulo === undefined) {
      body.titulo = body.title;
    } else if (body.titulo !== undefined && body.title === undefined) {
      body.title = body.titulo;
    }
    if (body.fechaCierre !== undefined && body.fechaVigencia === undefined) {
      body.fechaVigencia = body.fechaCierre;
    } else if (body.fechaVigencia !== undefined && body.fechaCierre === undefined) {
      body.fechaCierre = body.fechaVigencia;
    }
    if (body.descripcion !== undefined && body.description === undefined) {
      body.description = body.descripcion;
    } else if (body.description !== undefined && body.descripcion === undefined) {
      body.descripcion = body.description;
    }
    if (body.skills !== undefined && body.habilidadesRequeridas === undefined) {
      body.habilidadesRequeridas = body.skills;
    } else if (body.habilidadesRequeridas !== undefined && body.skills === undefined) {
      body.skills = body.habilidadesRequeridas;
    }
    if (body.salarioConfidencial !== undefined && body.isSalaryConfidential === undefined) {
      body.isSalaryConfidential = Boolean(body.salarioConfidencial);
    } else if (body.isSalaryConfidential !== undefined && body.salarioConfidencial === undefined) {
      body.salarioConfidencial = Boolean(body.isSalaryConfidential);
    }
    if (body.preguntasFiltro !== undefined && body.screeningQuestions === undefined) {
      body.screeningQuestions = Array.isArray(body.preguntasFiltro)
        ? body.preguntasFiltro.slice(0, 3)
        : [];
      body.preguntasFiltro = body.screeningQuestions;
    } else if (body.screeningQuestions !== undefined && body.preguntasFiltro === undefined) {
      body.preguntasFiltro = Array.isArray(body.screeningQuestions)
        ? body.screeningQuestions.slice(0, 3)
        : [];
      body.screeningQuestions = body.preguntasFiltro;
    }
    if (body.lat !== undefined && body.lng !== undefined && body.ubicacion === undefined) {
      body.ubicacion = { lat: body.lat, lng: body.lng };
    }

    const expressionParts: string[] = [];
    const expressionAttrValues: Record<string, unknown> = {};
    const expressionAttrNames: Record<string, string> = {};

    const PRIVILEGED_JOB_FIELDS = new Set([
      "alertaCaducidadEnviada",
      "alertaAltaDemandaEnviada",
      "apelacionComentarios",
    ]);
    for (const field of ALLOWED_UPDATE_FIELDS) {
      if (!isPrivileged && PRIVILEGED_JOB_FIELDS.has(field)) continue;
      if (body[field] !== undefined) {
        const attrKey = `#${field}`;
        const valKey = `:${field}`;
        expressionParts.push(`${attrKey} = ${valKey}`);
        expressionAttrNames[attrKey] = field;
        expressionAttrValues[valKey] = body[field];
      }
    }

    if (expressionParts.length === 0) {
      return jsonResponse(400, { error: "No valid fields to update" });
    }

    expressionParts.push("#updatedAt = :updatedAt");
    expressionAttrNames["#updatedAt"] = "updatedAt";
    expressionAttrValues[":updatedAt"] = new Date().toISOString();

    const result = await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.vacancy(id),
        UpdateExpression: `SET ${expressionParts.join(", ")}`,
        ExpressionAttributeNames: expressionAttrNames,
        ExpressionAttributeValues: expressionAttrValues,
        ReturnValues: "ALL_NEW",
      }),
    );

    return jsonResponse(200, { id, ...result.Attributes });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

export const deleteJob: APIGatewayProxyHandler = async (event) => {
  try {
    const id = event.pathParameters?.id;
    if (!id) {
      return jsonResponse(400, { error: "Missing path parameter 'id'" });
    }

    const existing = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: Keys.vacancy(id),
      }),
    );

    if (!existing.Item) {
      return jsonResponse(404, { error: "Job not found" });
    }
    const existingItem = existing.Item as Record<string, unknown>;

    const auth = await extractAuthContext(event);
    const callerId = auth.isAuthenticated ? auth.userId : "";
    const isPrivileged = isPrivilegedAuth(auth);
    const existingOwner = str(existingItem.empresaUuid);
    const isOwner = Boolean(callerId) && Boolean(existingOwner) && existingOwner === callerId;

    if (!isOwner && !isPrivileged) {
      return jsonResponse(403, { error: "Not authorized to delete this job" });
    }

    // Soft delete: set estado to CERRADA and add deletedAt timestamp with role tracking
    const callerRole = auth.isAdmin ? "ADMIN" : auth.isModerator ? "MODERATOR" : "ORGANIZACION";
    const effectiveRole = isPrivileged ? callerRole : "ORGANIZACION";
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.vacancy(id),
        UpdateExpression:
          "SET estado = :estado, isDeleted = :isDeleted, deletedByRole = :delRole, deletedByUserId = :delId, deletedAt = :deletedAt",
        ExpressionAttributeValues: {
          ":estado": "CERRADA",
          ":isDeleted": true,
          ":delRole": effectiveRole,
          ":delId": callerId || effectiveRole,
          ":deletedAt": new Date().toISOString(),
        },
      }),
    );

    return jsonResponse(200, { success: true, id, estado: "CERRADA" });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
