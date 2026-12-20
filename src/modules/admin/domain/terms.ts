/** Admin domain: Terms & Conditions versioning. */

export interface TermsVersion {
  version: string;
  title: string;
  summary: string;
  effectiveDate: string;
  changelog: string[];
  updatedAt: string;
  updatedBy: string;
}
