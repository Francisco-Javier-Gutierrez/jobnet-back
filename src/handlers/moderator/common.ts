import {
  GetCommand,
  PutCommand,
  UpdateCommand,
  QueryCommand,
  ScanCommand,
} from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../config/env";
import { getDocumentClient } from "../../infrastructure/aws/dynamo.client";
import { getSesClient } from "../../infrastructure/aws/ses.client";
import { buildCorsHeaders } from "../../shared/http/cors";
import { Keys, pk, Prefix } from "../../shared/db/keys";
import { newId } from "../../shared/ids";
import { logger } from "../../shared/logging";
import { sendPushToUser } from "../../utils/webPushService";
import { isPublicEmailDomain } from "../../utils/domainVerifier";
import { sendStyledJobNetEmail } from "../../utils/emailTemplate";
import {
  resolveWsEndpoint,
  WebSocketBroadcaster,
} from "../../modules/messaging/application/ws-broadcaster";

const env = getEnv();

export const isOffline = env.isOffline;

export const docClient = getDocumentClient();

export const sesClient = getSesClient();

export const tableName = env.dynamodbTable;

export const headers = buildCorsHeaders();

const log = logger.child({ module: "moderator.common" });
const wsBroadcaster = new WebSocketBroadcaster({ client: docClient, tableName });

export const getEndpoint = (event: unknown) => resolveWsEndpoint(event as never);

export const broadcastSupportEvent = async (
  targetKeys: string[],
  payload: unknown,
  event?: unknown,
  excludeUserId?: string,
) => {
  try {
    await wsBroadcaster.postToConnections(
      targetKeys,
      payload,
      { excludeUserId, cleanupConnectionMetadata: false },
      event as never,
    );
  } catch (err: unknown) {
    log.warn("broadcastSupportEvent failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
};

export const broadcastAppealResolved = async (
  companyId: string,
  status: string,
  event: unknown,
) => {
  const targetKeys: string[] = [
    Keys.user(companyId).PK,
    Keys.moderatorGroupPk(),
    pk(Prefix.ROLE, "ADMIN"),
  ];

  try {
    const companyProfile = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: Keys.profile(companyId),
      }),
    );
    const profile = (companyProfile.Item ?? {}) as Record<string, unknown>;
    const ownerSub = profile.sub || profile.cognitoSub;
    if (
      typeof ownerSub === "string" &&
      ownerSub &&
      ownerSub !== companyId &&
      !targetKeys.includes(Keys.user(ownerSub).PK)
    ) {
      targetKeys.push(Keys.user(ownerSub).PK);
    }
  } catch {
    // Non-critical
  }

  await wsBroadcaster.postToConnections(
    targetKeys,
    { type: "APPEAL_RESOLVED", appealCompanyId: companyId, status },
    { cleanupConnectionMetadata: false },
    event as never,
  );
};

export const getOrgAppealMessageCount = async (companyId: string): Promise<number> => {
  if (!companyId) return 0;
  try {
    const result = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
        ExpressionAttributeValues: {
          ":pk": `APPEAL_CHAT#${companyId}`,
          ":skPrefix": "MSG#",
        },
      }),
    );

    const items = result.Items || [];
    const orgMsgs = items.filter((m: any) => m.senderId === companyId);
    return orgMsgs.length;
  } catch (err) {
    console.error(`Error counting appeal messages for ${companyId}:`, err);
    return 0;
  }
};

export interface AuditLogParams {
  targetId: string;
  targetType: "ORGANIZACION" | "VACANTE" | "CANDIDATO" | "INCIDENTE" | "POST";
  action: string;
  reason: string;
  executorId?: string;
}

