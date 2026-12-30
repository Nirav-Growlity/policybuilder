import { coverTextGround, coverTextInks, coverTextReadability, type CoverGround } from "@/lib/ai/cover-ground";
import { coverTextValue } from "@/lib/cover-composition";
import { coverContrast } from "@/lib/cover-gallery/palettes";
import { measurable } from "@/lib/cover-text-looks";
import { findTitle } from "@/lib/cover-text-styles/title";
import type { CoverComposition, CoverElement, CoverTextContent, CoverTextElement, Policy } from "@/lib/types";
import { changeText, hasPicture, isDetail, titleLayers, type Near } from "./follow-title";
import { findLayer } from "./layers";
import { NOTICED } from "./pushed-text";

/**
 * Other words for the title of a cover with a picture. Where a longer title
 * would run onto a part of the picture it cannot be read on, it stays near its
 * place instead. The size and place it had are kept, and every later wording is
 * laid out from there.
 */

export type TitlePage = { policy: Policy; composition: CoverComposition };
/** The title as it was before its words changed, and as it came out. */
export type TitleHome = { from: TitlePage; to: CoverComposition };

/** What has to be the same for the title to still be as it came out. Moving it is fine. */
const SHAPE = ["type", "role", "width", "height", "rotation", "fontFamily", "fontSize", "letterSpacing", "lineHeight", "align", "uppercase", "italic"] as const;
const same = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right);
const value = (element: CoverElement, key: string) => (element as unknown as Record<string, unknown>)[key];


/** The cover with its title, and the lines that made room for it, back in the size and place they had. What was changed about them since, such as a color, stays. */
function backHome({ composition }: TitlePage, { from, to }: TitleHome): TitlePage | null {
  const base = new Map<string, CoverElement>();
  const title = titleLayers(composition);
  for (const layer of composition.elements) {
    const before = findLayer(from.composition, layer.id), after = findLayer(to, layer.id);
    if (!before || !after) {
      if (title.includes(layer)) return null;
      continue;
    }
    if (!title.includes(layer) && !isDetail(layer) && same(before, after)) continue;
    if (SHAPE.some((key) => !same(value(layer, key), value(after, key)))) return null;
    const kept = [...new Set([...Object.keys(layer), ...Object.keys(before)])].flatMap((key) => {
      const found = key === "x" || key === "y" ? before[key] + (layer[key] - after[key])
        : key === "content" || (SHAPE as readonly string[]).includes(key) || same(value(layer, key), value(after, key)) ? value(before, key) : value(layer, key);
      return found === undefined ? [] : [[key, found]];
    });
    base.set(layer.id, { ...Object.fromEntries(kept), zIndex: layer.zIndex } as CoverElement);
  }
  return { policy: from.policy, composition: { ...composition, elements: composition.elements.map((element) => base.get(element.id) ?? element) } };
}

/**
 * How well a text can be read; 1 is enough. The title is judged without its
 * bands: they read anywhere, but row upon row of them hides the picture.
 */
function readability({ policy, composition }: TitlePage, element: CoverTextElement, ground: CoverGround, inTitle: boolean): number {
  if (!element.visible || !measurable(composition, element)) return 1;
  const under = coverTextGround(policy, composition, inTitle ? { ...element, highlight: undefined } : element, ground);
  return under ? Math.min(1, coverTextReadability(policy, composition, under)) : 1;
}

/** How far the title's letters stand out from what is mostly behind them, without the help of a shadow. */
function titleContrast({ policy, composition }: TitlePage, ground: CoverGround): number {
  return Math.min(...findTitle(composition).texts.flatMap((text) => {
    const under = coverTextGround(policy, composition, { ...text, highlight: undefined }, ground);
    return under ? coverTextInks(policy, composition, text).map((ink) => coverContrast(ink, under.colour)) : [];
  }));
}


/**
 * The cover with other words in the title, or null when this is no matter for
 * it: another text, or a cover without a picture. `free` is false for a title
 * whose size the user chose, which keeps that size.
 */
export function rewordTitle(page: TitlePage, ids: readonly string[], words: (element: CoverTextElement) => CoverTextContent, { home, ground, free }: { home?: TitleHome; ground: CoverGround | null; free: boolean }): { composition: CoverComposition; from: TitlePage } | null {
  const { policy, composition } = page;
  if (!hasPicture(composition) || !findTitle(composition).texts.some((text) => ids.includes(text.id))) return null;
  const from = (home && backHome(page, home)) ?? page;
  const wanted = new Map(composition.elements.flatMap((element) => element.type === "text" ? [[element.id, ids.includes(element.id) ? words(element) : element.content] as const] : []));
  const changed = from.composition.elements.filter((element): element is CoverTextElement => element.type === "text"
    && (!same(element.content, wanted.get(element.id)) || coverTextValue(from.policy, element) !== coverTextValue(policy, element))).map((element) => element.id);
  const lay = (near?: Near) => changeText(policy, from.composition, changed, (element) => ({ ...element, content: wanted.get(element.id)! }), from.policy, near);
  const usual = lay();
  if (!ground || !free) return { composition: usual, from };
  const titled = findTitle(from.composition).texts;
  const title = new Set(titled.map((text) => text.id));
  /** What the weakest text loses by its new place. Nothing when all read as they did. */
  const lost = (next: CoverComposition) => Math.max(0, ...next.elements.map((element) => {
    const was = findLayer(from.composition, element.id);
    if (element.type !== "text" || was?.type !== "text" || element === was) return 0;
    const score = readability({ policy, composition: next }, element, ground, title.has(element.id));
    return score >= 1 ? 0 : readability(from, was, ground, title.has(element.id)) - score;
  }));
  const banded = titled.some((text) => text.highlight && readability(from, text, ground, true) < 1);
  if (!banded && lost(usual) <= NOTICED) return { composition: usual, from };
  // Larger with the room above, unless the picture is worse to read on up there.
  const [rise, stay] = [lay("rise"), lay("stay")];
  const contrast = (next: CoverComposition) => titleContrast({ policy, composition: next }, ground);
  return { composition: lost(rise) <= Math.max(NOTICED, lost(stay)) && contrast(rise) >= Math.min(4.5, contrast(stay) * 0.9) ? rise : stay, from };
}
