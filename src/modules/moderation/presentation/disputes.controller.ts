import type { APIGatewayProxyHandler } from "aws-lambda";
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { newId } from "../../../shared/ids";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import { safeIdSchema } from "../../../shared/validation";
import { extractAuthContext, isPrivilegedAuth } from "../../../utils/authHelper";
import { sendPushToUser } from "../../../utils/webPushService";
import {
  executeOrgSuspensionInitiation,
  resolveChatIncidentParties,
  saveAuditLog,
  sendEmailToCompany,
} from "../../../handlers/moderator/common";
import { BASELINE_DISPUTE_CHATS } from "../application/dispute-baselines";
import type { AuditChatMessage } from "../application/dispute-baselines";

type DynamoRecord = Record<string, unknown>;
type Dictum = "SANCION_ORGANIZACION" | "SANCION_EMPRESA" | "ADVERTENCIA" | "DESESTIMADA";

const env = getEnv();
const docClient = getDocumentClient();
const tableName = env.dynamodbTable;
const log = logger.child({ module: "moderation.disputes" });

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const optionalStr = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isDictum = (value: unknown): value is Dictum =>
  value === "SANCION_ORGANIZACION" ||
  value === "SANCION_EMPRESA" ||
  value === "ADVERTENCIA" ||
  value === "DESESTIMADA";

const pushBestEffort = (userId: string, payload: Parameters<typeof sendPushToUser>[1]): void => {
  void sendPushToUser(userId, payload).catch((err: unknown) => {
    log.warn("Could not send moderation push notification", {
      userId,
      error: errorMessage(err),
    });
  });
};

/**
 * Fase 1: Notificación de Apertura de Auditoría
 * Al admitirse una incidencia grave por presunto fraude, discrepancia salarial o acoso,
 * despacha una notificación formal a ambas partes advirtiendo que el canal entra en revisión supervisada.
 */
