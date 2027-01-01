import type { CoverGround } from "@/lib/ai/cover-ground";
import { coverTextGround, coverTextInks, coverTextReadability, readableCoverColour, settleGroup } from "@/lib/ai/cover-ground";
import { coverBandTone } from "@/lib/ai/cover";
import { getCoverTextPresentation } from "@/lib/cover-composition";
import { measurable, readableOn, recoloured } from "@/lib/cover-text-looks";
import { lettersOf } from "@/lib/cover-text-looks/setting";
import { deriveColours } from "@/lib/cover-text-styles/colours";
import { isDark } from "@/lib/cover-text-styles/kit";
import { findTitle } from "@/lib/cover-text-styles/title";
import type { CoverComposition, CoverTextElement, Policy } from "@/lib/types";

type Page = { policy: Policy; composition: CoverComposition };

/** A little less is not seen. */
export const NOTICED = 0.05;

/**
 * Text that made room for a longer title, and the title itself, may stand on
 * another part of the picture. What reads worse there than before, and not well
 * enough, gets a color that does; all other text, and text the user locked,
 * stays as it is. `own` are the layers the change itself was about.
 */
export function settlePushedText(before: Page, after: Page, own: readonly string[], ground: CoverGround | null): CoverComposition {
  const { policy, composition } = after;
  if (!ground || composition === before.composition) return composition;
  const known = new Map(before.composition.elements.map((element) => [element.id, element]));
  const title = new Set(findTitle(composition).texts.map((text) => text.id));
  const under = (page: Page, text: CoverTextElement) => coverTextGround(page.policy, page.composition, text, ground);
  const reads = (page: Page, text: CoverTextElement) => {
    const found = under(page, text);
    return found ? Math.min(1, coverTextReadability(page.policy, page.composition, found)) : 1;
  };
  const inks = (page: Page, text: CoverTextElement) => JSON.stringify([coverTextInks(page.policy, page.composition, text), text.shadow || false]);
  /** Elsewhere than it was. A title starts at the same place when it only gets longer. */
  const moved = (text: CoverTextElement, was: CoverTextElement) => Math.abs(text.y - was.y) >= 0.05
    || (title.has(text.id) && (text.height !== was.height || text.width !== was.width || text.fontSize !== was.fontSize));
  const groups = new Map<string, CoverTextElement[]>();
  for (const text of composition.elements) {
    const was = known.get(text.id);
    if (text.type !== "text" || was?.type !== "text" || text.locked || !text.visible || own.includes(text.id) || !moved(text, was)) continue;
    // A color the user has just chosen stays.
    if (!measurable(composition, text) || inks(before, was) !== inks(after, text)) continue;
    const now = reads(after, text);
    if (now >= 1 || now >= reads(before, was) - NOTICED) continue;
    const key = title.has(text.id) ? text.id : inks(after, text);
    groups.set(key, [...groups.get(key) ?? [], text]);
  }
  if (!groups.size) return composition;
  const settled = new Map([...groups.values()].flatMap((texts) => {
    const [first] = texts;
    const { letters } = deriveColours(policy, composition, lettersOf(policy, first), under(after, first)!.colour);
    const changed = title.has(first.id) ? [settledTitle(after, first, ground, letters)]
      : first.gradient || first.outline || first.highlight ? readableOn(policy, composition, texts, ground, letters)
        : settleGroup(policy, composition, texts, ground, letters, coverBandTone(policy, letters));
    return changed.map((text) => [text.id, text] as const);
  }));
  return { ...composition, elements: composition.elements.map((element) => settled.get(element.id) ?? element) };
}

/** A part of the title in colors that read, with the soft shadow where no color does it alone. Never on a band: that is a style of its own. */
function settledTitle({ policy, composition }: Page, text: CoverTextElement, ground: CoverGround, own: string): CoverTextElement {
  const under = coverTextGround(policy, composition, text, ground)!;
  let best = { text, score: coverTextReadability(policy, composition, under) };
  for (const shadow of text.shadow === true ? [true] : [false, true]) {
    const inks = coverTextInks(policy, composition, text).map((ink) => ({ ink, ...readableCoverColour(ink, [under], shadow, own) }));
    const next = inks.reduce((item, { ink, colour }) => recoloured(item, ink, colour), shadow ? { ...text, shadow: true } : text);
    // The shadow is black, and some effects print without one.
    if (shadow && text.shadow !== true && (inks.some(({ colour }) => isDark(colour)) || !getCoverTextPresentation(next, composition).textShadow)) continue;
    const score = Math.min(...inks.map((item) => item.score));
    if (score > best.score) best = { text: next, score };
    if (score >= 1) break;
  }
  return best.text;
}
