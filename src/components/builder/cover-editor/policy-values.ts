import { withNextReviewDate } from "@/lib/review-dates";
import type { Company, CoverBinding, Policy } from "@/lib/types";
import { withEffectiveDate } from "../effective-date";

/**
 * The policy's own details that the editor can change: the ones a cover links
 * to, and those that move along with the effective date.
 */
const COMPANY_FIELDS = ["name", "docNum", "revNum", "effectiveDate", "lastReviewDate", "reviewDate"] as const;
const FIELDS = [...COMPANY_FIELDS, "revisionHistory"] as const;
type Field = (typeof FIELDS)[number];

export type PolicyValues = Partial<Pick<Company, (typeof COMPANY_FIELDS)[number]> & Pick<Policy, "revisionHistory">>;

const read = (policy: Policy, field: Field) => field === "revisionHistory" ? policy.revisionHistory : policy.company[field];
const same = (left: unknown, right: unknown) => left === right || JSON.stringify(left ?? "") === JSON.stringify(right ?? "");
const pick = (fields: readonly Field[], from: (field: Field) => unknown): PolicyValues => Object.fromEntries(fields.map((field) => [field, from(field)]));

/** The values of `after` that differ from `before`. */
export function changedValues(before: Policy, after: Policy): PolicyValues {
  return pick(FIELDS.filter((field) => !same(read(before, field), read(after, field))), (field) => read(after, field));
}

/** The policy's present values for the same fields as `values`. */
export function valuesNow(policy: Policy, values: PolicyValues): PolicyValues {
  return pick(FIELDS.filter((field) => field in values), (field) => read(policy, field));
}

/** Leaves out values that are what they were, so going back to them is no change. */
export function withoutUnchanged(values: PolicyValues, own: PolicyValues): PolicyValues | undefined {
  const left = FIELDS.filter((field) => field in values && !(field in own && same(values[field], own[field])));
  return left.length ? pick(left, (field) => values[field]) : undefined;
}

/** What to store in the policy for these values. */
export function valuesPatch(policy: Policy, values: PolicyValues): Partial<Policy> {
  const { revisionHistory, ...company } = values;
  return {
    ...(Object.keys(company).length ? { company: { ...policy.company, ...company } } : {}),
    ...("revisionHistory" in values ? { revisionHistory } : {}),
  };
}

/** The bindings a person fills in. The policy title follows the policy type. */
export type EditableBinding = Exclude<CoverBinding, "policyTitle">;

export function editableValue({ company }: Policy, binding: EditableBinding): string {
  switch (binding) {
    case "companyName": return company.name || "";
    case "documentNumber": return company.docNum || "";
    case "revision": return company.revNum || "";
    case "effectiveDate": return company.effectiveDate || "";
    case "nextReview": return company.reviewDate || "";
  }
}

/** Changes a value the way the Document information and Company details forms do. */
export function changeValue(policy: Policy, binding: EditableBinding, value: string): Partial<Policy> {
  switch (binding) {
    case "companyName": return { company: { ...policy.company, name: value } };
    case "documentNumber": return { company: { ...policy.company, docNum: value } };
    case "revision": return { company: { ...policy.company, revNum: value } };
    case "effectiveDate": return withEffectiveDate(policy, value);
    case "nextReview": return withNextReviewDate(policy, value);
  }
}