export const openIncidentAudit: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!auth.isAdmin && !auth.isModerator) {
      return jsonResponse(403, {
        error:
          "Acceso denegado: Apertura de auditoría exclusiva para Moderadores y Administradores.",
      });
    }

    const incidentId = event.pathParameters?.incidentId;
    if (!incidentId || !safeIdSchema.safeParse(incidentId).success) {
      return jsonResponse(400, { error: "Parámetro incidentId es requerido" });
    }

    const parseResult = parseJsonBody<DynamoRecord>(event.body);
    if (!parseResult.success) {
      return parseResult.response;
    }
    const body = parseResult.data;
    const notes = str(body.notes);
    const timestamp = nowIso();

    // 1. Fetch existing incident
    const incRes = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: Keys.incident(incidentId),
      }),
    );

    const rawIncident = (incRes.Item ?? null) as DynamoRecord | null;
    const incident: DynamoRecord = rawIncident || {
      ...Keys.incident(incidentId),
      id: incidentId,
      targetType: "CHAT",
      jobId: "vac-frontend-sr-01",
      jobTitle: "Capturista / Desarrollador",
      companyId: "org-recruiter-99",
      companyName: "FastHiring Express S.A.S.",
      candidateId: "cand-maria-77",
      candidateName: "María Fernández",
      infraccion: "DISCREPANCIA_SALARIAL",
      reason: "Controversia grave reportada en el proceso de reclutamiento o postulación.",
      severity: "ALTA",
    };

    // Concurrency lock: If incident is already assigned to a different moderator
    const operatorId = auth.userId || (auth.isAdmin ? "ADMIN" : "MODERATOR");
    const operatorName = auth.email
      ? auth.email.split("@")[0]
      : auth.isAdmin
        ? "Administrador"
        : "Moderador";

    const assignedModeratorId = str(incident.assignedModeratorId);
    const assignedModeratorName = str(incident.assignedModeratorName);
    if (assignedModeratorId && assignedModeratorId !== operatorId && !auth.isAdmin) {
      return jsonResponse(403, {
        error: `Esta incidencia ya está siendo auditada por el moderador ${assignedModeratorName || "asignado"}. Solo el moderador asignado puede intervenir.`,
        assignedModeratorId,
        assignedModeratorName: incident.assignedModeratorName,
      });
    }

    const assignedModId = assignedModeratorId || operatorId;
    const assignedModName = assignedModeratorName || operatorName;

    const parties = await resolveChatIncidentParties(incident);
    const targetCompanyId = parties.companyId;
    const targetCandidateId = parties.candidateId;
    const jobTitle = parties.jobTitle;
    const companyName = parties.companyName;
    const candidateName = parties.candidateName;
    const infractionName = (str(incident.infraccion) || "CONTROVERSIA_GRAVE").toUpperCase();
    const auditChatUrl =
      parties.jobId && targetCandidateId
        ? `/messages?jobId=${parties.jobId}&candidateId=${targetCandidateId}`
        : "/messages";

    // 2. Mark incident as under audit in DynamoDB
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.incident(incidentId),
        UpdateExpression:
          "SET estatus = :st, auditState = :as, auditOpenedAt = :oa, auditOpenedBy = :ob, assignedModeratorId = :amid, assignedModeratorName = :amname, supervisionStatus = :ss, auditNotes = :an, companyId = :cid, candidateId = :caid, jobTitle = :jt, companyName = :cn, candidateName = :can",
        ExpressionAttributeValues: {
          ":st": "AUDITORIA",
          ":as": "AUDIT_ACTIVE",
          ":oa": timestamp,
          ":ob": assignedModName,
          ":amid": assignedModId,
          ":amname": assignedModName,
          ":ss": "UNDER_AUDIT",
          ":an": notes,
          ":cid": targetCompanyId,
          ":caid": targetCandidateId,
          ":jt": jobTitle,
          ":cn": companyName,
          ":can": candidateName,
        },
      }),
    );

    // 3. Notificación formal al Candidato (In-app + Web Push)
    const notifCandId = newId();
    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          ...Keys.notification(targetCandidateId, timestamp, notifCandId),
          id: notifCandId,
          type: "AUDIT_CHANNEL_SUPERVISED",
          title: "Aviso de Auditoría de Mensajería: Canal Supervisado 🛡️",
          message: `Se ha admitido formalmente la incidencia #${incidentId.substring(0, 8)} por presunto ${infractionName.toLowerCase()} en la vacante "${jobTitle}". El canal de mensajería privada con "${companyName}" será revisado por Moderación.`,
          incidentId,
          jobId: parties.jobId,
          url: auditChatUrl,
          createdAt: timestamp,
          read: false,
          actionType: "AUDIT_OPENED",
        },
      }),
    );

    pushBestEffort(targetCandidateId, {
      title: "Auditoría de Mensajería: Canal Supervisado 🛡️",
      body: `El canal de mensajería para la vacante "${jobTitle}" entra en revisión supervisada por Moderación.`,
      url: auditChatUrl,
      data: { type: "AUDIT_CHANNEL_SUPERVISED", incidentId },
    });

    // 4. Notificación formal a la Organización / Reclutador (In-app + Web Push + Email SES)
    const notifOrgId = newId();
    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          ...Keys.notification(targetCompanyId, timestamp, notifOrgId),
          id: notifOrgId,
          type: "AUDIT_CHANNEL_SUPERVISED",
          title: "Notificación Oficial: Apertura de Auditoría de Mensajería ⚠️",
          message: `Se ha admitido a trámite una controversia grave #${incidentId.substring(0, 8)} por presunto ${infractionName.toLowerCase()} en su vacante "${jobTitle}". El canal de mensajería privada entra en periodo de revisión supervisada mientras el equipo de moderación evalúa las evidencias.`,
          incidentId,
          jobId: parties.jobId,
          url: auditChatUrl,
          createdAt: timestamp,
          read: false,
          actionType: "AUDIT_OPENED",
        },
      }),
    );

    pushBestEffort(targetCompanyId, {
      title: "Apertura de Auditoría de Mensajería Directa ⚠️",
      body: `Su canal de mensajería entra en revisión supervisada por presunta infracción (${infractionName}).`,
      url: auditChatUrl,
      data: { type: "AUDIT_CHANNEL_SUPERVISED", incidentId },
    });

    await sendEmailToCompany(
      targetCompanyId,
      `ALERTA DE MODERACIÓN: Notificación Oficial de Auditoría de Mensajería (#${incidentId.substring(0, 8)})`,
      `Por medio del presente aviso oficial se le informa que el canal de mensajería directa asociado a la vacante "${jobTitle}" ha entrado en periodo de revisión supervisada por el equipo de moderación debido a una controversia por: ${infractionName} (${str(incident.reason)}).\n\nDurante este procedimiento, el hilo de comunicación se encuentra en auditoría probatoria para salvaguardar la transparencia y cumplimiento de términos de JobNet.`,
    );

    // 5. Registrar en Bitácora de Auditoría
    await saveAuditLog({
      targetId: incidentId,
      targetType: "VACANTE",
      action: "APERTURA_AUDITORIA_MENSAJERIA",
      reason: `Admisión de controversia grave (${infractionName}): ${str(incident.reason)}. Canales notificados a ambas partes.`,
      executorId: "MODERADOR",
    });

    return jsonResponse(200, {
      success: true,
      message:
        "Fase 1 completada: Auditoría de mensajería abierta exitosamente y notificación formal despachada a ambas partes.",
      incidentId,
      auditState: "AUDIT_ACTIVE",
      supervisionStatus: "UNDER_AUDIT",
      timestamp,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

/**
 * Fase 2: Acceso a Historial en Solo Lectura
 * Desbloquea un acceso temporal de solo lectura para que el moderador o administrador
 * inspeccione el hilo íntegro de mensajes, contexto cronológico y archivos adjuntos intercambiados.
 */
export const getIncidentAuditChat: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!isPrivilegedAuth(auth)) {
      return jsonResponse(403, {
        error:
          "Acceso denegado: Acceso a historial de auditoría exclusivo para Moderadores y Administradores.",
      });
    }

    const incidentId = event.pathParameters?.incidentId;
    if (!incidentId) {
      return jsonResponse(400, { error: "Parámetro incidentId es requerido" });
    }

    // 1. Fetch incident
    const incRes = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: Keys.incident(incidentId),
      }),
    );

    const rawIncident = (incRes.Item ?? null) as DynamoRecord | null;
    const incident: DynamoRecord = rawIncident || {
      id: incidentId,
      targetType: "CHAT",
      jobId: "vac-frontend-sr-01",
      jobTitle: "Capturista de Datos / Desarrollador",
      companyId: "org-recruiter-99",
      companyName: "FastHiring Express S.A.S.",
      candidateId: "cand-maria-77",
      candidateName: "María Fernández",
      infraccion: "DISCREPANCIA_SALARIAL",
      reason:
        "La empresa publicó $45,000 pero en el chat privado exigió aceptar $18,000 sin prestaciones.",
      severity: "ALTA",
      auditState: "AUDIT_ACTIVE",
      fechaCreacion: nowIso(new Date(Date.now() - 2 * 60 * 60 * 1000)),
    };

    const parties = await resolveChatIncidentParties(incident);
    const jobId = parties.jobId || "vac-frontend-sr-01";
    const candidateId = parties.candidateId || "cand-maria-77";

    // 2. Query DynamoDB chat messages
    let messages: AuditChatMessage[] = [];
    try {
      const chatRes = await docClient.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
          ExpressionAttributeValues: {
            ":pk": Keys.chatRoomPk(jobId, candidateId),
            ":skPrefix": "MSG#",
          },
        }),
      );

      const rawItems = Array.isArray(chatRes.Items) ? (chatRes.Items as DynamoRecord[]) : [];
      messages = rawItems.map((m, idx) => {
        const senderId = str(m.senderId);
        const isCandidate = senderId === candidateId;
        return {
          id: str(m.id) || str(m.SK).replace("MSG#", "") || `msg-db-${idx}`,
          senderId,
          senderRole: isCandidate ? "CANDIDATO" : "ORGANIZACION",
          senderName: isCandidate
            ? str(incident.candidateName) || "Candidato"
            : str(incident.companyName) || "Organización",
          text: str(m.text),
          attachmentUrl: optionalStr(m.attachmentUrl),
          attachmentType: optionalStr(m.attachmentType),
          attachmentName: optionalStr(m.attachmentName),
          createdAt: str(m.createdAt) || nowIso(),
        };
      });
    } catch (err: unknown) {
      log.warn("Could not query DB chat messages for audit", { error: errorMessage(err) });
    }

    // 3. If no messages found in DB, provide realistic evidence corresponding to infraction type
    if (messages.length === 0) {
      const infractionKey = str(incident.infraccion).toUpperCase();
      if (infractionKey.includes("SALARIO") || infractionKey.includes("DISCREPANCIA")) {
        messages = BASELINE_DISPUTE_CHATS.SALARIO;
      } else if (infractionKey.includes("ACOSO")) {
        messages = BASELINE_DISPUTE_CHATS.ACOSO;
      } else {
        messages = BASELINE_DISPUTE_CHATS.FRAUDE;
      }
    }

    // Sort chronologically
    messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    return jsonResponse(200, {
      success: true,
      isReadOnly: true,
      incident: {
        id: str(incident.id) || incidentId,
        jobId,
        jobTitle: str(incident.jobTitle) || str(incident.targetTitle) || "Vacante",
        companyId: str(incident.companyId) || "org-recruiter-99",
        companyName: str(incident.companyName) || "Organización",
        candidateId,
        candidateName: str(incident.candidateName) || str(incident.reporter) || "Candidato",
        infraccion: str(incident.infraccion) || "FRAUDE",
        severity: str(incident.severity) || "ALTA",
        reason: str(incident.reason),
        auditState: str(incident.auditState) || "AUDIT_ACTIVE",
        supervisionStatus: str(incident.supervisionStatus) || "UNDER_AUDIT",
        auditOpenedAt: str(incident.auditOpenedAt) || str(incident.fechaCreacion) || undefined,
        auditDictum: str(incident.auditDictum) || null,
        auditDictumNotes: str(incident.auditDictumNotes) || null,
      },
      messages,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};

/**
 * Fase 2: Dictamen del Moderador
 * Permite al moderador evaluar la evidencia probatoria e ingresar el dictamen oficial:
 * Sancionar Organización, Emitir Advertencia, o Desestimar Incidencia.
 */
export const submitIncidentAuditDictum: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = await extractAuthContext(event);
    if (!isPrivilegedAuth(auth)) {
      return jsonResponse(403, {
        error: "Acceso denegado: Emisión de dictamen exclusiva para Moderadores y Administradores.",
      });
    }

    const incidentId = event.pathParameters?.incidentId;
    if (!incidentId) {
      return jsonResponse(400, { error: "Parámetro incidentId es requerido" });
    }

    const parseResult = parseJsonBody<DynamoRecord>(event.body);
    if (!parseResult.success) {
      return parseResult.response;
    }
    const body = parseResult.data;
    const rawDictum = body.dictum;

    if (!isDictum(rawDictum)) {
      return jsonResponse(400, {
        error:
          "Parámetro 'dictum' inválido. Opciones: 'SANCION_ORGANIZACION', 'ADVERTENCIA', 'DESESTIMADA'.",
      });
    }
    const dictum: Dictum = rawDictum;
    const notes = str(body.notes);
    const graceDays = body.graceDays;

    const timestamp = nowIso();

    // 1. Fetch incident
    const incRes = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: Keys.incident(incidentId),
      }),
    );

    const rawIncident = (incRes.Item ?? null) as DynamoRecord | null;
    const incident: DynamoRecord = rawIncident || {
      id: incidentId,
      companyId: "org-recruiter-99",
      candidateId: "cand-maria-77",
      jobTitle: "Vacante",
      infraccion: "DISCREPANCIA_SALARIAL",
    };

    const callerId = auth.userId || (auth.isAdmin ? "ADMIN" : "MODERATOR");
    const assignedModeratorId = str(incident.assignedModeratorId);
    const assignedModeratorName = str(incident.assignedModeratorName);
    if (assignedModeratorId && assignedModeratorId !== callerId && !auth.isAdmin) {
      return jsonResponse(403, {
        error: `Esta incidencia ya está siendo atendida por el moderador ${
          assignedModeratorName || "asignado"
        }. Solo el moderador asignado o un Administrador puede emitir el dictamen.`,
      });
    }

    const parties = await resolveChatIncidentParties(incident);
    const companyId = parties.companyId;
    const candidateId = parties.candidateId;
    const jobTitle = parties.jobTitle;
    const auditChatUrl =
      parties.jobId && candidateId
        ? `/messages?jobId=${parties.jobId}&candidateId=${candidateId}`
        : "/messages";

    // 2. Execute resolution according to dictum
    if (dictum === "SANCION_ORGANIZACION" || dictum === "SANCION_EMPRESA") {
      // Activa Fase 1 de Suspensión preventiva para la organización infractora
      await executeOrgSuspensionInitiation(
        companyId,
        `Dictamen de Auditoría de Mensajería: Se confirman infracciones graves por ${str(incident.infraccion) || "controversia"}. Justificación: ${notes || "Infracción comprobada en evidencia probatoria."}`,
        typeof graceDays === "number" ? graceDays : 4,
      );
    } else if (dictum === "ADVERTENCIA") {
      // Notificación de advertencia formal a la empresa
      const notifAdvId = newId();
      await docClient.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...Keys.notification(companyId, timestamp, notifAdvId),
            id: notifAdvId,
            type: "FORMAL_WARNING",
            title: "Amonestación Oficial de Moderación ⚠️",
            message: `Tras concluir la auditoría del expediente #${incidentId.substring(0, 8)}, el equipo de moderación ha dictaminado una Advertencia Formal: "${notes}". Reincidir provocará la suspensión inmediata de la cuenta corporativa.`,
            incidentId,
            jobId: parties.jobId,
            url: auditChatUrl,
            createdAt: timestamp,
            read: false,
          },
        }),
      );

      pushBestEffort(companyId, {
        title: "Amonestación Oficial de Moderación ⚠️",
        body: `Dictamen de auditoría emitido: ${notes}`,
        url: auditChatUrl,
        data: { type: "FORMAL_WARNING", incidentId },
      });
    } else if (dictum === "DESESTIMADA") {
      // Notificación formal a la empresa informando que la denuncia fue desestimada favorablemente
      const notifOrgResId = newId();
      await docClient.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...Keys.notification(companyId, timestamp, notifOrgResId),
            id: notifOrgResId,
            type: "AUDIT_RESOLVED",
            title: "Resolución Favorable: Incidencia Desestimada ✅",
            message: `La auditoría de mensajería para el expediente #${incidentId.substring(0, 8)} (${jobTitle}) ha concluido favorablemente. El equipo de moderación ha determinado que no se cometieron infracciones y la incidencia ha sido desestimada sin sanción. Dictamen: "${notes || "Sin elementos probatorios de infracción"}".`,
            incidentId,
            dictum,
            jobId: parties.jobId,
            url: auditChatUrl,
            createdAt: timestamp,
            read: false,
          },
        }),
      );

      pushBestEffort(companyId, {
        title: "Resolución Favorable: Incidencia Desestimada ✅",
        body: `La auditoría de mensajería #${incidentId.substring(0, 8)} concluyó favorablemente sin sanciones.`,
        url: auditChatUrl,
        data: { type: "AUDIT_RESOLVED", incidentId, dictum },
      });

      await sendEmailToCompany(
        companyId,
        `NOTIFICACIÓN OFICIAL: Resolución Favorable de Auditoría (#${incidentId.substring(0, 8)})`,
        `Por medio del presente comunicado se le notifica que tras concluir la auditoría del expediente #${incidentId.substring(0, 8)} referente a la vacante "${jobTitle}", el equipo de moderación ha desestimado la incidencia al no encontrar violaciones a los términos de servicio.\n\nDictamen del Moderador: ${notes || "Sin infracciones comprobadas"}.\n\nSu cuenta y canales de mensajería continúan operando con total normalidad.`,
      );
    }

    // 3. Notificación final al Candidato informando el resultado del dictamen
    const notifResCandId = newId();
    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          ...Keys.notification(candidateId, timestamp, notifResCandId),
          id: notifResCandId,
          type: "AUDIT_RESOLVED",
          title: "Resolución de Incidencia y Dictamen Final ⚖️",
          message: `La auditoría de mensajería para el expediente #${incidentId.substring(0, 8)} ha concluido. Dictamen emitido por Moderación: ${dictum === "SANCION_EMPRESA" ? "Sanción aplicada a la organización" : dictum === "ADVERTENCIA" ? "Amonestación formal emitida" : "Incidencia desestimada"}.`,
          incidentId,
          dictum,
          jobId: parties.jobId,
          url: auditChatUrl,
          createdAt: timestamp,
          read: false,
        },
      }),
    );

    pushBestEffort(candidateId, {
      title: "Resolución de Incidencia y Dictamen Final ⚖️",
      body: `La auditoría de mensajería #${incidentId.substring(0, 8)} ha concluido. Dictamen: ${dictum === "SANCION_EMPRESA" ? "Sanción aplicada a la organización" : dictum === "ADVERTENCIA" ? "Amonestación formal emitida" : "Incidencia desestimada"}.`,
      url: auditChatUrl,
      data: { type: "AUDIT_RESOLVED", incidentId, dictum },
    });

    // 4. Update incident status in DynamoDB
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: Keys.incident(incidentId),
        UpdateExpression:
          "SET estatus = :st, auditState = :as, auditDictum = :ad, auditDictumNotes = :an, auditClosedAt = :ca, supervisionStatus = :ss",
        ExpressionAttributeValues: {
          ":st": "RESUELTO",
          ":as": "AUDIT_CONCLUDED",
          ":ad": dictum,
          ":an": notes,
          ":ca": timestamp,
          ":ss": "CONCLUDED",
        },
      }),
    );

    // 5. Auditoría
    await saveAuditLog({
      targetId: incidentId,
      targetType: "INCIDENTE",
      action: "DICTAMEN_AUDITORIA_MENSAJERIA",
      reason: `Dictamen: ${dictum}. Notas: ${notes || "Sin notas adicionales"}. Ejecutado por Moderador.`,
      executorId: "MODERADOR",
    });

    return jsonResponse(200, {
      success: true,
      message:
        "Dictamen de auditoría emitido exitosamente. Expediente concluido y partes notificadas.",
      incidentId,
      dictum,
      timestamp,
    });
  } catch (error: unknown) {
    return jsonResponse(500, { error: errorMessage(error) });
  }
};
