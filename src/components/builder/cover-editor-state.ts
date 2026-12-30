import { normalizeCoverComposition } from "@/lib/cover-composition";
import { keepingOwnCovers, withAICover } from "@/lib/kept-ai-covers";
import type { CoverComposition, Policy } from "@/lib/types";
import type { PolicyValues } from "./cover-editor/policy-values";

export type CoverSlot = "manual" | "ai";

/** What undo steps through. */
export type CoverDoc = {
  composition: CoverComposition;
  /** Which of the policy's two covers this is. */
  slot: CoverSlot;
  /** The untouched template cover: nothing is saved for it. */
  standard: boolean;
  /** The layout of an AI cover that was applied last. Not saved: it only marks the card in the Designs panel. */
  layout?: { designId: string; paletteId?: string };
  /** Details of the policy itself that were changed from here, such as the company name. */
  values?: PolicyValues;
};

export type CoverHistory = { past: CoverDoc[]; present: CoverDoc; future: CoverDoc[] };

export const HISTORY_LIMIT = 100;

/** The policy fields the editor may change. */
export type CoverSnapshot = Pick<Policy, "coverComposition" | "aiCoverComposition" | "editedAICovers" | "madeAICovers" | "activeCoverVariant" | "coverChosen">;

const sameJson = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right);

export function sameDoc(left: CoverDoc, right: CoverDoc): boolean {
  return left.slot === right.slot && left.standard === right.standard && sameJson(left.values, right.values) && sameJson(left.composition, right.composition);
}

/** An authored cover in the form it is saved in. */
export function settledComposition(cover: CoverComposition): CoverComposition {
  // Once it has been through the editor it is no longer the AI's untouched result.
  const { generated, ...composition } = cover;
  void generated;
  const settled = normalizeCoverComposition({ ...composition, authored: true });
  if (!settled) throw new Error("This cover could not be saved.");
  return settled;
}

export function startHistory(doc: CoverDoc): CoverHistory {
  return { past: [], present: doc, future: [] };
}

export function commitDoc(history: CoverHistory, next: CoverDoc): CoverHistory {
  if (sameDoc(history.present, next)) return history;
  return { past: [...history.past.slice(1 - HISTORY_LIMIT), history.present], present: next, future: [] };
}

export function undoDoc(history: CoverHistory): CoverHistory {
  const previous = history.past.at(-1);
  return previous ? { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] } : history;
}

export function redoDoc(history: CoverHistory): CoverHistory {
  const [next, ...future] = history.future;
  return next ? { past: [...history.past, history.present], present: next, future } : history;
}

/** The policy fields that hold `doc`, and no others. */
export function coverFields(doc: CoverDoc): Partial<CoverSnapshot> {
  if (doc.slot === "ai") return { aiCoverComposition: doc.composition };
  // The template cover is a choice in itself, so it shows up straight away.
  return doc.standard ? { coverComposition: undefined, activeCoverVariant: "manual" } : { coverComposition: doc.composition };
}

/** Save and done: the cover becomes the one the document uses, and automatic AI covers leave it alone. */
export const chosenFields = (doc: CoverDoc): Partial<CoverSnapshot> => ({ activeCoverVariant: doc.slot, coverChosen: true });

/**
 * Writes one visit to the editor into the policy. Only what the edited cover
 * needs is touched, because the other cover can change meanwhile: an AI cover may
 * arrive. What a write replaces is remembered, so nothing written along the way
 * lingers once a later write does without it. An edited AI cover that this one
 * takes the place of is put away with the policy.
 */
export function createCoverWriter() {
  let before: Partial<CoverSnapshot> = {};
  return {
    /** The change that leaves exactly `fields` different from how the policy was. No fields put everything back. */
    write(current: CoverSnapshot, wanted: Partial<CoverSnapshot>): Partial<CoverSnapshot> {
      const replaced = { ...current, ...before };
      const fields = wanted.aiCoverComposition ? { ...wanted, ...withAICover(replaced, wanted.aiCoverComposition) } : wanted;
      const patch = { ...before, ...fields };
      before = Object.fromEntries((Object.keys(fields) as (keyof CoverSnapshot)[]).map((key) => [key, replaced[key]]));
      // Not part of what going back undoes: it says which covers were the policy's own, and going back keeps that true.
      return keepingOwnCovers(current, patch);
    },
    /** What is stored now is what going back returns to. */
    keep() {
      before = {};
    },
  };
}

/**
 * Automatic AI covers are for a policy whose cover nobody has looked at yet. They
 * stay away once the user has a cover of their own, or has opened the editor.
 */
export function mayGenerateCoverAutomatically({ policy, coverEditorOpened }: { policy: Policy; coverEditorOpened: boolean }): boolean {
  return !policy.aiCoverComposition && !policy.coverChosen && !policy.coverComposition?.authored && !coverEditorOpened;
}

/** Stores an AI cover that finished in the background, and shows it unless the user chose a cover meanwhile. */
export function arrivingAICover(state: { policy: Policy; coverEditorRequest: { variant: CoverSlot } | null }, composition: CoverComposition): Partial<Policy> {
  // The cover on the editor's canvas is newer than anything arriving now.
  if (state.coverEditorRequest?.variant === "ai") return {};
  const keepCurrent = state.policy.coverChosen || state.policy.coverComposition?.authored || state.coverEditorRequest;
  return { ...withAICover(state.policy, composition), ...(keepCurrent ? {} : { activeCoverVariant: "ai" as const }) };
}
