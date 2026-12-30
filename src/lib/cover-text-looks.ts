/**
 * Ready-made looks for any text on a cover: dates, names and text the user
 * added. A look changes one layer's font, size, colours and effects and nothing
 * else: words, links, alignment and the number of layers stay. The title has
 * styles of its own (cover-text-styles.ts), and a set gives both at once.
 */
import { coverBandTone, onBand } from "./ai/cover";
import { coverTextGround, coverTextInks, coverTextReadability, readableCoverColour, type CoverGround, type CoverTextGround } from "./ai/cover-ground";
import { coverTextValue, normalizeCoverComposition } from "./cover-composition";
import { LOOK_FOR_STYLE, TEXT_LOOKS, type CoverTextLook } from "./cover-text-looks/looks";
import { LEAST_PT, fitting, largeEnough, lettersOf, neighbours, suitsWords, touches, withoutEffects } from "./cover-text-looks/setting";
import { applyCoverTextStyle } from "./cover-text-styles";
import { behindText, deriveColours } from "./cover-text-styles/colours";
import { MM, bandHeight, bandPadding, isDark, onGround } from "./cover-text-styles/kit";
import { findTitle } from "./cover-text-styles/title";
import type { CoverTextBox, CoverTextColours } from "./cover-text-styles/types";
import type { CoverComposition, CoverElement, CoverTextElement, Policy } from "./types";

export type { CoverTextLook } from "./cover-text-looks/looks";

export const coverTextLooks: readonly CoverTextLook[] = TEXT_LOOKS;
/** Fits any text that a cover can hold. */
const PLAIN_LOOK = "clean";

export type CoverLookColours = Pick<CoverTextColours, "letters" | "accent" | "second">;

export type CoverTextLookOptions = {
  /** Used where they read; a shade of them where they do not. */
  colours?: Partial<CoverLookColours>;
  /** The page's pixels, with the pictures and logos on it. Without them the ground is inferred from the layers. */
  ground?: CoverGround | null;
};

/** Text a look can be given: everything but the title. */
export const isLookText = (composition: CoverComposition) => {
  const title = new Set<CoverElement>(findTitle(composition).texts);
  return (element: CoverElement): element is CoverTextElement => element.type === "text" && !element.role && !title.has(element);
};

type Dressed = { texts: CoverTextElement[]; largeEnough: boolean };

/** The texts at the same size next to each other as now, in this look's font. */
function sized(policy: Policy, composition: CoverComposition, texts: readonly CoverTextElement[], look: CoverTextLook): Dressed {
  const fittings = texts.map((text) => fitting(policy, composition, text, look));
  // One that has to be smaller to fit takes the others along, or the date would outgrow the name.
  const share = Math.min(...fittings.map(({ most, wanted }) => most / wanted));
  const sizes = fittings.map(({ wanted, most }) => Math.min(most, Math.max(4, Math.floor(wanted * share * 2 + 1e-6) / 2)));
  return {
    texts: fittings.map((item, index) => item.at(sizes[index])),
    largeEnough: fittings.every((item, index) => largeEnough(look, item, sizes[index]) && suitsWords(policy, look, item.before)),
  };
}

/** Whether the pixels behind a text are the ones that print: a picture over a shape is not part of a measured ground. */
export function measurable(composition: CoverComposition, text: CoverElement): boolean {
  const below = composition.elements.slice(0, composition.elements.indexOf(text)).filter((element) => element.visible);
  return !below.some((element, index) => (element.type === "image" || element.type === "logo") && touches(element, text)
    && below.slice(0, index).some((other) => other.type === "shape" && touches(other, element)));
}

/** Another colour for the letters, in whichever way the look draws them. */
export function recoloured(element: CoverTextElement, from: string, to: string): CoverTextElement {
  const swap = (color: string) => color === from ? to : color;
  return {
    ...element, color: swap(element.color),
    ...(element.gradient ? { gradient: { from: swap(element.gradient.from), to: swap(element.gradient.to) } } : {}),
    ...(element.outline ? { outline: { ...element.outline, color: swap(element.outline.color) } } : {}),
  };
}

