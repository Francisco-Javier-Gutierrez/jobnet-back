import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import type { PostConfirmationTriggerEvent } from "aws-lambda";
import { getOptionalDynamoDbTable } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { logger } from "../../../shared/logging";
import { nowIso } from "../../../shared/time";
import { isBlockedFraudDomain, isCorporateEmailDomain } from "../../../utils/domainVerifier";

type DynamoRecord = Record<string, unknown>;

const log = logger.child({ module: "identity.register-user" });
const docClient = getDocumentClient();
const str = (value: unknown): string => (typeof value === "string" ? value : "");

const resolveTipoUsuario = (
  normalizedRole: string,
  isAspirant: boolean,
  isGoogleFederated: boolean,
): string => {
  if (
    isGoogleFederated &&
    (!normalizedRole || normalizedRole === "candidate" || normalizedRole === "candidato")
  ) {
    return "CANDIDATO";
  }
  if (isAspirant) return "PENDIENTE";
  // Privileged roles are never granted from self-registration metadata or
  // client-writable Cognito attributes. They must be assigned by an admin.
  if (
    normalizedRole === "company" ||
    normalizedRole === "empresa" ||
    normalizedRole === "organization" ||
    normalizedRole === "organizacion"
  ) {
    return "ORGANIZACION";
  }
  if (normalizedRole === "candidate" || normalizedRole === "candidato") return "CANDIDATO";
  return "PENDIENTE";
};

/** Builds the canonical profile item for a newly confirmed Cognito user (pure decision logic). */
export function buildRegisteredUserItem(event: PostConfirmationTriggerEvent): DynamoRecord {
  const userAttributes = event.request.userAttributes;
  const email = str(userAttributes.email);
  const sub = str(userAttributes.sub);
  const clientMetadata = event.request.clientMetadata;
  const rawRole =
    str(clientMetadata?.tipoUsuario) ||
    str(clientMetadata?.role) ||
    str(userAttributes["custom:tipoUsuario"]) ||
    str(userAttributes["custom:role"]);
  const normalizedRole = rawRole.toLowerCase().trim();
  const solicitudRol =
    str(clientMetadata?.solicitudRol) ||
    (normalizedRole.includes("mod") && normalizedRole !== "moderator"
      ? "MODERATOR"
      : normalizedRole.includes("admin") && normalizedRole !== "admin"
        ? "ADMIN"
        : "");
  const isAspirant =
    normalizedRole.includes("pending") ||
    normalizedRole.includes("aspirant") ||
    normalizedRole.includes("blank") ||
    normalizedRole === "unassigned" ||
    Boolean(solicitudRol);
  const isGoogleFederated =
    str(event.userName).toLowerCase().startsWith("google_") ||
    Boolean(str(userAttributes.identities).includes("Google"));
  const tipoUsuario = resolveTipoUsuario(normalizedRole, isAspirant, isGoogleFederated);

  const nombre =
    str(clientMetadata?.nombre) ||
    str(userAttributes.name) ||
    str(userAttributes.given_name) ||
    (email.includes("@") ? email.split("@")[0] : "Sin Nombre");

  const estadoCuenta = tipoUsuario === "PENDIENTE" ? "PENDIENTE_ROL" : "ACTIVO";
  const item: DynamoRecord = {
    ...Keys.profile(sub),
    ...Keys.profileRoleIndex(tipoUsuario, estadoCuenta),
    tipoUsuario,
    email,
    nombre,
    estadoCuenta,
    origenRegistro: isGoogleFederated ? "GOOGLE_OAUTH" : "DIRECTO",
    fechaCreacion: nowIso(),
  };

  if (tipoUsuario === "PENDIENTE") {
    const rolEsperado =
      solicitudRol === "MODERATOR" || normalizedRole.includes("mod")
        ? "Moderador"
        : "Administrador";
    const detectedSolicitud =
      solicitudRol || (normalizedRole.includes("mod") ? "MODERATOR" : "ADMIN");
    Object.assign(item, {
      fotoPerfil: "",
      solicitudRol: detectedSolicitud,
      biografia: `Aspirante a rol de ${rolEsperado}. Cuenta en estado inactivo neutral pendiente de autorización y asignación de rol en AWS Cognito por el titular de la cuenta.`,
    });
  } else if (tipoUsuario === "ORGANIZACION") {
    const domain = email.includes("@") ? email.split("@")[1].toLowerCase().trim() : "";
    const isAutoVerified = isCorporateEmailDomain(domain);
    const rfcVal =
      str(clientMetadata?.rfc) ||
      str(clientMetadata?.taxId) ||
      str(userAttributes["custom:tax_id"]);
    const razonSocialVal =
      str(clientMetadata?.razonSocial) || str(clientMetadata?.nombre) || str(userAttributes.name);
    const nombreComercialVal =
      str(clientMetadata?.nombreComercial) ||
      str(userAttributes.name) ||
      str(clientMetadata?.nombre);
    const telefonoVal = str(clientMetadata?.telefono) || str(userAttributes["phone_number"]);
    Object.assign(item, {
      taxId: rfcVal,
      rfc: rfcVal,
      razonSocial: razonSocialVal,
      nombreComercial: nombreComercialVal,
      telefono: telefonoVal,
      fotoPerfil: "",
      biografia: "",
      enlacesWeb: {},
      ubicacion: {},
      organizacionVerificada: isAutoVerified,
      estatusVerificacion: isAutoVerified ? "VERIFICADA" : "PENDIENTE",
      metodoVerificacion: isAutoVerified ? "AUTOMATICO_DOMINIO_CORPORATIVO" : "MANUAL_PENDIENTE",
      dominioCorporativo: domain,
      fechaVerificacion: isAutoVerified ? nowIso() : null,
    });
  } else {
    Object.assign(item, {
      fotoPerfil: "",
      biografia: "",
      enlacesWeb: {},
      documentosProfesionales: {},
      ubicacion: {},
      habilidades: [],
    });
  }

  return item;
}

