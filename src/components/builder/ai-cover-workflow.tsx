"use client";

import * as React from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import { pushToast } from "@/components/ui/toast";
import { persistCoverArtwork, saveAICoverToLibrary } from "@/lib/ai-cover-library";
import { getPolicyProfile } from "@/lib/constants";
import { withoutKeptCovers } from "@/lib/cover-composition";
import { getOpenPolicy, policyCraftScopeKey, policyCraftUrl, usePolicyCraftScope, whileThisPolicyIsOpen, type OpenPolicy } from "@/lib/policycraft-client-scope";
import { useBuilder } from "@/lib/store";
import type { PolicyCraftWorkspaceScope } from "@/lib/policycraft-access-types";
import type { CoverComposition, Policy } from "@/lib/types";

type AICoverResponse = { composition?: CoverComposition; error?: string };
type AICoverHandler = (composition: CoverComposition) => void | Promise<void>;

const pendingAICoverGenerations = new Map<string, Promise<CoverComposition>>();

function aiCoverGenerationKey(policy: Policy, scope: PolicyCraftWorkspaceScope | null): string {
  return JSON.stringify({ scope: policyCraftScopeKey(scope), policy: { ...withoutKeptCovers(policy), aiCoverComposition: undefined, activeCoverVariant: undefined } });
}

async function requestAICoverComposition(policy: Policy, scope: PolicyCraftWorkspaceScope | null): Promise<CoverComposition> {
  const response = await fetch(policyCraftUrl("/api/policycraft/ai-cover", scope), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ policy: withoutKeptCovers(policy) }),
    cache: "no-store",
  });
  const body = await response.json().catch(() => ({})) as AICoverResponse;
  if (!response.ok || !body.composition) throw new Error(body.error || "The AI cover could not be generated.");
  return persistCoverArtwork(body.composition, scope);
}

export function generateAICoverComposition(policy: Policy, scope = usePolicyCraftScope.getState().scope): Promise<CoverComposition> {
  const key = aiCoverGenerationKey(policy, scope);
  const pending = pendingAICoverGenerations.get(key);
  if (pending) return pending;
  const request = requestAICoverComposition(policy, scope).finally(() => pendingAICoverGenerations.delete(key));
  pendingAICoverGenerations.set(key, request);
  return request;
}

/** Covers on their way to the library: the preview and a download can both wait for the same one. */
const kept = new WeakSet<CoverComposition>();

/** Puts a cover whose policy was left in that policy's library, and says so wherever the user is now. */
async function keepForItsPolicy(composition: CoverComposition, policy: Policy, scope: PolicyCraftWorkspaceScope | null): Promise<void> {
  if (kept.has(composition)) return;
  kept.add(composition);
  const name = [getPolicyProfile(policy.policyType).label, policy.company.docNum].filter(Boolean).join(", ");
  try {
    await saveAICoverToLibrary(composition, policy.policyType, undefined, scope);
    pushToast(`The new cover for “${name}” is ready. You left that policy, so the cover is waiting there under Design, Cover, AI covers.`, "info", { duration: 15_000 });
  } catch {
    kept.delete(composition);
    pushToast(`The new cover for “${name}” is ready, but it could not be saved.`, "error", { duration: 120_000, action: { label: "Try again", onClick: () => void keepForItsPolicy(composition, policy, scope) } });
  }
}

/** Shows that a cover is being made, until the returned function is called or the policy it is for closes. */
export function showCoverGeneration(): () => void {
  const { beginAICoverGeneration, endAICoverGeneration } = useBuilder.getState();
  const closed = getOpenPolicy()?.closed;
  let shown = true;
  const end = () => {
    if (!shown) return;
    shown = false;
    closed?.delete(end);
    endAICoverGeneration();
  };
  beginAICoverGeneration();
  closed?.add(end);
  return end;
}

/** A cover belongs to the policy it was asked for. When that is no longer the open one, the library keeps it and nothing is applied. */
export async function generateAndApplyAICover(policy: Policy, onApply: AICoverHandler, scope = usePolicyCraftScope.getState().scope): Promise<CoverComposition> {
  const isOpen = whileThisPolicyIsOpen();
  const composition = await generateAICoverComposition(policy, scope);
  if (!isOpen()) {
    await keepForItsPolicy(composition, policy, scope);
    throw new Error("This policy is no longer open.");
  }
  await onApply(composition);
  return composition;
}

const coversBeingMade = new WeakMap<OpenPolicy, Promise<CoverComposition>>();

