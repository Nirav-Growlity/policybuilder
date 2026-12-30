"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { Edit3, RotateCcw, Trash2 } from "lucide-react";
import { PolicyCoverPreview } from "@/components/policy/policy-preview";
import { Modal } from "@/components/ui/modal";
import { toAuthoredCover } from "@/lib/authored-cover";
import { archiveAICover, fetchAICoverLibrary, persistCoverArtwork, saveAICoverToLibrary } from "@/lib/ai-cover-library";
import { getPolicyProfile } from "@/lib/constants";
import { aiCoverCards, cardChange, cardCover, coverCompositionsEqual, deletedCardChange, isUntouchedAICover, keepingOwnCovers, originalCardChange, ownCoverPictures, splitCoverCards, type AICoverCard } from "@/lib/kept-ai-covers";
import { policyCraftScopeKey, usePolicyCraftScope, whileThisPolicyIsOpen } from "@/lib/policycraft-client-scope";
import { useBuilder } from "@/lib/store";
import type { CoverLibraryItem } from "@/lib/types";
import styles from "./design-studio/design-studio.module.css";

export function AICoverLibraryPanel() {
  const { policy, updatePolicy, requestCoverEditFromDesign, isAICoverGenerating } = useBuilder();
  const scope = usePolicyCraftScope((state) => state.scope);
  const scopeKey = policyCraftScopeKey(scope);
  const [items, setItems] = React.useState<CoverLibraryItem[]>([]);
  const [itemsScopeKey, setItemsScopeKey] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState("");
  const [pendingDelete, setPendingDelete] = React.useState<{ id: string; scope: typeof scope; scopeKey: string } | null>(null);
  const [pendingOriginal, setPendingOriginal] = React.useState<{ id: string; scopeKey: string } | null>(null);
  const backfillAttempt = React.useRef("");
  const headingId = React.useId();

  const load = React.useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const nextItems = await fetchAICoverLibrary(policy.policyType, scope);
      if (policyCraftScopeKey(usePolicyCraftScope.getState().scope) === scopeKey) {
        setItems(nextItems);
        setItemsScopeKey(scopeKey);
      }
    } catch (cause) {
      if (policyCraftScopeKey(usePolicyCraftScope.getState().scope) === scopeKey) setError(cause instanceof Error ? cause.message : "The AI cover library could not be loaded.");
    } finally {
      if (policyCraftScopeKey(usePolicyCraftScope.getState().scope) === scopeKey) setLoading(false);
    }
  }, [policy.policyType, scope, scopeKey]);
  const scopedItems = React.useMemo(() => itemsScopeKey === scopeKey ? items : [], [items, itemsScopeKey, scopeKey]);
  // The library keeps what the AI made. This policy's own version of a cover, with the user's edits, goes before it everywhere.
  const { aiCoverComposition, editedAICovers, madeAICovers } = policy;
  const cards = React.useMemo(() => aiCoverCards(scopedItems, { aiCoverComposition, editedAICovers }), [aiCoverComposition, editedAICovers, scopedItems]);
  // The library has the covers of every policy of this type, so this policy's are told apart from the others.
  const { own, others } = splitCoverCards(cards, ownCoverPictures({ aiCoverComposition, editedAICovers, madeAICovers }));
  const { short } = getPolicyProfile(policy.policyType);
  // Until the library lists it, the new cover counts as being made.
  const making = isAICoverGenerating || busyId === "backfill";
  const isActive = (card: AICoverCard) => policy.activeCoverVariant === "ai" && card.current;
  // Drawn the way the editor opens them: older covers have boxes a little too narrow for their titles, which the browser would break again.
  const drawn = React.useMemo(() => new Map(cards.map((card) => [card.id, toAuthoredCover(policy, card.composition)])), [cards, policy]);
  const scopedLoading = loading || itemsScopeKey !== scopeKey;
  // The policy can change while a dialog is open, such as when a new cover arrives, so a dialog is about an id.
  const cardOf = (pending: { id: string; scopeKey: string } | null) => pending?.scopeKey === scopeKey ? cards.find((card) => card.id === pending.id) : undefined;
  const pendingDeleteCard = cardOf(pendingDelete);
  const pendingOriginalCard = cardOf(pendingOriginal);

  React.useEffect(() => {
    const frame = window.requestAnimationFrame(() => void load());
    return () => window.cancelAnimationFrame(frame);
  }, [load]);

  React.useEffect(() => {
    const composition = policy.aiCoverComposition;
    // A cover the user edited is theirs, not a lost AI result to put back in the library.
    // A cover being made is saved by whoever asked for it; saving it here as well would keep it twice.
    if (scopedLoading || isAICoverGenerating || !composition || !isUntouchedAICover(composition)) return;
    const key = JSON.stringify({ scopeKey, composition });
    if (backfillAttempt.current === key || scopedItems.some((item) => coverCompositionsEqual(item.composition, composition))) return;
    backfillAttempt.current = key;
    const backfillScope = scope;
    const backfillScopeKey = scopeKey;
    let active = true;
    void (async () => {
      setBusyId("backfill");
      try {
        const persisted = await persistCoverArtwork(composition, backfillScope);
        if (policyCraftScopeKey(usePolicyCraftScope.getState().scope) !== backfillScopeKey) return;
        if (!active) return;
        if (!coverCompositionsEqual(persisted, composition)) updatePolicy(() => ({ aiCoverComposition: persisted }));
        await saveAICoverToLibrary(persisted, policy.policyType, "Recovered AI cover", backfillScope);
        if (policyCraftScopeKey(usePolicyCraftScope.getState().scope) !== backfillScopeKey) return;
        if (active) await load();
      } catch (cause) {
        if (active && policyCraftScopeKey(usePolicyCraftScope.getState().scope) === backfillScopeKey) setError(cause instanceof Error ? `Current AI cover could not be added to the library: ${cause.message}` : "Current AI cover could not be added to the library.");
      } finally {
        if (active && policyCraftScopeKey(usePolicyCraftScope.getState().scope) === backfillScopeKey) setBusyId(null);
      }
    })();
    return () => { active = false; };
  }, [isAICoverGenerating, load, policy.aiCoverComposition, policy.policyType, scope, scopeKey, scopedItems, scopedLoading, updatePolicy]);

  const applyCover = (card: AICoverCard) => updatePolicy((current) => ({ ...keepingOwnCovers(current, cardChange(current, card)), activeCoverVariant: "ai", coverChosen: true }));

  const editCover = (card: AICoverCard) => requestCoverEditFromDesign("ai", card.current ? undefined : cardCover(card));

  const requestDelete = (card: AICoverCard) => {
    if (isActive(card)) {
      setError("Select Manual or another AI cover before deleting the active cover.");
      return;
    }
    if (card.item && !card.item.canDelete) return;
    setError("");
    setPendingDelete({ id: card.id, scope, scopeKey });
  };

  const forgetCover = (id: string) => updatePolicy((current) => keepingOwnCovers(current, deletedCardChange(current, scopedItems, id)));

  const deleteCover = async () => {
    const pending = pendingDelete;
    if (!pending) return;
    if (pending.scopeKey !== scopeKey || policyCraftScopeKey(usePolicyCraftScope.getState().scope) !== pending.scopeKey) {
      setPendingDelete(null);
      return;
    }
    const card = pendingDeleteCard;
    if (!card) return setPendingDelete(null);
    const { item } = card;
    if (isActive(card)) {
      setError("Select Manual or another AI cover before deleting the active cover.");
      setPendingDelete(null);
      return;
    }
    if (!item) {
      forgetCover(card.id);
      setPendingDelete(null);
      return;
    }
    if (!item.canDelete) return;
    const isOpen = whileThisPolicyIsOpen();
    setBusyId(card.id);
    setError("");
    try {
      await archiveAICover(item.id, pending.scope);
      if (policyCraftScopeKey(usePolicyCraftScope.getState().scope) === pending.scopeKey) {
        setItems((current) => current.filter((candidate) => candidate.id !== item.id));
        if (isOpen()) forgetCover(card.id);
        setPendingDelete(null);
      }
    } catch (cause) {
      if (policyCraftScopeKey(usePolicyCraftScope.getState().scope) === pending.scopeKey) setError(cause instanceof Error ? cause.message : "The AI cover could not be deleted.");
    } finally {
      setBusyId(null);
      if (policyCraftScopeKey(usePolicyCraftScope.getState().scope) !== pending.scopeKey) setPendingDelete(null);
    }
  };

  const backToOriginal = () => {
    if (pendingOriginalCard) updatePolicy((current) => keepingOwnCovers(current, originalCardChange(current, scopedItems, pendingOriginalCard.id)));
    setPendingOriginal(null);
  };

  const coverList = (list: AICoverCard[], labelledBy?: string) => <motion.ul layout aria-labelledby={labelledBy} className={styles.coverGrid}>
    <AnimatePresence initial={false}>
      {list.map((card, index) => {
        const { item } = card;
        const name = item?.name ?? "Your edited AI cover";
        const active = isActive(card);
        const busy = busyId === card.id;
        const locked = Boolean(item && !item.canDelete);
        return <motion.li layout key={card.id} initial={{ opacity: 0, y: 10, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.16 } }} transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1], delay: Math.min(index, 6) * 0.04 }} data-cover-selected={active ? "true" : "false"} data-cover-edited={card.edited || undefined} className={styles.coverCard}>
          <button type="button" onClick={() => applyCover(card)} disabled={active || busy} aria-pressed={active} aria-label={active ? `${name}, in use` : `Use ${name}`} className={styles.coverThumb}>
            <span data-ai-cover-preview className={styles.coverPreview}>
              <PolicyCoverPreview policy={{ ...policy, aiCoverComposition: drawn.get(card.id), activeCoverVariant: "ai" }} assetScope={scope} />
            </span>
            {active ? <motion.span layoutId="ai-cover-in-use" className={styles.coverRing} transition={{ type: "spring", stiffness: 520, damping: 38 }} /> : null}
          </button>
          <div className={styles.coverMeta}>
            <span className={styles.coverDate}>
              {active ? "In use" : item ? new Date(item.createdAt).toLocaleDateString() : null}
              {card.edited ? <span className={styles.coverEdited}>Edited</span> : null}
            </span>
            <span className={styles.iconActions}>
              {card.edited && item ? <button type="button" onClick={() => setPendingOriginal({ id: card.id, scopeKey })} disabled={busy} aria-label={`Use the original of ${name} again`} title="Use the original again" className={styles.iconAction}><RotateCcw size={14} aria-hidden="true" /></button> : null}
              <button type="button" onClick={() => editCover(card)} disabled={busy} aria-label={`Edit ${name}`} title="Edit" className={styles.iconAction}><Edit3 size={14} aria-hidden="true" /></button>
              <button data-cover-action="danger-text" type="button" onClick={() => requestDelete(card)} disabled={busy || active || locked} aria-label={`Delete ${name}`} title={active ? "Switch to another cover before deleting this one" : locked ? "Only the person who made this cover can delete it" : "Delete"} className={styles.iconAction} data-danger><Trash2 size={14} aria-hidden="true" /></button>
            </span>
          </div>
        </motion.li>;
      })}
    </AnimatePresence>
  </motion.ul>;

  return <div aria-label="Saved AI covers" role="region" aria-busy={scopedLoading || Boolean(busyId)} className={styles.coverLibrary}>
    {error && !pendingDelete ? <p role="alert" className={styles.notice} data-tone="warning">{error}</p> : null}
    {scopedLoading && error ? null : scopedLoading ? <div role="status" aria-label="Loading saved AI covers" className={styles.coverGrid}>
      {[0, 1].map((index) => <span key={index} className={styles.coverSkeleton} />)}
    </div> : <>
      {others.length ? <h4 id={`${headingId}-own`} className={styles.coverGroupTitle}>This policy</h4> : null}
      {own.length ? coverList(own, others.length ? `${headingId}-own` : undefined)
        : <p role={making ? "status" : undefined} className={styles.muted}>{making ? "The cover for this policy is being made." : others.length ? "No AI cover yet." : "Covers you generate are kept here so you can switch between them."}</p>}
      {others.length ? <>
        <div className={styles.coverGroupHead}>
          <h4 id={`${headingId}-others`} className={styles.coverGroupTitle}>Other {short} covers</h4>
          <p className={styles.muted}>Already saved from {short} policies in this organization. Using one doesn&apos;t make a new cover.</p>
        </div>
        {coverList(others, `${headingId}-others`)}
      </> : null}
    </>}
    {pendingOriginalCard ? <Modal open onClose={() => setPendingOriginal(null)} title="Use the original again?" description="Your changes to this cover in this policy will be removed. The original stays in the library." width={460}><div data-cover-dialog className="flex flex-col gap-2 sm:flex-row sm:justify-end"><button type="button" onClick={() => setPendingOriginal(null)} className="min-h-10 w-full rounded-lg px-3 text-[13px] sm:w-auto">Keep my changes</button><button data-cover-action="danger" type="button" onClick={backToOriginal} className="min-h-10 w-full rounded-lg bg-[var(--pc-error)] px-3 text-[13px] font-semibold text-[var(--pc-error-text)] sm:w-auto">Use the original</button></div></Modal> : null}
    {pendingDeleteCard ? <Modal open onClose={() => { if (!busyId) setPendingDelete(null); }} title="Delete AI cover?" description={!pendingDeleteCard.item ? "This edited cover is only in this policy. It cannot be brought back." : `Delete “${pendingDeleteCard.item.name}” from the AI cover library?${pendingDeleteCard.edited ? " Your changes to it in this policy are deleted too." : ""}`} width={460}><div data-cover-dialog>{error ? <p role="alert" className="mb-4 rounded-lg border border-[var(--pc-divider)] bg-[var(--pc-error-surface)] px-3 py-2 text-[13px] text-[var(--pc-error)]">{error}</p> : null}<div className="flex flex-col gap-2 sm:flex-row sm:justify-end"><button type="button" onClick={() => setPendingDelete(null)} disabled={busyId === pendingDeleteCard.id} className="min-h-10 w-full rounded-lg px-3 text-[13px] sm:w-auto">Cancel</button><button data-cover-action="danger" type="button" onClick={() => void deleteCover()} disabled={busyId === pendingDeleteCard.id} className="min-h-10 w-full rounded-lg bg-[var(--pc-error)] px-3 text-[13px] font-semibold text-[var(--pc-error-text)] disabled:opacity-50 sm:w-auto">{busyId === pendingDeleteCard.id ? "Deleting…" : "Delete cover"}</button></div></div></Modal> : null}
  </div>;
}
