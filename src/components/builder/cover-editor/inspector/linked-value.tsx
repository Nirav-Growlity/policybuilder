"use client";

import * as React from "react";
import { DatePicker } from "@/components/ui/calendar";
import { reviewDateErrors } from "@/lib/review-dates";
import type { CoverBinding } from "@/lib/types";
import { useEditor, useTools } from "../context";
import { BINDING_LABELS } from "../layers";
import { editableValue } from "../policy-values";
import styles from "../cover-editor.module.css";

const WHOLE_POLICY = "Changes it in the whole policy. To change only this cover, type on the page.";
const EMPTY = "Empty, so it does not print.";

/** The value behind a linked text, to change it where it comes from. */
export function LinkedValue({ binding }: { binding: CoverBinding }) {
  const { editor, commands } = useTools();
  const policy = useEditor((state) => state.policy);
  const id = React.useId();
  if (binding === "policyTitle") return <p className={styles.quietText}>The title comes from the policy type. To word it differently on this cover, type on the page.</p>;

  const value = editableValue(policy, binding);
  const label = BINDING_LABELS[binding];
  const field = (control: React.ReactNode, hint: string, error?: string) => (
    <div className={styles.policyValue}>
      <label htmlFor={id} className={styles.fieldLabel}>{label}</label>
      {control}
      {error ? <p id={`${id}-hint`} role="alert" className={styles.fieldError}>{error}</p> : <p id={`${id}-hint`} className={styles.quietText}>{hint}</p>}
    </div>
  );

  if (binding === "effectiveDate" || binding === "nextReview") {
    // The same limits as in Document information: a review cannot come before the document takes effect.
    const waits = binding === "nextReview" && !policy.company.effectiveDate;
    const error = binding === "nextReview" ? reviewDateErrors(policy.company).next : undefined;
    return field(
      <DatePicker id={id} ariaLabel={label} className={styles.dateField} value={value} disabled={waits} hasError={Boolean(error)}
        minDate={binding === "nextReview" ? policy.company.effectiveDate || undefined : undefined}
        onChange={(date) => commands.setPolicyDate(binding, date)} />,
      waits ? "Set the effective date first." : value ? WHOLE_POLICY : EMPTY,
      error,
    );
  }
  const missingName = binding === "companyName" && !value.trim();
  return field(
    <input id={id} aria-describedby={`${id}-hint`} aria-invalid={missingName || undefined} className={styles.textInput} value={value} autoComplete="off"
      onChange={(event) => editor.adjustValue(binding, event.target.value)} onBlur={() => { if (document.hasFocus()) editor.settle(); }}
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); editor.settle(); } }} />,
    value.trim() ? WHOLE_POLICY : EMPTY,
    missingName ? "Enter the company name. Every document needs one." : undefined,
  );
}