export async function saveAuditLog(params: AuditLogParams) {
  const auditId = newId();
  const now = new Date();
  const timestamp = now.toISOString();
  const fecha = timestamp.split("T")[0];
  const hora = now.toTimeString().split(" ")[0];

  const auditItem = {
    PK: `AUDIT#${auditId}`,
    SK: "METADATA",
    GSI1PK: "AUDIT_LOGS",
    GSI1SK: timestamp,
    auditId,
    targetId: params.targetId,
    targetType: params.targetType,
    action: params.action,
    reason: params.reason,
    executorId: params.executorId || "MODERATOR_SYSTEM",
    timestamp,
    fecha,
    hora,
  };

  await docClient.send(
    new PutCommand({
      TableName: tableName,
      Item: auditItem,
    }),
  );

  return auditItem;
}

export async function blockCorporateDomain(domain: string, reason: string, companyId?: string) {
  if (!domain || isPublicEmailDomain(domain)) {
    return; // Do not block public provider email domains
  }

  const cleanDomain = domain.toLowerCase().trim();
  const timestamp = new Date().toISOString();

  await docClient.send(
    new PutCommand({
      TableName: tableName,
      Item: {
        PK: `BLOCKED_DOMAIN#${cleanDomain}`,
        SK: "METADATA",
        GSI1PK: "BLOCKED_DOMAINS",
        GSI1SK: cleanDomain,
        domain: cleanDomain,
        blockedAt: timestamp,
        reason: reason || "Suspensión por prácticas fraudulentas o suplantación (RF-74)",
        companyId: companyId || "",
      },
    }),
  );

  // RF-73: Audit log entry
  await saveAuditLog({
    targetId: cleanDomain,
    targetType: "ORGANIZACION",
    action: "BLOQUEO_DOMINIO_CORPORATIVO_RF74",
    reason: `Bloqueo de dominio @${cleanDomain} por suspensión de organización ${companyId || ""}: ${reason}`,
    executorId: "MODERADOR",
  });
}

/**
 * Sincroniza atómicamente todas las incidencias abiertas vinculadas a una organización
 * cuando esta es sancionada, puesta en revisión o restituida.
 */
export async function syncCompanyIncidents(
  companyId: string,
  newStatus: "BLOQUEADO" | "RESUELTO" | "EVALUACION",
  resolutionNotes: string,
  operatorRole: string = "MODERATOR",
  operatorId?: string,
): Promise<number> {
  if (!companyId) return 0;
  let updatedCount = 0;
  try {
    const timestamp = new Date().toISOString();

    // 1. Escanear incidencias abiertas que apunten a la organización directamente
    const scanRes = await docClient.send(
      new ScanCommand({
        TableName: tableName,
        FilterExpression:
          "SK = :sk AND begins_with(PK, :prefix) AND (companyId = :cid OR targetId = :cid)",
        ExpressionAttributeValues: {
          ":sk": "METADATA",
          ":prefix": "INCIDENT#",
          ":cid": companyId,
        },
      }),
    );

    const items: any[] = scanRes.Items ? [...scanRes.Items] : [];

    // 2. Localizar vacantes de la empresa para capturar incidencias asociadas a sus publicaciones
    try {
      const vacRes = await docClient.send(
        new ScanCommand({
          TableName: tableName,
          FilterExpression: "SK = :sk AND companyId = :cid",
          ExpressionAttributeValues: {
            ":sk": "METADATA",
            ":cid": companyId,
          },
        }),
      );
      const jobIds = new Set(
        (vacRes.Items || [])
          .filter((v: any) => v.PK && (v.PK.startsWith("JOB#") || v.PK.startsWith("VACANCY#")))
          .map((v: any) => v.PK.replace("JOB#", "").replace("VACANCY#", "")),
      );

      if (jobIds.size > 0) {
        const vacIncScan = await docClient.send(
          new ScanCommand({
            TableName: tableName,
            FilterExpression: "SK = :sk AND begins_with(PK, :prefix)",
            ExpressionAttributeValues: {
              ":sk": "METADATA",
              ":prefix": "INCIDENT#",
            },
          }),
        );
        for (const inc of vacIncScan.Items || []) {
          if (inc.jobId && jobIds.has(inc.jobId) && !items.some((i) => i.PK === inc.PK)) {
            items.push(inc);
          }
        }
      }
    } catch (jobErr) {
      console.warn("Could not query company vacancy incidents for sync:", jobErr);
    }

    // 3. Actualizar cada incidencia abierta
    for (const item of items) {
      if (newStatus === "EVALUACION" && item.estatus !== "PENDIENTE") {
        continue;
      }
      if (item.estatus === newStatus) {
        continue;
      }
      if (
        (newStatus === "BLOQUEADO" || newStatus === "RESUELTO") &&
        (item.estatus === "BLOQUEADO" || item.estatus === "RESUELTO")
      ) {
        continue;
      }

      const auditState = newStatus === "EVALUACION" ? "AUDIT_ACTIVE" : "AUDIT_CONCLUDED";
      const supervisionStatus = newStatus === "EVALUACION" ? "UNDER_AUDIT" : "CONCLUDED";

      await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: {
            PK: item.PK,
            SK: "METADATA",
          },
          UpdateExpression:
            "SET estatus = :status, resolvedByRole = :oprRole, resolvedByUserId = :oprId, resolutionNotes = :notes, fechaActualizacion = :updated, auditState = :as, supervisionStatus = :ss",
          ExpressionAttributeValues: {
            ":status": newStatus,
            ":oprRole": operatorRole,
            ":oprId": operatorId || operatorRole,
            ":notes": resolutionNotes,
            ":updated": timestamp,
            ":as": auditState,
            ":ss": supervisionStatus,
          },
        }),
      );
      updatedCount++;
    }
  } catch (err) {
    console.error(`Error in syncCompanyIncidents for company ${companyId}:`, err);
  }
  return updatedCount;
}

