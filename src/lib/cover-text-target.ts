import { findTitle } from "./cover-text-styles/title";
import { isLookText } from "./cover-text-looks";
import type { CoverComposition, CoverTextElement } from "./types";

/**
 * The text a style is meant for: the title, some of the other texts, or all of
 * it (`ids` is null). Locked text may be part of it, and stays as it is.
 */
export type CoverTextTarget = { title: boolean; ids: readonly string[] | null };

export const TITLE_TEXT: CoverTextTarget = { title: true, ids: [] };
export const ALL_TEXT: CoverTextTarget = { title: true, ids: null };

export const coverTargetKey = ({ title, ids }: CoverTextTarget) => `${title ? "title" : ""}|${ids ? [...ids].sort().join() : "*"}`;
export const isTitleOnly = ({ title, ids }: CoverTextTarget) => title && ids?.length === 0;

/** The other texts of a target, locked ones too. For all text only what shows. */
export function targetTexts(composition: CoverComposition, { ids }: CoverTextTarget): CoverTextElement[] {
  return composition.elements.filter(isLookText(composition)).filter((text) => ids ? ids.includes(text.id) : text.visible);
}

/** What can be styled of a target now: the title, or only looks for other texts. */
export function coverTextPlan(composition: CoverComposition, target: CoverTextTarget): { titled: boolean; ids: string[] } {
  const { texts } = findTitle(composition);
  return {
    // The styles for the title alone also give a cover a title it does not have. "All text" is what shows.
    titled: target.title && !texts.some((text) => text.locked) && (target.ids ? texts.length > 0 || isTitleOnly(target) : texts.some((text) => text.visible)),
    ids: targetTexts(composition, target).filter((text) => !text.locked).map((text) => text.id),
  };
}
