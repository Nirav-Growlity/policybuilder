"use client";

import * as React from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import { pushToast } from "@/components/ui/toast";
import { arrivingAICover, mayGenerateCoverAutomatically } from "@/components/builder/cover-editor-state";
import { AIRequestError } from "@/lib/ai/client";
import type { CoverMaker } from "@/lib/ai/policy-writer";
import { persistCoverArtwork, saveAICoverToLibrary } from "@/lib/ai-cover-library";
import { getPolicyProfile } from "@/lib/constants";
import { withoutKeptCovers } from "@/lib/cover-composition";
import { coverPictures, madeCoversChange, ownCoverPictures } from "@/lib/kept-ai-covers";
import { getOpenPolicy, policyCraftScopeKey, policyCraftUrl, usePolicyCraftScope, whileThisPolicyIsOpen, type OpenPolicy } from "@/lib/policycraft-client-scope";
import { openDraftVersion, savePendingChanges } from "@/lib/policycraft-navigation-flush";
import { useBuilder } from "@/lib/store";
import type { PolicyCraftWorkspaceScope } from "@/lib/policycraft-access-types";
import type { CoverComposition, Policy } from "@/lib/types";

type AICoverResponse = { composition?: CoverComposition; error?: string; code?: string };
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
  // Without a code of its own, this status means that the image service has no key.
  if (response.status === 503 && !body.code) throw new AIRequestError("AI covers are not available yet.", 503);
  if (!response.ok || !body.composition) throw new AIRequestError(body.error || "The AI cover could not be generated.", response.status);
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
    await keepAICoverInLibrary(composition, policy.policyType, scope);
    pushToast(`The new cover for “${name}” is ready. You left that policy, so the cover is waiting there under Design, Cover, AI covers.`, "info", { duration: 15_000 });
  } catch {
    kept.delete(composition);
    pushToast(`The new cover for “${name}” is ready, but it could not be saved.`, "error", { duration: 120_000, action: { label: "Try again", onClick: () => void keepForItsPolicy(composition, policy, scope) } });
  }
}

const keeping = new WeakMap<CoverComposition, Promise<{ id: string }>>();