export async function executeOrgSuspensionInitiation(
  companyId: string,
  reason: string,
  graceDays: number = 4,
  callerRole: string = "MODERATOR",
  callerId?: string,
) {
  const safeGraceDays =
    typeof graceDays === "number" && Number.isFinite(graceDays)
      ? Math.min(Math.max(Math.floor(graceDays), 1), 30)
      : 4;
  const now = new Date();
  const gracePeriodEnd = new Date(
    now.getTime() + safeGraceDays * 24 * 60 * 60 * 1000,
  ).toISOString();
  const ttlSeconds = Math.floor(now.getTime() / 1000) + safeGraceDays * 24 * 60 * 60;
  const timestamp = now.toISOString();

  // 1. Marcar empresa en estado "En revisión"
  await docClient.send(
    new UpdateCommand({
      TableName: tableName,
      Key: { PK: `USER#${companyId}`, SK: "PROFILE" },
      UpdateExpression:
        "SET estatus = :st, estadoCuenta = :ec, suspensionReason = :sr, suspensionGracePeriodEnd = :spe, suspensionStatus = :ss, suspendedByRole = :sbr, suspendedByUserId = :sbu, updatedAt = :u, GSI1PK = :gsiPk, GSI1SK = :gsiSk",
      ExpressionAttributeValues: {
        ":st": "En revisión",
        ":ec": "REVISION",
        ":sr": reason,
        ":sbr": callerRole,
        ":sbu": callerId || callerRole,
        ":gsiPk": "PROFILE",
        ":gsiSk": "ROLE#ORGANIZACION#STATUS#REVISION",
        ":spe": gracePeriodEnd,
        ":ss": "IN_REVIEW",
        ":u": timestamp,
      },
    }),
  );

  // 2. Crear registro de periodo de gracia con TTL en DynamoDB STD
  await docClient.send(
    new PutCommand({
      TableName: tableName,
      Item: {
        PK: `SUSPENSION#${companyId}`,
        SK: "GRACE_PERIOD",
        companyId,
        reason,
        status: "IN_REVIEW",
        initiatedByRole: callerRole,
        initiatedByUserId: callerId || callerRole,
        createdAt: timestamp,
        gracePeriodEnd,
        ttl: ttlSeconds,
      },
    }),
  );

  // 3. Crear mensaje inicial de Administración en el Chat de Apelación
  const initialMsgId = newId();
  await docClient.send(
    new PutCommand({
      TableName: tableName,
      Item: {
        PK: `APPEAL_CHAT#${companyId}`,
        SK: `MSG#${timestamp}#${initialMsgId}`,
        companyId,
        senderId: "ADMIN",
        text: `[NOTIFICACIÓN OFICIAL DE ADMINISTRACIÓN] Se ha iniciado un proceso de revisión de cuenta por la siguiente infracción: "${reason}". Dispone de ${safeGraceDays} días de gracia para presentar su justificación o evidencia.`,
        createdAt: timestamp,
        isSystemNotice: true,
      },
    }),
  );

  // 4. Crear notificación oficial con botón de apelar para la empresa
  const notifId = newId();
  await docClient.send(
    new PutCommand({
      TableName: tableName,
      Item: {
        PK: `USER#${companyId}`,
        SK: `NOTIFICATION#${timestamp}#${notifId}`,
        id: notifId,
        type: "SUSPENSION_NOTICE",
        title: "Notificación Oficial de Infracción y Proceso de Suspensión",
        message: `Su cuenta ha entrado en estado de Revisión debido a: ${reason}. Dispone de un periodo de gracia hasta el ${new Date(
          gracePeriodEnd,
        ).toLocaleDateString()} para apelar la decisión a través del chat directo de soporte.`,
        reason,
        gracePeriodEnd,
        createdAt: timestamp,
        read: false,
        actionRequired: true,
        actionType: "APPEAL_SUSPENSION",
        companyId,
        url: "/notifications",
      },
    }),
  );

  // Disparar Web Push
  sendPushToUser(companyId, {
    title: "Aviso Oficial de Infracción y Revisión ⚠️",
    body: `Su cuenta ha entrado en estado de Revisión debido a: ${reason}. Dispone de un periodo de gracia para apelar.`,
    url: "/notifications",
    data: { type: "SUSPENSION_NOTICE", companyId },
  }).catch((err) => console.error("Error sending push for suspension process:", err));

  // 5. Enviar correo electrónico oficial por SES (Fase 1)
  await sendEmailToCompany(
    companyId,
    "ALERTA DE SEGURIDAD: Notificación Oficial de Infracción y Proceso de Suspensión",
    `Su cuenta en la plataforma JobNet ha entrado en estado de Revisión debido a reportes o infracciones detectadas:\n\nMotivo: ${reason}\n\nSe ha iniciado un periodo de gracia hasta el ${new Date(
      gracePeriodEnd,
    ).toLocaleDateString()}. Puede ingresar a su panel corporativo y acceder a la sección de Apelaciones para comunicarse en tiempo real por chat con el equipo de moderación.`,
  );

  // 6. Auditoría
  await saveAuditLog({
    targetId: companyId,
    targetType: "ORGANIZACION",
    action: "INICIO_PROCESO_SUSPENSION",
    reason: `Motivo: ${reason}. Días de gracia: ${safeGraceDays}. Expiración: ${gracePeriodEnd}. Iniciado por: ${callerRole}`,
    executorId: callerId || callerRole,
  });

  // 7. Sincronizar atómicamente incidencias abiertas de la organización a estado EVALUACION
  await syncCompanyIncidents(
    companyId,
    "EVALUACION",
    `Proceso de suspensión preventiva iniciado: ${reason}`,
    callerRole,
    callerId,
  );

  return { gracePeriodEnd, timestamp };
}

