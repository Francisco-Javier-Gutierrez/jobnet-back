import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import type { TermsVersion } from "../domain/terms";

type DynamoItem = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function fromTermsItem(item: DynamoItem): TermsVersion {
  const changelog = Array.isArray(item.changelog)
    ? item.changelog.map(String)
    : typeof item.changelog === "string" && item.changelog
      ? [item.changelog]
      : [];
  return {
    version: str(item.version),
    title: str(item.title),
    summary: str(item.summary),
    effectiveDate: str(item.effectiveDate),
    changelog,
    updatedAt: str(item.updatedAt),
    updatedBy: str(item.updatedBy) || "SYSTEM",
  };
}

export function toTermsItem(terms: TermsVersion, key: { PK: string; SK: string }): DynamoItem {
  return {
    ...key,
    version: terms.version,
    title: terms.title,
    summary: terms.summary,
    effectiveDate: terms.effectiveDate,
    changelog: terms.changelog,
    updatedAt: terms.updatedAt,
    updatedBy: terms.updatedBy,
  };
}

export class TermsRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  async getCurrent(): Promise<TermsVersion | null> {
    const item = await this.get<DynamoItem>(Keys.termsCurrent());
    return item ? fromTermsItem(item) : null;
  }

  /** Persists the current version plus an immutable history snapshot (VERSION#<updatedAt>). */
  async saveVersion(terms: TermsVersion): Promise<void> {
    await this.put(toTermsItem(terms, Keys.termsCurrent()));
    await this.put(toTermsItem(terms, Keys.termsVersion(terms.updatedAt)));
  }

  async listHistory(): Promise<TermsVersion[]> {
    const items = await this.queryAll<DynamoItem>({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.termsCurrent().PK,
        ":prefix": "VERSION#",
      },
      ScanIndexForward: false,
    });
    return items.map(fromTermsItem);
  }
}