/** Puts a cover in the library once, also when several places wait for the same one. After a failure it can be tried again. */
export function keepAICoverInLibrary(composition: CoverComposition, policyType: Policy["policyType"], scope: PolicyCraftWorkspaceScope | null): Promise<{ id: string }> {
  const running = keeping.get(composition);
  if (running) return running;
  const saving = saveAICoverToLibrary(composition, policyType, undefined, scope);
  keeping.set(composition, saving);
  saving.catch(() => keeping.delete(composition));
  return saving;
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

/**
 * The cover last paid for in each policy, being made or arrived, until that policy has a cover. It outlives the visit it
 * was asked for in, so coming back pays for no second. In memory only: a reload forgets it.
 */
const unusedCovers = new Map<string, Promise<CoverComposition>>();
/** The same, until the policy lists that cover as made for it. The user choosing a cover does not end this one. */
const unlistedCovers = new Map<string, Promise<CoverComposition>>();
const arrived = new WeakSet<Promise<CoverComposition>>();
const coverKey = (scope: PolicyCraftWorkspaceScope | null) => scope?.documentId ? `${policyCraftScopeKey(scope)}:${scope.documentId}` : "";

useBuilder.subscribe(({ policy }, before) => {
  if (policy === before.policy || !unusedCovers.size || mayGenerateCoverAutomatically({ policy, coverEditorOpened: false })) return;
  unusedCovers.delete(coverKey(usePolicyCraftScope.getState().scope));
});

/** Lists covers as made for the open policy. `before` is that policy from before one of them was applied to it. */
function recordMadeCovers(pictures: string[], before = useBuilder.getState().policy) {
  const { policy, updatePolicy } = useBuilder.getState();
  const change = madeCoversChange({ ...policy, madeAICovers: policy.madeAICovers ?? ownCoverPictures(before) }, pictures);
  if (change) updatePolicy(() => change);
}

/** Lists the cover that `making` gave as made for the open policy, which `key` stands for. */
function listMadeCover(key: string, making: Promise<CoverComposition>, cover: CoverComposition, before?: Policy) {
  recordMadeCovers(coverPictures(cover), before);
  if (unlistedCovers.get(key) === making) unlistedCovers.delete(key);
}

/**
 * A cover belongs to the policy it was asked for. When that was left, nothing is applied and the library keeps it, unless
 * the user is back in it by then. Whoever asked in the visit that ended is told so in both cases.
 */
export async function generateAndApplyAICover(policy: Policy, onApply: AICoverHandler, scope = usePolicyCraftScope.getState().scope): Promise<CoverComposition> {
  const isOpen = whileThisPolicyIsOpen();
  const key = coverKey(scope);
  const making = generateAICoverComposition(policy, scope);
  const forget = () => { if (unusedCovers.get(key) === making) unusedCovers.delete(key); };
  if (key) { unusedCovers.set(key, making); unlistedCovers.set(key, making); }
  making.then(() => arrived.add(making), () => { forget(); if (unlistedCovers.get(key) === making) unlistedCovers.delete(key); });
  const composition = await making;
  if (isOpen()) {
    const before = useBuilder.getState().policy;
    const applying = onApply(composition);
    // After it, so that whoever applies still finds the policy as it left it, and at once, so that one save has both.
    listMadeCover(key, making, composition, before);
    await applying;
    forget();
    return composition;
  }
  const now = usePolicyCraftScope.getState().scope;
  const isBack = coverKey(now) === key && openDraftVersion(now?.documentId) !== undefined;
  if (isBack) listMadeCover(key, making, composition);
  if (isBack && !useBuilder.getState().policy.aiCoverComposition) {
    // Shown until it is kept, or the AI covers panel would keep it as well. After a failure that panel does it later.
    const end = showCoverGeneration();
    await applyArriving(composition);
    await keepAICoverInLibrary(composition, policy.policyType, scope).catch(() => undefined);
    end();
  } else await keepForItsPolicy(composition, policy, scope);
  throw new Error(LEFT);
}

const coversBeingMade = new WeakMap<OpenPolicy, Promise<CoverComposition>>();

/** Whoever needs a cover for this policy meanwhile finds this one. */
function track(open: OpenPolicy | null, making: Promise<CoverComposition>): Promise<CoverComposition> {
  const request = making.finally(() => { if (open && coversBeingMade.get(open) === request) coversBeingMade.delete(open); });
  if (open) coversBeingMade.set(open, request);
  return request;
}

/** The cover the user asks for with the button. */
export function generateRequestedAICover(policy: Policy, onApply: AICoverHandler, scope: PolicyCraftWorkspaceScope | null): Promise<CoverComposition> {
  return track(getOpenPolicy(), generateAndApplyAICover(policy, onApply, scope));
}

const LEFT = "This policy is no longer open.";
const CHANGED = "This policy changed in another window. Reload it before continuing.";
const STILL_MAKING = "Another window is still making the cover for this policy. Try again in a few minutes.";
const OTHER_WINDOW_MS = 4 * 60_000;
const applyArriving: AICoverHandler = (cover) => useBuilder.getState().updatePolicy(() => arrivingAICover(useBuilder.getState(), cover));

/**
 * The AI cover saved with the policy, which another window can have made after this one opened it. Without one it fails
 * when another window saved the policy since: a cover made here could not be saved with it.
 */
async function storedAICover(scope: PolicyCraftWorkspaceScope): Promise<Policy | undefined> {
  let document: { lockVersion?: number; state?: { policy?: Policy } } | undefined;
  try {
    const response = await fetch(policyCraftUrl(`/api/policycraft/documents/${encodeURIComponent(scope.documentId!)}`, scope), { cache: "no-store" });
    if (response.ok) ({ document } = await response.json() as { document?: typeof document });
  } catch {
    return undefined;
  }
  const stored = document?.state?.policy;
  if (stored?.aiCoverComposition) return stored;
  const isNewer = () => Number(document?.lockVersion) > (openDraftVersion(scope.documentId) ?? Infinity);
  // It can be this window's own save, whose answer is still on its way.
  if (isNewer()) await savePendingChanges().catch(() => undefined);
  if (isNewer()) throw new Error(CHANGED);
  return undefined;
}

/** Makes the cover while no other window does so for the same policy. The next window finds it stored and pays for none. */
function makeAutomaticCover(open: OpenPolicy, scope: PolicyCraftWorkspaceScope): Promise<CoverComposition> {
  // Paid for in an earlier visit. It can arrive, and be applied, while this waits.
  const earlier = unusedCovers.get(coverKey(scope));
  const make = async () => {
    const stored = scope.documentId ? await storedAICover(scope) : undefined;
    if (getOpenPolicy() !== open) throw new Error(LEFT);
    if (stored) {
      const cover = stored.aiCoverComposition!;
      const { madeAICovers } = stored;
      if (madeAICovers) useBuilder.getState().updatePolicy((policy) => ({ madeAICovers: [...new Set([...madeAICovers, ...policy.madeAICovers ?? []])] }));
      else recordMadeCovers(ownCoverPictures(stored));
      await applyArriving(cover);
      return cover;
    }
    if (earlier) {
      const cover = await earlier;
      if (getOpenPolicy() !== open) throw new Error(LEFT);
      listMadeCover(coverKey(scope), earlier, cover);
      if (mayGenerateCoverAutomatically(useBuilder.getState())) await applyArriving(cover);
      return cover;
    }
    // The user can have chosen a cover while this one waited.
    if (!mayGenerateCoverAutomatically(useBuilder.getState())) throw new Error("This policy has a cover already, so no AI cover was made.");
    return generateAndApplyAICover(useBuilder.getState().policy, applyArriving, scope);
  };
  const { locks } = navigator;
  // Browsers only have locks on a secure address.
  if (!scope.documentId || !locks) return make();
  return new Promise((resolve, reject) => {
    const waiting = new AbortController();
    const patience = setTimeout(() => { waiting.abort(); reject(new Error(STILL_MAKING)); }, OTHER_WINDOW_MS);
    locks.request(`policycraft-cover:${scope.documentId}`, { signal: waiting.signal }, async () => {
      clearTimeout(patience);
      if (waiting.signal.aborted) return;
      const made = make();
      made.then(resolve, reject);
      let leave = () => {};
      const left = new Promise<void>((done) => { leave = done; });
      open.closed.add(leave);
      // The other window has to find it with the policy. After leaving, this policy gets no cover from here.
      await Promise.race([made.then(savePendingChanges), left]).finally(() => open.closed.delete(leave));
    }).catch(reject);
  });
}

/**
 * The cover the app makes by itself: for a new policy, the preview or a download. The policy's text can change while a
 * cover is made, so whoever needs one meanwhile waits for that one, also when the user asked for it, and pays for no
 * second. It is made from the policy as it is now, shown unless the user chose another cover, and kept in the library.
 */
export function generateAutomaticAICover(): Promise<CoverComposition> {
  const { scope } = usePolicyCraftScope.getState();
  const open = getOpenPolicy();
  if (!open || !scope) return Promise.reject(new Error(LEFT));
  const running = coversBeingMade.get(open);
  if (running) return running;
  const { policyType } = useBuilder.getState().policy;
  const end = showCoverGeneration();
  const request = track(open, makeAutomaticCover(open, scope));
  // A cover that does not reach the library is still in the policy, and the AI covers panel puts it there later.
  void request.then((cover) => keepAICoverInLibrary(cover, policyType, scope)).catch(() => undefined).finally(end);
  return request;
}

/** The cover of a policy that was just created waits for its turn. Whoever needs a cover before that waits for this one. */
function generateAICoverInTurn(turn: Promise<void>): Promise<CoverComposition> {
  const open = getOpenPolicy();
  if (!open) return Promise.reject(new Error(LEFT));
  const running = coversBeingMade.get(open);
  if (running) return running;
  const waiting: Promise<CoverComposition> = track(open, turn.then(() => {
    if (coversBeingMade.get(open) === waiting) coversBeingMade.delete(open);
    return generateAutomaticAICover();
  }));
  return waiting;
}

/** The AI cover that "Create policy" makes along with the sections. */
export const createdPolicyCover: CoverMaker = {
  wanted: () => mayGenerateCoverAutomatically(useBuilder.getState()),
  make: generateAICoverInTurn,
};

/**
 * For a cover asked for in an earlier visit to this policy: until it arrives it shows as being made here too, so nobody
 * asks for a second, and then it is listed as made for the policy. Returns what ends the showing.
 */
export function followEarlierCover(scope: PolicyCraftWorkspaceScope | null): (() => void) | undefined {
  const key = coverKey(scope);
  const making = unlistedCovers.get(key);
  if (!making) return undefined;
  const isOpen = whileThisPolicyIsOpen();
  const end = arrived.has(making) ? () => {} : showCoverGeneration();
  void making.then((cover) => { if (isOpen()) listMadeCover(key, making, cover); }).catch(() => undefined).finally(end);
  return end;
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
      const item = await keepAICoverInLibrary(composition, policy.policyType, scope);
      setGeneratedLibraryId(item.id);
      setError("");
    } finally {
      setSavingLibrary(false);
    }
  }, [policy.policyType, scope]);

  React.useEffect(() => followEarlierCover(scope), [scope]);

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