export async function sendEmailToCompany(companyId: string, subject: string, bodyText: string) {
  try {
    const companyProfile = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: {
          PK: `USER#${companyId}`,
          SK: "PROFILE",
        },
      }),
    );

    const companyEmail = companyProfile.Item?.email;
    const companyName =
      companyProfile.Item?.nombreComercial ||
      companyProfile.Item?.nombre ||
      companyProfile.Item?.razonSocial ||
      "Organización";

    if (companyEmail && companyEmail.includes("@")) {
      const isSecurityAlert =
        subject.toUpperCase().includes("ALERTA") ||
        subject.toUpperCase().includes("SUSPENSIÓN") ||
        subject.toUpperCase().includes("SUSPENSION") ||
        subject.toUpperCase().includes("INFRACCIÓN");

      const badgeText = isSecurityAlert ? "Aviso de Seguridad ⚠️" : "Notificación Oficial";
      const badgeType = isSecurityAlert ? "danger" : "info";

      const paragraphs = bodyText
        .split("\n\n")
        .map((p) => p.replace(/\n/g, "<br>"))
        .filter(Boolean);

      await sendStyledJobNetEmail({
        to: companyEmail,
        subject: `${subject} (${companyName})`,
        source: env.sesFromEmail,
        client: sesClient,
        templateOptions: {
          title: subject,
          badgeText,
          badgeType,
          recipientName: companyName,
          paragraphs: paragraphs.length > 0 ? paragraphs : [bodyText],
          cta: {
            text: "Ir a Panel Corporativo",
            url: `${env.appBaseUrl.replace(/\/$/, "")}/notifications`,
          },
          secondaryNotice:
            "Si consideras que esta notificación requiere aclaración adicional, puedes comunicarte a través de los canales oficiales de soporte y apelaciones de JobNet.",
        },
      }).catch((err) => console.error(`Error sending SES email to ${companyEmail}:`, err));
    }
  } catch (err) {
    console.error(`Error fetching company profile for SES email (${companyId}):`, err);
  }
}

