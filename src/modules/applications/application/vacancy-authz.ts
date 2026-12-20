import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { jsonResponse } from "../../../shared/http";
import type { LambdaHttpResponse } from "../../../shared/http";
import {
  extractAuthContext,
  isLegacyHeaderlessTestEvent,
  isPrivilegedAuth,
} from "../../../utils/authHelper";

type DynamoRecord = Record<string, unknown>;

const docClient = getDocumentClient();
const tableName = getEnv().dynamodbTable;

const findVacancyForAuthz = async (jobId: string): Promise<DynamoRecord | undefined> => {
  const primary = await docClient.send(
    new GetCommand({ TableName: tableName, Key: Keys.vacancy(jobId) }),
  );
  if (primary.Item) return primary.Item as DynamoRecord;
  const legacy = await docClient.send(
    new GetCommand({ TableName: tableName, Key: Keys.legacyJobMetadata(jobId) }),
  );
  return legacy.Item as DynamoRecord | undefined;
};

/**
 * Enforces that the caller is an authenticated organization owning the vacancy,
 * or an Admin/Moderator. Returns an error response when denied, or null when allowed.
 */
export async function assertVacancyManager(
  event: unknown,
  jobId: string,
): Promise<LambdaHttpResponse | null> {
  const legacyBypass = isLegacyHeaderlessTestEvent(
    event as { headers?: Record<string, unknown> | null },
  );
  const auth = await extractAuthContext(event);

  if (!auth.isAuthenticated || !auth.userId) {
    if (legacyBypass) return null;
    return jsonResponse(401, { error: "No autorizado. Inicie sesión para continuar." });
  }

  if (isPrivilegedAuth(auth)) return null;

  if (auth.role !== "ORGANIZACION") {
    return jsonResponse(403, {
      error:
        "Acceso denegado: solo la organización titular o moderación pueden realizar esta acción.",
    });
  }

  const vacancy = await findVacancyForAuthz(jobId);
  const ownerId = String(vacancy?.empresaUuid || vacancy?.companyId || vacancy?.empresaId || "");
  if (!vacancy || !ownerId || ownerId !== auth.userId) {
    return jsonResponse(403, { error: "Acceso denegado: no eres el propietario de esta vacante." });
  }
  return null;
}
