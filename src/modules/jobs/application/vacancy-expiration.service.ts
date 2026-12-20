import { QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { getEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { logger } from "../../../shared/logging";
import { notificationService } from "../../notifications/application/notification.service";

/** Minimal vacancy shape consumed by the expiration reminder workflow. */
export interface VacancyExpiryItem {
  id: string;
  empresaUuid?: string;
  title?: string;
  titulo?: string;
  estado?: string;
  createdAt?: string;
  fechaCreacion?: string;
  fechaCierre?: string;
  fechaVigencia?: string;
  alertaCaducidadEnviada?: boolean;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Evaluates vacancies and sends an automatic expiration reminder when closing is
 * 3 days away or less (not yet expired and not already notified). Mutates `alertaCaducidadEnviada`.
 */
export async function evaluateAndTriggerVacancyExpirations(
  vacancies: VacancyExpiryItem[],
): Promise<VacancyExpiryItem[]> {
  const docClient = getDocumentClient();
  const tableName = getEnv().dynamodbTable;
  const nowMs = Date.now();
  const log = logger.child({ module: "jobs.expirations" });

  for (const vacancy of vacancies) {
    try {
      if (!vacancy || vacancy.estado === "CERRADA" || vacancy.estado === "Eliminada") {
        continue;
      }

      const expirationDateStr =
        vacancy.fechaCierre ||
        vacancy.fechaVigencia ||
        (vacancy.createdAt
          ? new Date(new Date(vacancy.createdAt).getTime() + 30 * ONE_DAY_MS).toISOString()
          : null);

      if (!expirationDateStr) continue;

      const expirationMs = new Date(expirationDateStr).getTime();
      const daysRemaining = Math.ceil((expirationMs - nowMs) / ONE_DAY_MS);

      if (daysRemaining <= 3 && daysRemaining >= 0 && !vacancy.alertaCaducidadEnviada) {
        const companyId = vacancy.empresaUuid;
        const jobTitle = vacancy.title || vacancy.titulo || "Oferta de empleo";
        const formattedDate = new Date(expirationDateStr).toLocaleDateString("es-MX", {
          year: "numeric",
          month: "long",
          day: "numeric",
        });

        if (companyId) {
          try {
            await notificationService.create({
              userId: companyId,
              title: "Recordatorio de vigencia de vacante",
              message: `Tu vacante "${jobTitle}" está a ${daysRemaining === 0 ? "menos de 24 horas" : `${daysRemaining} día(s)`} de cumplir su periodo de vigencia (cierre estipulado: ${formattedDate}).`,
              type: "expiration_reminder",
              url: "/my-vacancies",
              extra: {
                jobId: vacancy.id,
                fechaCierre: expirationDateStr,
                diasRestantes: daysRemaining,
              },
            });
          } catch (err) {
            log.error("Error creating vacancy expiration reminder", {
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }

        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: Keys.vacancy(vacancy.id),
            UpdateExpression: "SET alertaCaducidadEnviada = :flag, fechaAlertaCaducidad = :fecha",
            ExpressionAttributeValues: {
              ":flag": true,
              ":fecha": new Date().toISOString(),
            },
          }),
        );

        vacancy.alertaCaducidadEnviada = true;
      }
    } catch (error) {
      log.error("Error evaluating vacancy expiration", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return vacancies;
}

export interface VacancyExpirationsResult {
  success: true;
  evaluatedCount: number;
}

/** Loads all vacancies from the GSI1 index and runs the expiration reminder workflow. */
export async function runVacancyExpirationCheck(): Promise<VacancyExpirationsResult> {
  const docClient = getDocumentClient();
  const tableName = getEnv().dynamodbTable;
  const items: Record<string, unknown>[] = [];
  let lastEvaluatedKey: Record<string, unknown> | undefined;

  do {
    const result = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :gsiPk",
        ExpressionAttributeValues: { ":gsiPk": Prefix.VACANCIES_INDEX },
        ExclusiveStartKey: lastEvaluatedKey,
      }),
    );
    for (const item of result.Items ?? []) {
      items.push(item as Record<string, unknown>);
    }
    lastEvaluatedKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (lastEvaluatedKey);

  const str = (value: unknown): string | undefined =>
    typeof value === "string" ? value : undefined;

  const mapped: VacancyExpiryItem[] = items.map((item) => ({
    id: str(item.PK)?.replace(/^VACANCY#/, "") ?? "",
    empresaUuid: str(item.empresaUuid),
    title: str(item.titulo) || str(item.title),
    estado: str(item.estado),
    createdAt: str(item.fechaCreacion) || str(item.createdAt),
    fechaCierre: str(item.fechaCierre) || str(item.fechaVigencia),
    fechaVigencia: str(item.fechaVigencia) || str(item.fechaCierre),
    alertaCaducidadEnviada: Boolean(item.alertaCaducidadEnviada),
  }));

  await evaluateAndTriggerVacancyExpirations(mapped);
  return { success: true, evaluatedCount: mapped.length };
}