/** The texts small enough for a band on each row, all by the same share. */
function roomForBands(policy: Policy, texts: readonly CoverTextElement[]): CoverTextElement[] {
  const share = Math.min(1, ...texts.map((text) => text.fontSize * MM * text.lineHeight / bandHeight(policy, text)));
  return share === 1 ? [...texts] : texts.map((text) => {
    const fontSize = Math.max(Math.min(LEAST_PT, text.fontSize), Math.floor(text.fontSize * share * 2) / 2);
    return { ...text, fontSize, lineHeight: Math.min(3, Math.floor(text.fontSize * text.lineHeight / fontSize * 1000) / 1000) };
  });
}

const put = (composition: CoverComposition, elements: readonly CoverTextElement[]): CoverComposition => {
  const own = new Map(elements.map((element) => [element.id, element]));
  return { ...composition, elements: composition.elements.map((element) => own.get(element.id) ?? element) };
};

/**
 * Texts of one colour as they are when that reads on these pixels, else in a
 * shade of it or of `own` that does, else on a calm band.
 */
export function readableOn(policy: Policy, composition: CoverComposition, texts: readonly CoverTextElement[], ground: CoverGround, own: string): CoverTextElement[] {
  const grounds = (elements: readonly CoverTextElement[]): CoverTextGround[] => {
    const page = put(composition, elements);
    return elements.flatMap((element) => coverTextGround(policy, page, element, ground) ?? []);
  };
  const reads = (elements: readonly CoverTextElement[]) => grounds(elements).every((item) => coverTextReadability(policy, composition, item) >= 1);
  if (reads(texts)) return [...texts];
  const under = grounds(texts);
  let shaded = [...texts];
  for (const ink of new Set(coverTextInks(policy, composition, texts[0]))) {
    const { colour } = readableCoverColour(ink, under, Boolean(texts[0].shadow), own);
    shaded = shaded.map((text) => recoloured(text, ink, colour));
  }
  if (reads(shaded)) return shaded;
  const tone = coverBandTone(policy, own);
  return roomForBands(policy, shaded).map((text) => onBand(policy, text, tone));
}

/** Lines that stand together in one colour that reads behind all of them. */
function painted(policy: Policy, composition: CoverComposition, before: readonly CoverTextElement[], texts: readonly CoverTextElement[], look: CoverTextLook, { colours, ground }: CoverTextLookOptions): CoverTextElement[] {
  const pixels = ground && before.every((text) => measurable(composition, text)) ? ground : null;
  const plain = pixels ? put(composition, before.map(withoutEffects)) : composition;
  const measured = pixels ? before.map((text) => coverTextGround(policy, plain, withoutEffects(text), pixels)?.colour) : [];
  const behind = before.map((text, index) => measured[index] ?? behindText(composition, text, lettersOf(policy, text)));
  const box: CoverTextBox = lettersOf(policy, before[0]);
  const given = Object.fromEntries(Object.entries(colours ?? {}).filter(([, value]) => value));
  const own = deriveColours(policy, composition, box, behind[0]);
  const paint = look.paint({ ...own, ...given }, Math.min(...texts.map((text) => text.fontSize)));

  let dressed = texts.map((text): CoverTextElement => {
    const item: CoverTextElement = { ...text, ...paint };
    return item.highlight ? { ...item, highlight: { ...item.highlight, padding: bandPadding(policy, item, item.highlight.padding) } } : item;
  });
  // On a band the letters read whatever is behind it.
  if (paint.highlight) return dressed;
  if (!pixels) {
    for (const color of new Set(behind)) for (const ink of new Set(coverTextInks(policy, composition, dressed[0]))) {
      const readable = onGround(ink, color, Math.min(...dressed.map((text) => text.fontSize)));
      if (readable !== ink) dressed = dressed.map((text) => recoloured(text, ink, readable));
    }
    return dressed;
  }
  return readableOn(policy, composition, dressed, pixels, own.letters);
}