export interface ChatIncidentParties {
  jobId: string;
  candidateId: string;
  companyId: string;
  jobTitle: string;
  companyName: string;
  candidateName: string;
  companyEmail: string;
  candidateEmail: string;
}

export async function resolveChatIncidentParties(incident: any): Promise<ChatIncidentParties> {
  let jobId = incident.jobId || "";
  let candidateId = incident.candidateId || "";
  let companyId = incident.companyId || "";
  let jobTitle = incident.jobTitle || incident.targetTitle || "Vacante";
  let companyName = incident.companyName || "Organización";
  const candidateName = incident.candidateName || incident.reporter || "Candidato";

  if (
    incident.targetId &&
    typeof incident.targetId === "string" &&
    incident.targetId.includes("#")
  ) {
    const parts = incident.targetId.split("#");
    if (!jobId && parts[0]) jobId = parts[0];
    if (!candidateId && parts[1]) candidateId = parts[1];
  }

  // Retrieve vacancy details if jobId is available and key fields are missing
  const needsVacancy =
    (!companyId || !jobTitle || jobTitle === "Vacante" || companyName === "Organización") && jobId;
  if (needsVacancy) {
    try {
      const vacRes = await docClient.send(
        new GetCommand({
          TableName: tableName,
          Key: { PK: `VACANCY#${jobId}`, SK: "METADATA" },
        }),
      );
      if (vacRes.Item) {
        if (!companyId) companyId = vacRes.Item.empresaUuid || vacRes.Item.companyId || "";
        if (!companyName || companyName === "Organización") {
          companyName =
            vacRes.Item.company ||
            vacRes.Item.empresaNombre ||
            vacRes.Item.nombreEmpresa ||
            "Organización";
        }
        if (!jobTitle || jobTitle === "Vacante") {
          jobTitle = vacRes.Item.titulo || vacRes.Item.title || "Vacante";
        }
      }
    } catch (e) {
      console.warn("Could not query vacancy in resolveChatIncidentParties:", e);
    }
  }

  // Deduce candidateId if missing
  if (!candidateId && incident.reporterId && incident.reporterId !== companyId) {
    candidateId = incident.reporterId;
  }
  // Deduce companyId if missing
  if (!companyId && incident.reporterId && incident.reporterId !== candidateId) {
    companyId = incident.reporterId;
  }

  // Never fabricate parties: an unresolved incident must fail explicitly instead of
  // sanctioning/notifying hard-coded fixture users.
  if (!companyId || !candidateId) {
    throw new Error(
      "No se pudieron resolver las partes de la conversación del incidente (companyId/candidateId)",
    );
  }

  return {
    jobId,
    candidateId,
    companyId,
    jobTitle,
    companyName,
    candidateName,
    companyEmail: "",
    candidateEmail: "",
  };
}
