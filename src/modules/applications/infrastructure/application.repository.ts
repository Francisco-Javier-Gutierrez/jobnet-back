import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import type { Application } from "../domain/application";
import {
  fromApplicationItem,
  toCandidateApplicationItem,
  toLegacyApplicationItem,
  toPrimaryApplicationItem,
} from "./application.mapper";

export interface ApplicationStatusUpdate {
  status: string;
  updatedAt: string;
  rejectionReason?: string;
  interviewDetails?: string;
}

export class ApplicationRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  /** Canonical employer-view item (VACANCY#<jobId> / APP#<candidateId>) with legacy JOB# fallback. */
  async getByJobAndCandidate(jobId: string, candidateId: string): Promise<Application | null> {
    const canonical = await this.get<Record<string, unknown>>(
      Keys.applicationByJob(jobId, candidateId),
    );
    if (canonical) return fromApplicationItem(canonical);
    const legacy = await this.get<Record<string, unknown>>(
      Keys.legacyApplicationByJob(jobId, candidateId),
    );
    return legacy ? fromApplicationItem(legacy) : null;
  }

  async getCandidateView(candidateId: string, jobId: string): Promise<Application | null> {
    const item = await this.get<Record<string, unknown>>(
      Keys.applicationByCandidate(candidateId, jobId),
    );
    return item ? fromApplicationItem(item) : null;
  }

  /**
   * Persists the canonical employer view (putIfAbsent -> duplicate throws
   * ConditionalCheckFailedException) and the candidate-view mirror.
   * F5 will move both writes into a TransactWriteCommand.
   */
  async createApplication(application: Application): Promise<void> {
    await this.putIfAbsent(toPrimaryApplicationItem(application));
    await this.put(toCandidateApplicationItem(application));
  }

  /** Writes the legacy JOB# copy (used only by migration/backfill scripts). */
  async putLegacyMirror(application: Application): Promise<void> {
    await this.put(toLegacyApplicationItem(application));
  }

  async listByJob(jobId: string): Promise<Application[]> {
    const canonical = await this.queryAll<Record<string, unknown>>({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :appPrefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.vacancy(jobId).PK,
        ":appPrefix": "APP#",
      },
    });
    if (canonical.length > 0) return canonical.map(fromApplicationItem);
    const legacy = await this.queryAll<Record<string, unknown>>({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :appPrefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.legacyJobMetadata(jobId).PK,
        ":appPrefix": "APP#",
      },
    });
    return legacy.map(fromApplicationItem);
  }

  async listByCandidate(candidateId: string): Promise<Application[]> {
    const items = await this.queryAll<Record<string, unknown>>({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :appPrefix)",
      ExpressionAttributeValues: {
        ":pk": Keys.user(candidateId).PK,
        ":appPrefix": "APP#",
      },
    });
    return items.map(fromApplicationItem).sort((a, b) => b.appliedAt.localeCompare(a.appliedAt));
  }

  /**
   * Updates the primary employer view (canonical or legacy, whichever exists) and the candidate mirror.
   * Returns null when the primary application does not exist.
   */
  async updateStatus(
    jobId: string,
    candidateId: string,
    update: ApplicationStatusUpdate,
  ): Promise<Application | null> {
    const canonical = await this.get<Record<string, unknown>>(
      Keys.applicationByJob(jobId, candidateId),
    );
    const primaryKey = canonical
      ? Keys.applicationByJob(jobId, candidateId)
      : Keys.legacyApplicationByJob(jobId, candidateId);
    const existing = canonical
      ? fromApplicationItem(canonical)
      : await this.getByJobAndCandidate(jobId, candidateId);
    if (!existing) return null;

    const fields = {
      status: update.status,
      updatedAt: update.updatedAt,
      ...(update.rejectionReason ? { rejectionReason: update.rejectionReason } : {}),
      ...(update.interviewDetails ? { interviewDetails: update.interviewDetails } : {}),
    };

    const [updated] = await Promise.all([
      this.update<Record<string, unknown>>(primaryKey, fields),
      this.update<Record<string, unknown>>(Keys.applicationByCandidate(candidateId, jobId), fields),
    ]);
    return fromApplicationItem(updated);
  }
}
