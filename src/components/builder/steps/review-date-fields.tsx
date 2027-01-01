"use client";

import { useBuilder } from "@/lib/store";
import { Field } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/calendar";
import { reviewDateErrors, withLastReviewDate, withNextReviewDate } from "@/lib/review-dates";

/**
 * The last and next review dates. They are the company's own fields, so the Document Header and the
 * Review panel edit the same values, with the same limits and the same effect on the revision history.
 */
export function ReviewDateFields({ hint }: { hint?: string }) {
  const { policy, updatePolicy } = useBuilder();
  const co = policy.company;
  const errors = reviewDateErrors(co);
  // Without an effective date there is nothing to measure a review date against, so both stay off.
  const needsEffectiveDate = !co.effectiveDate;

  return (
    <>
      <Field label="Last review date" error={errors.last} hint={needsEffectiveDate ? hint : undefined}>
        <DatePicker
          value={co.lastReviewDate || ""}
          minDate={co.effectiveDate || undefined}
          disabled={needsEffectiveDate}
          hasError={!!errors.last}
          onChange={(date) => updatePolicy((p) => withLastReviewDate(p, date))}
          placeholder="DD-MM-YYYY"
          ariaLabel="Last review date"
        />
      </Field>
      <Field label="Next review date" error={errors.next} hint={needsEffectiveDate ? hint : undefined}>
        <DatePicker
          value={co.reviewDate || ""}
          minDate={co.effectiveDate || undefined}
          disabled={needsEffectiveDate}
          hasError={!!errors.next}
          onChange={(date) => updatePolicy((p) => withNextReviewDate(p, date))}
          placeholder="DD-MM-YYYY"
          ariaLabel="Next review date"
        />
      </Field>
    </>
  );
}
