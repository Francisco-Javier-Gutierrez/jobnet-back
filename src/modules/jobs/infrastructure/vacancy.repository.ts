import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import { VacancyStatus } from "../domain/vacancy";
import type { Vacancy } from "../domain/vacancy";
import { fromVacancyItem, toVacancyItem } from "./vacancy.mapper";

export interface VacancyPage {
  items: Vacancy[];
  lastEvaluatedKey?: Record<string, unknown>;
}

export class VacancyRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  /** Reads canonical VACANCY# items and falls back to legacy JOB# metadata during migration. */
  async getById(jobId: string): Promise<Vacancy | null> {
    const primary = await this.get<Record<string, unknown>>(Keys.vacancy(jobId));
    if (primary) return fromVacancyItem(primary);
    const legacy = await this.get<Record<string, unknown>>(Keys.legacyJobMetadata(jobId));
    return legacy ? fromVacancyItem(legacy) : null;
  }

  async save(vacancy: Vacancy): Promise<void> {
    await this.put(toVacancyItem(vacancy));
  }

  async create(vacancy: Vacancy): Promise<void> {
    await this.putIfAbsent(toVacancyItem(vacancy));
  }

  async updateFields(jobId: string, fields: Record<string, unknown>): Promise<Vacancy | null> {
    const updated = await this.update<Record<string, unknown>>(Keys.vacancy(jobId), fields);
    return updated ? fromVacancyItem(updated) : null;
  }

  async softDelete(jobId: string, deletedAt: string): Promise<void> {
    await this.update(Keys.vacancy(jobId), {
      status: VacancyStatus.DELETED,
      isDeleted: true,
      hidden: true,
      deletedAt,
      updatedAt: deletedAt,
    });
  }

  async listByIndexPage(
    limit = 20,
    lastEvaluatedKey?: Record<string, unknown>,
  ): Promise<VacancyPage> {
    const page = await this.queryPage<Record<string, unknown>>({
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": Prefix.VACANCIES_INDEX },
      ScanIndexForward: false,
      Limit: limit,
      ...(lastEvaluatedKey ? { ExclusiveStartKey: lastEvaluatedKey } : {}),
    });
    return {
      items: page.items.map(fromVacancyItem),
      ...(page.lastEvaluatedKey ? { lastEvaluatedKey: page.lastEvaluatedKey } : {}),
    };
  }
}
