import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockSyncPublishedTerms, mockProcessPendingTermsBroadcasts } = vi.hoisted(() => ({
  mockSyncPublishedTerms: vi.fn(),
  mockProcessPendingTermsBroadcasts: vi.fn(),
}));

vi.mock("../../src/modules/admin/application/terms.service", () => ({
  TermsVersionConflictError: class TermsVersionConflictError extends Error {
    readonly code = "TERMS_VERSION_CONFLICT";
  },
  syncPublishedTerms: mockSyncPublishedTerms,
  processPendingTermsBroadcasts: mockProcessPendingTermsBroadcasts,
}));

import { TermsVersionConflictError } from "../../src/modules/admin/application/terms.service";
import { handler } from "../../src/infrastructure/lambda/terms-sync";

const broadcastResult = { processedJobs: 0, notifiedCount: 0, pending: false };
const syncResult = {
  synced: false,
  alreadyUpToDate: true,
  version: "1.1.0",
  notifiedCount: 0,
  queued: false,
};

describe("terms-sync Lambda handler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockProcessPendingTermsBroadcasts.mockResolvedValue(broadcastResult);
    mockSyncPublishedTerms.mockResolvedValue(syncResult);
  });

  it("processes pending broadcasts on DynamoDB stream triggers without syncing defaults", async () => {
    const result = await handler({ Records: [{ eventName: "INSERT" }] } as never, {} as never, () => {});

    expect(mockSyncPublishedTerms).not.toHaveBeenCalled();
    expect(mockProcessPendingTermsBroadcasts).toHaveBeenCalledWith({ timeBudgetMs: 45000 });
    expect(result).toEqual(broadcastResult);
  });

  it("syncs defaults and resumes broadcasts on scheduled EventBridge invocations", async () => {
    const result = await handler(
      { source: "aws.events", "detail-type": "Scheduled Event" } as never,
      {} as never,
      () => {},
    );

    expect(mockSyncPublishedTerms).toHaveBeenCalledTimes(1);
    expect(mockProcessPendingTermsBroadcasts).toHaveBeenCalledWith({ timeBudgetMs: 45000 });
    expect(result).toEqual({ sync: syncResult, broadcast: broadcastResult });
  });

  it("still processes broadcasts when scheduled sync fails", async () => {
    mockSyncPublishedTerms.mockRejectedValueOnce(new Error("DynamoDB unavailable"));

    const result = await handler({ source: "aws.events" } as never, {} as never, () => {});

    expect(result).toEqual({ sync: null, broadcast: broadcastResult });
  });

  it("preserves sync + broadcast behavior on manual invocations and tolerates version conflicts", async () => {
    const manual = await handler({} as never, {} as never, () => {});
    expect(manual).toEqual({ ...syncResult, broadcast: broadcastResult });

    mockSyncPublishedTerms.mockRejectedValueOnce(new TermsVersionConflictError("conflict"));
    const conflicted = await handler({} as never, {} as never, () => {});
    expect(conflicted).toEqual({ broadcast: broadcastResult });
  });
});