function makeCover(policy: Policy, onApply: AICoverHandler, scope: PolicyCraftWorkspaceScope | null): Promise<CoverComposition> {
  const open = getOpenPolicy();
  const request = generateAndApplyAICover(policy, onApply, scope).finally(() => { if (open && coversBeingMade.get(open) === request) coversBeingMade.delete(open); });
  if (open) coversBeingMade.set(open, request);
  return request;
}

/** The cover the user asks for with the button. */
export const generateRequestedAICover = makeCover;

/**
 * The cover the app makes by itself, for the preview or a download. The policy's text can change while a cover is
 * made, so whoever needs one meanwhile waits for that one, also when the user asked for it, and pays for no second.
 */
export function generateAutomaticAICover(policy: Policy, onApply: AICoverHandler, scope = usePolicyCraftScope.getState().scope): Promise<CoverComposition> {
  const open = getOpenPolicy();
  const running = open && coversBeingMade.get(open);
  if (running) return running;
  const end = showCoverGeneration();
  return makeCover(policy, onApply, scope).finally(end);
}

export function AICoverWorkflow({
  policy,
  onApply,
  onEdit,
}: {
  policy: Policy;
  onApply: AICoverHandler;
  /** Opens the AI cover in the cover editor. Offered as soon as one has been made. */
  onEdit?: () => void;
}) {
  const scope = usePolicyCraftScope((state) => state.scope);
  const [generated, setGenerated] = React.useState<CoverComposition | null>(null);
  const [generatedLibraryId, setGeneratedLibraryId] = React.useState<string | null>(null);
  const [generating, setGenerating] = React.useState(false);
  // Also while the app makes one by itself, or after this panel was closed and opened again.
  const busy = useBuilder((state) => state.isAICoverGenerating) || generating;
  const [savingLibrary, setSavingLibrary] = React.useState(false);
  const [error, setError] = React.useState("");
  const saved = policy.aiCoverComposition;
  const generatedNeedsSaving = Boolean(generated && !generatedLibraryId);

  const saveGenerated = React.useCallback(async (composition: CoverComposition) => {
    setSavingLibrary(true);
    try {
      const item = await saveAICoverToLibrary(composition, policy.policyType, undefined, scope);
      setGeneratedLibraryId(item.id);
      setError("");
    } finally {
      setSavingLibrary(false);
    }
  }, [policy.policyType, scope]);

  const generate = React.useCallback(async () => {
    setGenerating(true);
    setError("");
    setGenerated(null);
    setGeneratedLibraryId(null);
    const endGeneration = showCoverGeneration();
    try {
      const persisted = await generateRequestedAICover(policy, onApply, scope);
      setGenerated(persisted);
      try {
        await saveGenerated(persisted);
      } catch (cause) {
        setError(cause instanceof Error ? `${cause.message} Use Retry save to preserve this result.` : "The AI cover was generated but could not be saved to the library. Use Retry save to preserve this result.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The AI cover could not be generated.");
    } finally {
      setGenerating(false);
      endGeneration();
    }
  }, [onApply, policy, saveGenerated, scope]);

  const retrySave = React.useCallback(async () => {
    if (!generated) return;
    setError("");
    try {
      await saveGenerated(generated);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The AI cover could not be added to the library.");
    }
  }, [generated, saveGenerated]);

  return <section aria-label="AI cover workflow" className="pc-ai-cover-workflow" aria-busy={busy || savingLibrary}>
    <button data-cover-action="primary" type="button" disabled={busy || savingLibrary || generatedNeedsSaving} onClick={() => void generate()} className="pc-studio-ai-button">
      {busy || savingLibrary ? <RefreshCw size={15} aria-hidden="true" className="animate-spin" /> : <Sparkles size={15} aria-hidden="true" />}
      {busy ? "Generating…" : saved || generated ? "Generate another" : "Generate AI cover"}
    </button>
    {generated && onEdit && !busy ? <div className="pc-studio-pending">
      <p role="status">Your new cover is ready.</p>
      <button type="button" onClick={onEdit} className="pc-studio-button-secondary">Edit the new cover</button>
    </div> : null}
    {error ? <p role="alert" className="pc-studio-notice" data-tone="warning">{error}</p> : null}
    {generatedNeedsSaving ? <div className="pc-studio-pending">
      <p>Cover applied but not saved to the library yet.</p>
      <button data-cover-action="primary" type="button" disabled={busy || savingLibrary} onClick={() => void retrySave()} className="pc-studio-button-primary">Retry save</button>
    </div> : null}
  </section>;
}
