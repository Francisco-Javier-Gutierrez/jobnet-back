import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys, Prefix } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import { newId } from "../../../shared/ids";
import { nowIso } from "../../../shared/time";
import type {
  AuditEntry,
  BlockedDomainRecord,
  SuspensionGraceRecord,
  VerificationRequest,
} from "../domain/moderation";
import {
  fromAuditItem,
  fromBlockedDomainItem,
  fromSuspensionItem,
  fromVerificationItem,
  toAuditItem,
  toBlockedDomainItem,
  toSuspensionItem,
  toVerificationItem,
} from "./moderation.mapper";

export class AuditRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  async save(
    entry: Omit<AuditEntry, "id" | "timestamp"> & { id?: string; timestamp?: string },
  ): Promise<AuditEntry> {
    const full: AuditEntry = {
      ...entry,
      id: entry.id ?? newId(),
      timestamp: entry.timestamp ?? nowIso(),
    };
    await this.put(toAuditItem(full));
    return full;
  }

  async listRecent(limit = 50): Promise<AuditEntry[]> {
    const page = await this.queryPage<Record<string, unknown>>({
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": Prefix.AUDIT_LOGS_INDEX },
      ScanIndexForward: false,
      Limit: limit,
    });
    return page.items.map(fromAuditItem);
  }
}

export class BlockedDomainRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  async getByDomain(domain: string): Promise<BlockedDomainRecord | null> {
    const clean = domain.toLowerCase().trim();
    const item = await this.get<Record<string, unknown>>(Keys.blockedDomain(clean));
    return item ? fromBlockedDomainItem(clean, item) : null;
  }

  async isBlocked(domain: string): Promise<boolean> {
    return (await this.getByDomain(domain)) !== null;
  }

  async block(
    domain: string,
    input: { reason: string; companyId?: string; blockedAt?: string },
  ): Promise<BlockedDomainRecord> {
    const clean = domain.toLowerCase().trim();
    const record: BlockedDomainRecord = {
      domain: clean,
      reason: input.reason,
      ...(input.companyId ? { companyId: input.companyId } : {}),
      blockedAt: input.blockedAt ?? nowIso(),
    };
    await this.put(toBlockedDomainItem(record));
    return record;
  }

  async unblock(domain: string): Promise<void> {
    await this.delete(Keys.blockedDomain(domain.toLowerCase().trim()));
  }
}

export class SuspensionRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  async getGracePeriod(companyId: string): Promise<SuspensionGraceRecord | null> {
    const item = await this.get<Record<string, unknown>>(Keys.suspension(companyId));
    return item ? fromSuspensionItem(companyId, item) : null;
  }

  async saveGracePeriod(record: SuspensionGraceRecord): Promise<void> {
    await this.put(toSuspensionItem(record));
  }

  async deleteGracePeriod(companyId: string): Promise<void> {
    await this.delete(Keys.suspension(companyId));
  }
}

export class VerificationRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  async getByCompany(companyId: string): Promise<VerificationRequest | null> {
    const item = await this.get<Record<string, unknown>>(Keys.verification(companyId));
    return item ? fromVerificationItem(companyId, item) : null;
  }

  async save(request: VerificationRequest): Promise<void> {
    await this.put(toVerificationItem(request));
  }

  async listByStatus(status: string, limit = 100): Promise<VerificationRequest[]> {
    const items = await this.queryAll<Record<string, unknown>>({
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": Prefix.VERIFICATIONS_INDEX,
        ":prefix": `STATUS#${status}#`,
      },
      Limit: limit,
    });
    return items.map((item) =>
      fromVerificationItem(typeof item.companyId === "string" ? item.companyId : "", item),
    );
  }
}
