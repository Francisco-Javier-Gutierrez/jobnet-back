import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";
import { DynamoRepository } from "../../../shared/db/repository";
import type { RepositoryDeps } from "../../../shared/db/repository";
import { nowIso, toEpochSeconds } from "../../../shared/time";
import { DEFAULT_AI_COOLDOWN_SECONDS } from "../domain/application";
import type { CooldownStatus } from "../domain/application";

export interface SetCooldownInput {
  action?: string;
  cooldownSeconds?: number;
  userId?: string;
  jobId?: string;
  companyId?: string;
}

type CooldownScope = "VACANCY" | "USER";

const keyFor = (scope: CooldownScope, targetId: string) =>
  scope === "VACANCY" ? Keys.vacancyAiCooldown(targetId) : Keys.userAiCooldown(targetId);

const notBlocked = (): CooldownStatus => ({
  isBlocked: false,
  remainingSeconds: 0,
  remainingMs: 0,
});

export class CooldownRepository extends DynamoRepository {
  constructor(deps: RepositoryDeps = getRepositoryDeps()) {
    super(deps);
  }

  private async check(scope: CooldownScope, targetId: string): Promise<CooldownStatus> {
    if (!targetId) return notBlocked();
    const item = await this.get<Record<string, unknown>>(keyFor(scope, targetId));
    if (!item) return notBlocked();
    const nowSeconds = toEpochSeconds();
    const ttl = typeof item.ttl === "number" ? item.ttl : NaN;
    if (!Number.isFinite(ttl)) {
      return { ...notBlocked() };
    }
    if (ttl <= nowSeconds) return notBlocked();
    const remainingSeconds = Math.max(0, ttl - nowSeconds);
    const expiresAt =
      typeof item.expiresAt === "string" ? item.expiresAt : new Date(ttl * 1000).toISOString();
    return {
      isBlocked: true,
      remainingSeconds,
      remainingMs: remainingSeconds * 1000,
      expiresAt,
      record: {
        scope,
        targetId,
        action: typeof item.action === "string" ? item.action : "AI_ACTION",
        createdAt: typeof item.createdAt === "string" ? item.createdAt : "",
        expiresAt,
        ttl,
        ...(typeof item.userId === "string" ? { userId: item.userId } : {}),
        ...(typeof item.jobId === "string" ? { jobId: item.jobId } : {}),
        ...(typeof item.companyId === "string" ? { companyId: item.companyId } : {}),
      },
    };
  }

  private async set(
    scope: CooldownScope,
    targetId: string,
    input: SetCooldownInput,
  ): Promise<CooldownStatus> {
    const now = new Date();
    const cooldownSeconds = input.cooldownSeconds ?? DEFAULT_AI_COOLDOWN_SECONDS;
    const ttl = toEpochSeconds(now) + cooldownSeconds;
    const createdAt = nowIso(now);
    const expiresAt = new Date(ttl * 1000).toISOString();
    const item = {
      ...keyFor(scope, targetId),
      action: input.action ?? "AI_CANDIDATE_RANKING",
      createdAt,
      expiresAt,
      ttl,
      ...(input.userId ? { userId: input.userId } : {}),
      ...(input.jobId ? { jobId: input.jobId } : {}),
      ...(input.companyId ? { companyId: input.companyId } : {}),
    };
    await this.put(item);
    return {
      isBlocked: true,
      remainingSeconds: cooldownSeconds,
      remainingMs: cooldownSeconds * 1000,
      expiresAt,
      record: {
        scope,
        targetId,
        action: item.action,
        createdAt,
        expiresAt,
        ttl,
        ...(input.userId ? { userId: input.userId } : {}),
        ...(input.jobId ? { jobId: input.jobId } : {}),
        ...(input.companyId ? { companyId: input.companyId } : {}),
      },
    };
  }

  checkJobCooldown(jobId: string): Promise<CooldownStatus> {
    return this.check("VACANCY", jobId);
  }

  setJobCooldown(jobId: string, input: SetCooldownInput = {}): Promise<CooldownStatus> {
    return this.set("VACANCY", jobId, { action: "ATS_CANDIDATE_RANKING", ...input });
  }

  async deleteJobCooldown(jobId: string): Promise<void> {
    if (!jobId) return;
    await this.delete(Keys.vacancyAiCooldown(jobId));
  }

  checkUserCooldown(userId: string): Promise<CooldownStatus> {
    return this.check("USER", userId);
  }

  setUserCooldown(userId: string, input: SetCooldownInput = {}): Promise<CooldownStatus> {
    return this.set("USER", userId, input);
  }

  async deleteUserCooldown(userId: string): Promise<void> {
    if (!userId) return;
    await this.delete(Keys.userAiCooldown(userId));
  }
}
