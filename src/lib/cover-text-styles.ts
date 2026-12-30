/**
 * Ready-made lettering for cover titles. Each style sets the title as ordinary
 * text layers linked to the policy, with real shapes for its accents, so
 * everything stays editable.
 */
import { COVER_MAX_ELEMENTS, normalizeCoverComposition } from "./cover-composition";
import { deriveColours } from "./cover-text-styles/colours";
import { TEXT_STYLES } from "./cover-text-styles/styles";
import { clearDetails, findTitle, titleBox, titleContent } from "./cover-text-styles/title";
import type { CoverTextBox, CoverTextColours, CoverTextStyle } from "./cover-text-styles/types";
import type { CoverComposition, CoverElement, Policy } from "./types";

export type { CoverTextBox, CoverTextColours, CoverTextStyle, CoverTextStyleInput } from "./cover-text-styles/types";

export const coverTextStyles: readonly CoverTextStyle[] = TEXT_STYLES;

/** The colours a style would use on this cover. For a picture they are inferred; pass your own if you can see it. */
export function coverTextColours(policy: Policy, composition: CoverComposition): CoverTextColours {
  const { texts, accents } = findTitle(composition);
  return deriveColours(policy, composition, titleBox(policy, composition, [...texts, ...accents]));
}

/**
 * The cover with its title set in this style, in the place it has now. The
 * user's own layers stay as they are. An unknown style, a cover that is not
 * authored and a locked title come back unchanged.
 */
export function applyCoverTextStyle(policy: Policy, composition: CoverComposition, styleId: string, options: { colours?: Partial<CoverTextColours>; box?: CoverTextBox } = {}): CoverComposition {
  const style = coverTextStyles.find((item) => item.id === styleId);
  if (!style || !composition.authored) return composition;
  const { texts, accents } = findTitle(composition);
  if (texts.some((text) => text.locked)) return composition;

  const box = titleBox(policy, composition, [...texts, ...accents], options.box);
  const given = Object.fromEntries(Object.entries(options.colours ?? {}).filter(([, value]) => value));
  const colours: CoverTextColours = { ...deriveColours(policy, composition, box, options.colours?.behind), ...given };
  const zIndex = texts.length ? Math.min(...texts.map((text) => text.zIndex)) : Math.max(0, ...composition.elements.map((element) => element.zIndex));
  // A hidden title gets the style too, and stays hidden.
  const visible = !texts.length || texts.some((text) => text.visible);
  const align = (texts.find((text) => text.role === "titleLast") ?? texts[0])?.align ?? "left";
  const built = style.build({ policy, title: titleContent(policy, texts), colours, box, align }).map((element): CoverElement => ({ ...element, zIndex, visible }));

  const replaced = new Set<CoverElement>([...texts, ...accents.filter((accent) => !accent.locked)]);
  const at = composition.elements.findIndex((element) => replaced.has(element));
  const kept = composition.elements.filter((element) => !replaced.has(element));
  const before = at < 0 ? kept.length : composition.elements.slice(0, at).filter((element) => !replaced.has(element)).length;
  // A layer of the user's may hold an id a style uses.
  const taken = new Set(kept.map((element) => element.id));
  const named = built.map((element) => {
    let { id } = element;
    for (let copy = 2; taken.has(id); copy += 1) id = `${element.id}-${copy}`;
    return { ...element, id };
  });
  if (kept.length + named.length > COVER_MAX_ELEMENTS) return composition;
  const elements = clearDetails([...kept.slice(0, before), ...named, ...kept.slice(before)], box, Boolean(composition.background.assetId));
  return normalizeCoverComposition({ ...composition, elements })!;
}
