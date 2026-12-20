import { getEnv } from "../../config/env";
import { getDocumentClient } from "../../infrastructure/aws/dynamo.client";
import { getSesClient } from "../../infrastructure/aws/ses.client";
import { buildCorsHeaders } from "../../shared/http/cors";

const env = getEnv();

export const isOffline = env.isOffline;

export const docClient = getDocumentClient();

export const sesClient = getSesClient();

export const tableName = env.dynamodbTable;

export const VALID_STATUSES = [
  "PENDIENTE",
  "EN_CONTACTO",
  "SELECCIONADO",
  "RECHAZADO",
  "CONTRATADO",
];

export const headers = buildCorsHeaders();
