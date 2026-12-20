/** Thresholds for employer notifications/emails triggered by application volume. */
export const APPLICATION_MILESTONES = {
  FIRST_APPLICATION: 1,
  BATCH_INTERVAL: 5,
  HIGH_DEMAND: 50,
} as const;

export type EmployerApplicationMilestone = "FIRST" | "BATCH" | "HIGH_DEMAND" | "NONE";

export interface MilestoneInput {
  totalApplicants: number;
  highDemandAlertSent?: boolean;
}

/**
 * Pure resolution of which employer milestone should fire for a given applicant count.
 * The 50-applicant high-demand alert is sent once (guarded by the persisted flag).
 */
export function resolveEmployerApplicationMilestone(
  input: MilestoneInput,
): EmployerApplicationMilestone {
  const { totalApplicants, highDemandAlertSent } = input;
  if (totalApplicants === APPLICATION_MILESTONES.HIGH_DEMAND) {
    return highDemandAlertSent ? "NONE" : "HIGH_DEMAND";
  }
  if (totalApplicants === APPLICATION_MILESTONES.FIRST_APPLICATION) {
    return "FIRST";
  }
  if (
    totalApplicants > APPLICATION_MILESTONES.FIRST_APPLICATION &&
    totalApplicants % APPLICATION_MILESTONES.BATCH_INTERVAL === 0
  ) {
    return "BATCH";
  }
  return "NONE";
}