/** The texts in this look, or the reason why they cannot have it. */
function dress(policy: Policy, composition: CoverComposition, texts: readonly CoverTextElement[], look: CoverTextLook, options: CoverTextLookOptions): CoverTextElement[] | null {
  if (!texts.length) return null;
  const set = sized(policy, composition, texts, look);
  if (!set.largeEnough) return null;
  const after = new Map(set.texts.map((text) => [text.id, text]));
  return neighbours(policy, texts).flatMap((cluster) => {
    // Light text beside dark text stands on another ground, so those do not share a colour.
    const tone = (text: CoverTextElement) => isDark(behindText(composition, text, lettersOf(policy, text)));
    return [true, false].map((dark) => cluster.filter((text) => tone(text) === dark)).filter((part) => part.length)
      .flatMap((part) => painted(policy, composition, part, part.map((text) => after.get(text.id)!), look, options));
  });
}

function replaced(composition: CoverComposition, texts: readonly CoverTextElement[]): CoverComposition {
  const after = new Map(texts.map((text) => [text.id, text]));
  return normalizeCoverComposition({ ...composition, elements: composition.elements.map((element) => after.get(element.id) ?? element) })!;
}

/** The texts of these that a look may change. */
function chosen(composition: CoverComposition, ids?: readonly string[]): CoverTextElement[] {
  if (!composition.authored) return [];
  return composition.elements.filter(isLookText(composition)).filter((text) => !text.locked && (ids ? ids.includes(text.id) : text.visible));
}

/** The looks that print well on these texts, at the size and in the room they have. */
export function coverTextLooksFor(policy: Policy, composition: CoverComposition, ids: readonly string[]): CoverTextLook[] {
  const texts = chosen(composition, ids);
  return texts.length ? coverTextLooks.filter((look) => sized(policy, composition, texts, look).largeEnough) : [];
}

/**
 * The cover with these texts in this look, in the places they have now. Text
 * that is locked or part of the title stays as it is. When the look does not
 * exist or is too small for one of the texts, the cover comes back unchanged.
 */
export function applyCoverTextLook(policy: Policy, composition: CoverComposition, ids: readonly string[], lookId: string, options: CoverTextLookOptions = {}): CoverComposition {
  const look = coverTextLooks.find((item) => item.id === lookId);
  const texts = look ? dress(policy, composition, chosen(composition, ids), look, options) : null;
  return texts ? replaced(composition, texts) : composition;
}

export type CoverTextSetOptions = CoverTextLookOptions & {
  /** Only these of the other texts; all that show when left out. */
  ids?: readonly string[];
  /** Another look than the one that goes with the title style. */
  lookId?: string;
  /** Sets the title, when it is more than the plain style. */
  title?: (policy: Policy, composition: CoverComposition) => CoverComposition;
};

/**
 * The title in this style and the other text in the look that goes with it. A
 * locked title, or none, leaves only the other text to set.
 */
export function applyCoverTextSet(policy: Policy, composition: CoverComposition, styleId: string, { ids, lookId = LOOK_FOR_STYLE[styleId], title, ...options }: CoverTextSetOptions = {}): CoverComposition {
  const { texts } = findTitle(composition);
  const free = texts.some((text) => ids ? true : text.visible) && !texts.some((text) => text.locked);
  const titled = !free ? composition : title ? title(policy, composition) : applyCoverTextStyle(policy, composition, styleId);
  const looks = [lookId, PLAIN_LOOK].flatMap((id) => coverTextLooks.find((look) => look.id === id) ?? []);
  const others = chosen(titled, ids);
  // One by one, so a long line of small print does not make the company name small.
  const dressed = neighbours(policy, others).flatMap((cluster) => {
    for (const look of looks) {
      const set = dress(policy, titled, cluster, look, options);
      if (set) return set;
    }
    return [];
  });
  return dressed.length ? replaced(titled, dressed) : titled;
}

/** Whether a cover has text besides the one that is styled, so "All text" says something else. */
export function coverTextCount(policy: Policy, composition: CoverComposition): number {
  const shown = composition.elements.filter((element) => isLookText(composition)(element) && element.visible && coverTextValue(policy, element).trim()).length;
  return shown + (findTitle(composition).texts.some((text) => text.visible) ? 1 : 0);
}
