"use client";

import Link from "next/link";
import { ArrowLeft, FileInput, FileUp, Leaf, PencilLine, Sparkles, X } from "lucide-react";
import { StepFocus } from "@/components/builder/steps/step-focus";
import { Button } from "@/components/ui/button";
import { hasWrittenContent } from "@/lib/ai/policy-sections";
import { getPolicyProfile } from "@/lib/constants";
import { useBuilder } from "@/lib/store";

/** "write" lets the AI fill the sections, "empty" leaves them to the user. */
export type PolicyStart = "write" | "empty";

interface PolicySetupScreenProps {
  back: { label: string; onClick: () => void };
  onEditCompany: () => void;
  onChooseContext: () => void;
  onRemoveContext: () => void;
  onLoadExisting: () => void;
  onFocusBusyChange: (busy: boolean) => void;
  onStart: (start: PolicyStart) => void;
  /** Which button was pressed, until the policy opens. */
  starting: PolicyStart | null;
  /** What the start is waiting for, or what went wrong. */
  status: { text: string; tone: "info" | "error" } | null;
}

const sideTitle = "text-[14px] font-semibold text-[var(--pc-text)]";
const sideText = "mt-1 text-[13px] leading-[1.55] text-[var(--color-ink-2)]";

/** Step 3 of 3: the last stop before a policy is created, so what is chosen here reaches every section. */
export function PolicySetupScreen({ back, onEditCompany, onChooseContext, onRemoveContext, onLoadExisting, onFocusBusyChange, onStart, starting, status }: PolicySetupScreenProps) {
  const policy = useBuilder((state) => state.policy);
  const contextFileName = useBuilder((state) => state.importedPolicy?.fileName);
  const { company } = policy;
  const hasText = hasWrittenContent(policy);
  const industry = [company.industryDetail, company.subCategory, company.industry].find((value) => value?.trim());

  return (
    <main className="pc-builder-authoring flex min-h-screen flex-col bg-[var(--pc-page)] text-[var(--pc-text)]">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-4 border-b border-[var(--pc-divider)] bg-[var(--pc-panel)] px-5 py-3 lg:px-8">
        <Link href="/" className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--color-forest)] text-[var(--pc-primary-text)]">
            <Leaf size={16} aria-hidden="true" />
          </span>
          <span className="font-display text-[18px] font-semibold tracking-tight">PolicyCraft</span>
        </Link>
        <span className="text-[13px] font-medium text-[var(--color-muted)]">Step 3 of 3<span className="hidden sm:inline">: Choose focus areas</span></span>
      </header>

      <div className="mx-auto w-full max-w-5xl flex-1 px-4 pb-10 pt-6 sm:px-6">
        <button type="button" onClick={back.onClick} className="-ml-1 inline-flex min-h-11 cursor-pointer items-center gap-1.5 px-1 text-[13px] font-medium text-[var(--color-muted)] transition-colors hover:text-[var(--pc-text)]">
          <ArrowLeft size={14} aria-hidden="true" /> {back.label}
        </button>
        <h1 className="mt-2 font-display text-[clamp(1.8rem,3.4vw,2.4rem)] font-semibold leading-[1.12] tracking-tight">Choose what this policy covers.</h1>
        <p className="mt-2 max-w-xl text-[15px] leading-[1.6] text-[var(--color-ink-2)]">
          Every focus area gets its own objectives and targets in your {getPolicyProfile(policy.policyType).label}.
        </p>

        {/* What is changed after the policy was sent off would be lost. */}
        <div inert={starting !== null} className="mt-7 grid items-start transition-opacity duration-200 inert:opacity-60 gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_272px]">
          <div className="min-w-0"><StepFocus onBusyChange={onFocusBusyChange} /></div>
          <aside aria-label="What the AI knows" className="flex min-w-0 flex-col divide-y divide-[var(--pc-divider)] lg:sticky lg:top-24">
            <section className="pb-5" aria-labelledby="setup-company">
              <h2 id="setup-company" className={sideTitle}>Company</h2>
              <p className={`${sideText} break-words`}>{company.name?.trim() || "No company name yet"}{industry ? <><br />{industry}</> : null}</p>
              <Button className="mt-3" variant="secondary" size="sm" icon={<PencilLine size={14} aria-hidden="true" />} onClick={onEditCompany}>Edit company</Button>
            </section>
            <section className="py-5" aria-labelledby="setup-reference">
              <h2 id="setup-reference" className={sideTitle}>Reference policy</h2>
              <p className={sideText}>Optional. AI follows its facts and wording in every section.</p>
              {contextFileName ? <p className="mt-2 break-words text-[13px] font-medium">{contextFileName}</p> : null}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" icon={<FileUp size={14} aria-hidden="true" />} onClick={onChooseContext}>{contextFileName ? "Replace" : "Add reference (.docx)"}</Button>
                {contextFileName ? <Button variant="ghost" size="sm" icon={<X size={14} aria-hidden="true" />} onClick={onRemoveContext}>Remove</Button> : null}
              </div>
            </section>
            <section className="pt-5" aria-labelledby="setup-existing">
              <h2 id="setup-existing" className={sideTitle}>Already have this policy?</h2>
              <p className={sideText}>{hasText ? "Its text is loaded. AI only writes the sections that are still empty." : "Load its text into the sections. AI only writes the ones that stay empty."}</p>
              <Button className="mt-3" variant="secondary" size="sm" icon={<FileInput size={14} aria-hidden="true" />} onClick={onLoadExisting}>{hasText ? "Load another (.docx)" : "Load policy (.docx)"}</Button>
            </section>
          </aside>
        </div>
      </div>

      <div className="sticky bottom-0 z-10 border-t border-[var(--pc-divider)] bg-[var(--pc-panel)]">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-4 py-3 sm:px-6 md:flex-row md:items-center md:justify-between">
          <p role="status" aria-live="polite" className={`text-[13.5px] leading-[1.5] ${status?.tone === "error" ? "font-medium text-[var(--pc-error)]" : "text-[var(--color-ink-2)]"}`}>
            {status?.text ?? "AI writes a first draft of every section and makes a cover. You can change anything."}
          </p>
          <div className="flex shrink-0 flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" size="md" loading={starting === "empty"} disabled={starting !== null} onClick={() => onStart("empty")}>Start with empty sections</Button>
            <Button variant="primary" size="md" icon={<Sparkles size={15} aria-hidden="true" />} loading={starting === "write"} disabled={starting !== null} onClick={() => onStart("write")}>Create policy</Button>
          </div>
        </div>
      </div>
    </main>
  );
}
