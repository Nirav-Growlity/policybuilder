"use client";

import * as React from "react";
import { PenLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useBuilder } from "@/lib/store";
import { PdfPolicyPreview } from "@/components/policy/pdf-policy-preview";
import { CoverEditor } from "@/components/builder/cover-editor";
import { valuesPatch } from "@/components/builder/cover-editor/policy-values";
import { arrivingAICover, mayGenerateCoverAutomatically } from "@/components/builder/cover-editor-state";
import { AICoverGenerationLoader } from "@/components/builder/ai-cover-generation-loader";
import type { Policy } from "@/lib/types";
import { getPolicyProfile } from "@/lib/constants";
import { generateAutomaticAICover, showCoverGeneration } from "@/components/builder/ai-cover-workflow";
import { saveAICoverToLibrary } from "@/lib/ai-cover-library";
import { policyCraftScopeKey, usePolicyCraftScope } from "@/lib/policycraft-client-scope";

export function StepExport({ onCoverEditingChange }: { onCoverEditingChange?: (editing: boolean) => void }) {
  const { policy, updatePolicy, coverEditorRequest, coverEditorOpened, requestCoverEdit, clearCoverEditorRequest, isAICoverGenerating, includeAuthorSignature, authorSignatureDate, authorSignatureUpdatedAt } = useBuilder();
  const scope = usePolicyCraftScope((state) => state.scope);
  const wantsAICover = mayGenerateCoverAutomatically({ policy, coverEditorOpened });
  const [aiCoverState, setAICoverState] = React.useState<"generating" | "ready" | "failed">(() => wantsAICover ? "generating" : "ready");
  const [aiCoverError, setAICoverError] = React.useState("");
  const [justMade, setJustMade] = React.useState(false);
  const aiCoverGenerationStarted = React.useRef(false);
  const startAICoverGeneration = React.useCallback(async () => {
    const endGeneration = showCoverGeneration();
    setAICoverState("generating");
    setAICoverError("");
    try {
      const scopeKey = policyCraftScopeKey(scope);
      const composition = await generateAutomaticAICover(policy, (cover) => updatePolicy(() => arrivingAICover(useBuilder.getState(), cover)), scope);
      setAICoverState("ready");
      setJustMade(true);
      try {
        if (policyCraftScopeKey(usePolicyCraftScope.getState().scope) !== scopeKey) throw new Error("The workspace changed before the cover could be saved. Please retry.");
        await saveAICoverToLibrary(composition, policy.policyType, undefined, scope);
        if (policyCraftScopeKey(usePolicyCraftScope.getState().scope) !== scopeKey) throw new Error("The workspace changed while the cover was being saved. Please retry.");
      } catch (cause) {
        setAICoverError(cause instanceof Error ? `AI cover is ready, but it could not be saved to the library: ${cause.message}` : "AI cover is ready, but it could not be saved to the library.");
      }
    } catch (cause) {
      setAICoverState("failed");
      setAICoverError(cause instanceof Error ? cause.message : "The AI cover could not be generated.");
    } finally {
      endGeneration();
    }
  }, [policy, scope, updatePolicy]);

  React.useEffect(() => {
    if (!wantsAICover || aiCoverGenerationStarted.current) return;
    aiCoverGenerationStarted.current = true;
    void startAICoverGeneration();
  }, [startAICoverGeneration, wantsAICover]);

  const editing = coverEditorRequest !== null;
  React.useEffect(() => {
    if (!editing) return undefined;
    onCoverEditingChange?.(true);
    return () => onCoverEditingChange?.(false);
  }, [editing, onCoverEditingChange]);

  // The editor draws the cover itself; saving one must not look like a changed policy to it.
  const editorPolicy = React.useMemo<Policy>(() => ({ ...policy, activeCoverVariant: "manual", coverComposition: undefined, aiCoverComposition: undefined, editedAICovers: undefined }), [policy]);
  if (coverEditorRequest) {
    const { variant, composition, requestId, openedOver } = coverEditorRequest;
    return <CoverEditor
      key={requestId}
      policy={editorPolicy}
      slot={variant}
      composition={composition ?? (variant === "ai" ? policy.aiCoverComposition : policy.coverComposition)}
      stored={!composition}
      backTo={openedOver ? "design" : "review"}
      onWrite={(change, values) => updatePolicy((current) => ({ ...change(current), ...valuesPatch(current, values) }))}
      onClose={clearCoverEditorRequest}
    />;
  }

  const activeCover = policy.activeCoverVariant === "ai" && policy.aiCoverComposition ? "ai" : "manual";
  const coverNote = activeCover === "manual" ? policy.coverComposition ? "This document uses your own cover." : "This document uses the standard cover."
    : justMade ? "Your AI cover is ready. You can change its text, picture and colors." : "This document uses the AI cover.";

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <div className="relative min-h-[clamp(520px,70vh,760px)]">
          {(aiCoverState === "generating" && wantsAICover) || isAICoverGenerating ? <AICoverGenerationLoader title={getPolicyProfile(policy.policyType).label} company={policy.company.name} accent={getPolicyProfile(policy.policyType).accent} /> : <>
          {aiCoverError ? <div className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-[13px] ${aiCoverState === "failed" ? "border-[var(--pc-divider)] bg-[var(--pc-error-surface)] text-[var(--pc-error)]" : "border-[var(--pc-divider)] bg-[var(--pc-warning-surface)] text-[var(--pc-warning)]"}`} role={aiCoverState === "failed" ? "alert" : "status"}><span>{aiCoverError}{aiCoverState === "failed" ? " The current cover is shown below." : ""}</span>{aiCoverState === "failed" ? <button data-cover-action="primary" type="button" className="shrink-0 min-h-10 rounded-lg px-3 font-semibold" onClick={() => void startAICoverGeneration()}>Retry</button> : null}</div> : null}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p role="status" className="text-[13px] text-[var(--pc-muted)]">{coverNote}</p>
            <Button variant="secondary" size="sm" icon={<PenLine size={14} aria-hidden="true" />} onClick={() => requestCoverEdit(activeCover)}>Edit this cover</Button>
          </div>
          <div className="min-h-0 flex-1 pr-1"><PdfPolicyPreview policy={policy} includeAuthorSignature={includeAuthorSignature} authorSignatureDate={authorSignatureDate ?? ""} signatureUpdatedAt={authorSignatureUpdatedAt} /></div>
          </>}
        </div>
      </div>
    </div>
  );
}
