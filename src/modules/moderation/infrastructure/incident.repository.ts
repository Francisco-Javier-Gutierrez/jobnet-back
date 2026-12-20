import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import type { Incident } from "../domain/moderation";
import { fromIncidentItem, toIncidentItem } from "./moderation.mapper";

export class IncidentRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  async getById(incidentId: string): Promise<Incident | null> {
    const item = await this.get<Record<string, unknown>>(Keys.incident(incidentId));
    return item ? fromIncidentItem(item) : null;
  }

  async create(incident: Incident): Promise<void> {
    await this.putIfAbsent(toIncidentItem(incident));
  }

  async save(incident: Incident): Promise<void> {
    await this.put(toIncidentItem(incident));
  }

  async updateIncident(
    incidentId: string,
    fields: Record<string, unknown>,
    condition?: { conditionExpression?: string; conditionValues?: Record<string, unknown> },
  ): Promise<Incident | null> {
    const updated = await this.update<Record<string, unknown>>(
      Keys.incident(incidentId),
      fields,
      condition,
    );
    return updated ? fromIncidentItem(updated) : null;
  }

  /** Lists incidents by status using the GSI1 index `INCIDENTS` / `STATUS#<status>#<createdAt>`. */
  async listByStatus(status: string, limit = 100): Promise<Incident[]> {
    const items = await this.queryAll<Record<string, unknown>>({
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": Prefix.INCIDENTS_INDEX,
        ":prefix": `STATUS#${status}#`,
      },
      Limit: limit,
    });
    return items.map(fromIncidentItem).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
