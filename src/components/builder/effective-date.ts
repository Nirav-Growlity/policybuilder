import { resolveRevisionHistory } from "@/lib/revision-history";
import type { Policy } from "@/lib/types";

/**
 * A new effective date. It is the baseline for both review dates, so one that
 * precedes it is cleared, and the scheduled revision entries follow.
 */
export function withEffectiveDate(policy: Policy, date: string): Partial<Policy> {
  const company = { ...policy.company, effectiveDate: date };
  if (date && company.lastReviewDate && company.lastReviewDate < date) company.lastReviewDate = "";
  if (date && company.reviewDate && company.reviewDate < date) company.reviewDate = "";
  return { company, revisionHistory: resolveRevisionHistory(policy.revisionHistory, date, company.lastReviewDate, company.reviewFrequency) };
}