/** Cognito PostConfirmation use case: validates blocked domains and persists the profile. */
export async function registerUser(event: PostConfirmationTriggerEvent): Promise<DynamoRecord> {
  const userItem = buildRegisteredUserItem(event);
  const email = str(event.request.userAttributes.email);

  if (userItem.tipoUsuario === "ORGANIZACION" && email.includes("@")) {
    const domain = email.split("@")[1].toLowerCase().trim();
    if (isBlockedFraudDomain(domain)) {
      throw new Error(
        `El dominio corporativo @${domain} ha sido suspendido definitivamente por prácticas fraudulentas o suplantación de identidad (RN-3 / RF-74).`,
      );
    }

    const tableName = getOptionalDynamoDbTable();
    if (!tableName) {
      log.warn("Blocked domain lookup skipped: DYNAMODB_TABLE is not configured", { domain });
    } else {
      try {
        const blockedRes = await docClient.send(
          new GetCommand({
            TableName: tableName,
            Key: Keys.blockedDomain(domain),
          }),
        );
        if (blockedRes?.Item) {
          throw new Error(
            `El dominio corporativo @${domain} ha sido suspendido definitivamente por prácticas fraudulentas o suplantación de identidad (RF-74).`,
          );
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("RF-74") || message.includes("RN-3")) {
          log.error("Registro bloqueado por RN-3/RF-74", { domain, error: message });
          throw err;
        }
        log.warn("Blocked domain lookup failed (ignored)", { domain, error: message });
      }
    }
  }

  const tableName = getOptionalDynamoDbTable();
  if (tableName) {
    try {
      await docClient.send(
        new PutCommand({
          TableName: tableName,
          Item: userItem,
          ConditionExpression: "attribute_not_exists(PK)",
        }),
      );
    } catch (error: unknown) {
      if (
        typeof error === "object" &&
        error !== null &&
        (error as { name?: string }).name === "ConditionalCheckFailedException"
      ) {
        log.info("Perfil ya existente; no se sobrescribe en PostConfirmation", {
          userId: str(userItem.PK),
        });
        return userItem;
      }
      log.error("Error guardando usuario en DynamoDB", {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  return userItem;
}
