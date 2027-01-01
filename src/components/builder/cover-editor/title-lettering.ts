import { coverAssetIdFromReference } from "@/lib/cover-composition";
import { findTitle } from "@/lib/cover-text-styles/title";
import { coverTargetKey, isTitleOnly, targetTexts, type CoverTextTarget } from "@/lib/cover-text-target";
import type { CoverComposition, CoverElement } from "@/lib/types";
import type { EditorState } from "./editor-store";
import { withGroups } from "./layers";

/** Reading a cover's title and its other texts as things to style. */

/** The layers a text style replaces: the title's words and their accents. */
export function titleParts(composition: CoverComposition): CoverElement[] {
  const { texts, accents } = findTitle(composition);
  return [...texts, ...accents];
}

export const titleLocked = (composition: CoverComposition) => findTitle(composition).texts.some((text) => text.locked);

/** Whether everything selected belongs to the title. */
export function titleSelected(composition: CoverComposition, selection: readonly string[]): boolean {
  if (!selection.length) return false;
  const ids = new Set(withGroups(composition, titleParts(composition).map((part) => part.id)));
  return selection.every((id) => ids.has(id)) && titleParts(composition).some((part) => selection.includes(part.id));
}

/** What the text styles are for with this selection: its texts, and the whole title when any part of it is selected. Null without text. */
export function textTarget(composition: CoverComposition, selection: readonly string[]): CoverTextTarget | null {
  const title = titleParts(composition).some((part) => selection.includes(part.id));
  const ids = targetTexts(composition, { title: false, ids: selection }).map((text) => text.id);
  return title || ids.length ? { title, ids } : null;
}

/** The layers a target is about. */
export function targetLayers(composition: CoverComposition, target: CoverTextTarget): CoverElement[] {
  return [...(target.title ? titleParts(composition) : []), ...targetTexts(composition, target)];
}

/** The cover a style for these texts starts from: with them as they were before the last one, unless they changed since. */
export function styleSource({ history: { present: { composition } }, styled }: Pick<EditorState, "history" | "styled">, target: CoverTextTarget): CoverComposition {
  const last = styled[coverTargetKey(target)];
  if (!last || isTitleOnly(target)) return composition;
  if (last.after === composition) return last.before;
  // A title style moves other layers too, so there only the whole cover will do.
  if (target.title) return composition;
  const after = new Set<CoverElement>(targetTexts(last.after, target));
  const now = targetTexts(composition, target);
  if (now.length !== after.size || !now.every((text) => after.has(text))) return composition;
  const before = new Map(targetTexts(last.before, target).map((text) => [text.id, text]));
  return { ...composition, elements: composition.elements.map((element) => after.has(element) ? { ...before.get(element.id)!, zIndex: element.zIndex } : element) };
}

/** What to select once the title has another style: the same part of it, or all of it. */
export function titleSelection(before: CoverComposition, after: CoverComposition, selection: readonly string[]): string[] {
  const parts = titleParts(after);
  const role = selection.length === 1 ? before.elements.find((element) => element.id === selection[0])?.role : undefined;
  const same = role && role !== "titleAccent" ? parts.find((part) => part.role === role) : undefined;
  return same ? [same.id] : withGroups(after, parts.map((part) => part.id));
}

/** A second title on the page would be taken for the title itself, so copies are ordinary text. */
export function withoutTitleRoles(composition: CoverComposition, elements: readonly CoverElement[]): CoverElement[] {
  if (!findTitle(composition).texts.length) return [...elements];
  return elements.map((element) => {
    if (!element.role) return element;
    const plain = { ...element };
    delete plain.role;
    return plain;
  });
}

/** The stored picture of an AI cover, which the AI can look at again. */
export function aiArtwork(composition: CoverComposition): string | null {
  const id = composition.sourceTemplateId === "ai-generated" ? coverAssetIdFromReference(composition.background.assetId) : undefined;
  return id && !/^(data:|https?:|\/)/.test(id) ? id : null;
}
