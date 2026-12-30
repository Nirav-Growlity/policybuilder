import { coverFontHasBold, coverTextValue } from "../cover-composition";
import { TALL_LINE, coverFallbackFont, coverFontRuns, coverLetterMetrics, coverTextLines, hasTallMarks, measureCoverTextMm, resolveCoverTextLayout } from "../cover-renderer";
import { MM, clamp, elementBounds, largestSize } from "../cover-text-styles/kit";
import type { CoverTextBox } from "../cover-text-styles/types";
import type { CoverComposition, CoverElement, CoverTextElement, Policy } from "../types";
import type { CoverTextLook } from "./looks";

/**
 * Setting a text in a look: how large, how wide and on which rows. A text keeps
 * its rows, so nothing under it ever has to move. Lengths are mm, sizes pt.
 */

const AUTHORED = { sourceTemplateId: "custom", authored: true } as const;
/** Text is not widened past this distance from the page edge, */
const MARGIN = 12;
/** nor nearer than this to what stands beside it. */
const GAP = 2;
const PAGE_WIDTH = 210;
/** Text is not made smaller than this to fit, unless it was smaller already. */
export const LEAST_PT = 7.5;
/** Capitals look as large as small letters at this share of their height. */
const CAPITALS = 0.82;
/** Narrow letters look smaller than they are tall, by this factor. */
const NARROW: Readonly<Record<string, number>> = { Oswald: 1.16 };
/** A look that is a hair too wide gives up some size before it takes more of the page. */
const CLOSE = 0.92;

const words = (value: string) => value.split(/\s+/).filter(Boolean);
const halfDown = (value: number) => Math.floor(value * 2 + 1e-6) / 2;
const inCapitals = (value: string) => value === value.toUpperCase() && value !== value.toLowerCase();

export function layoutOf(policy: Policy, element: CoverTextElement) {
  return resolveCoverTextLayout(coverTextValue(policy, element), element, AUTHORED);
}

/** Every look asks this again for every text around it, and layers never change in place. */
const letters = new WeakMap<CoverTextElement, { policy: Policy; box: CoverTextBox }>();

/** Where the letters stand, without the empty room in their box. */
export function lettersOf(policy: Policy, element: CoverTextElement): CoverTextBox {
  const known = letters.get(element);
  if (known?.policy === policy) return known.box;
  const layout = layoutOf(policy, element);
  const lines = coverTextLines(element, layout);
  const left = Math.min(...lines.map((line) => line.x));
  const box = { x: element.x + left, y: element.y + layout.offsetMm, width: Math.max(...lines.map((line) => line.x + line.width)) - left, height: layout.contentHeightMm };
  letters.set(element, { policy, box });
  return box;
}

/** Letters of another script are drawn by the same borrowed font in every look. About their height, in em. */
const OTHER_SCRIPT = 0.54;
/** The start of a long text says enough about its letters. */
const SAMPLE = 200;

/** How tall the letters look, in em: each as the font that really draws it has it. */
function heightOf(font: string, value: string): number {
  const capitals = inCapitals(value);
  const height = (name: string) => {
    const { capital, small } = coverLetterMetrics(name);
    return (capitals ? capital * CAPITALS : small) / (NARROW[name] ?? 1);
  };
  const heights = coverFontRuns(value.slice(0, SAMPLE), font).flatMap(({ text, missing }) =>
    (text.match(/\p{L}/gu) ?? []).map((letter) => /\p{Script=Latin}/u.test(letter) ? height(missing ? coverFallbackFont(font) : font) : OTHER_SCRIPT));
  return heights.length ? heights.reduce((sum, item) => sum + item, 0) / heights.length : height(font);
}

/** The free part of the page beside a text, from its own sides outwards. */
function roomBeside(policy: Policy, composition: CoverComposition, element: CoverTextElement): { left: number; right: number } {
  const own = lettersOf(policy, element);
  let left = MARGIN;
  let right = PAGE_WIDTH - MARGIN;
  for (const other of composition.elements) {
    if (other === element || !other.visible) continue;
    const area = other.type === "text" && !other.rotation ? lettersOf(policy, other) : elementBounds(other);
    if (area.y >= own.y + own.height - 0.2 || area.y + area.height <= own.y + 0.2 || !area.width) continue;
    const end = area.x + area.width;
    // A label or panel holds its text in; anything else only keeps it off.
    if (area.x <= own.x + 0.2 && end >= own.x + own.width - 0.2) {
      if (other.type !== "shape") continue;
      left = Math.max(left, area.x + GAP);
      right = Math.min(right, end - GAP);
    } else if (area.x >= own.x + own.width - 0.2) right = Math.min(right, area.x - GAP);
    else if (end <= own.x + 0.2) left = Math.max(left, end + GAP);
  }
  return { left: Math.min(left, element.x), right: Math.max(right, element.x + element.width) };
}

/** The widest this text may get, growing only on the sides its alignment leaves free. */
function widest(policy: Policy, composition: CoverComposition, element: CoverTextElement): number {
  if (element.rotation) return element.width;
  const { left, right } = roomBeside(policy, composition, element);
  if (element.align === "left") return right - element.x;
  if (element.align === "right") return element.x + element.width - left;
  const middle = element.x + element.width / 2;
  return Math.max(element.width, 2 * Math.min(middle - left, right - middle));
}

const EFFECTS = ["shadow", "gradient", "outline", "hollow", "offsetShadow", "highlight", "uppercase"] as const;

/** The text without the lettering of an earlier look. */
export function withoutEffects(element: CoverTextElement): CoverTextElement {
  const plain = { ...element };
  for (const effect of EFFECTS) delete plain[effect];
  return plain;
}

/** A text in the look's font, waiting for its size. */
export type Fitting = {
  before: CoverTextElement;
  /** The size that looks as large as the text does now, and the largest one that fits. */
  wanted: number;
  most: number;
  /** The text at a size, in its box. */
  at(size: number): CoverTextElement;
};

export function fitting(policy: Policy, composition: CoverComposition, before: CoverTextElement, look: CoverTextLook): Fitting {
  const { face } = look;
  const plain = withoutEffects(before);
  const dressed: CoverTextElement = {
    ...plain, fontFamily: face.font, bold: Boolean(face.bold) && coverFontHasBold(face.font), italic: Boolean(face.italic), underline: false, ...(face.caps ? { uppercase: true } : {}),
  };
  const now = layoutOf(policy, before);
  const shown = coverTextValue(policy, before);
  const value = coverTextValue(policy, dressed);
  const count = now.lines.length;
  const whole = words(now.lines.join(" ")).length === words(shown).length;
  // Not lower than the marks of the script need, unless the text was lower already.
  const tall = hasTallMarks(shown);
  const tight = tall ? Math.max(look.tight, Math.min(TALL_LINE, before.lineHeight)) : look.tight;

  /** The row a line has now. A single line may use all of a taller box. */
  const row = before.fontSize * before.lineHeight;
  const room = count === 1 ? Math.max(row, before.height / MM) : row;
  // Space between the letters would tear the marks of these scripts off them.
  const spacing = (size: number) => Math.round(clamp((tall ? 0 : face.track ?? 0) * size, -2, 20) * 100) / 100;
  const sized = (size: number, width: number): CoverTextElement => {
    const keeps = row / size;
    const lineHeight = count === 1 ? Math.max(tight, keeps) : clamp(face.lineHeight, tight, Math.max(tight, keeps));
    return { ...dressed, width, fontSize: size, letterSpacing: spacing(size), lineHeight: Math.min(3, Math.floor(lineHeight * 1000 + 1e-6) / 1000) };
  };
  const fits = (size: number, width: number) => {
    const { lines } = layoutOf(policy, sized(size, width));
    return lines.length <= count && (!whole || words(lines.join(" ")).length === words(value).length);
  };
  const wanted = clamp(halfDown(before.fontSize * heightOf(before.fontFamily, shown) / heightOf(face.font, value) + 0.25), 4, 96);
  const highest = clamp(halfDown(Math.min(wanted, room / tight, largestSize(face.font))), 4, 96);
  const largest = (width: number) => {
    if (fits(highest, width)) return highest;
    let low = 8;
    let high = Math.round(highest * 2);
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (fits(middle / 2, width)) low = middle;
      else high = middle;
    }
    return low / 2;
  };

  const limit = widest(policy, composition, before);
  const close = largest(before.width);
  const most = close >= highest * CLOSE || limit <= before.width ? close : Math.max(close, largest(limit));
  return {
    before, wanted, most,
    at(size) {
      if (fits(size, before.width)) return sized(size, before.width);
      // As wide as its lines need, growing away from the side it hangs from.
      const lines = layoutOf(policy, sized(size, limit)).lines;
      const element = sized(size, limit);
      const need = Math.max(...lines.map((line) => measureCoverTextMm(line, element, size, element.letterSpacing))) + 0.8;
      let width = Math.min(limit, Math.ceil(Math.max(need, before.width) * 10) / 10);
      if (!fits(size, width)) width = limit;
      const free = width - before.width;
      return { ...sized(size, width), x: before.x - (before.align === "right" ? free : before.align === "center" ? free / 2 : 0) };
    },
  };
}

/** Whether a text of this size prints well in the look. */
export function largeEnough(look: CoverTextLook, { before }: Fitting, size: number): boolean {
  return size >= Math.max(look.minPt ?? 0, Math.min(LEAST_PT, before.fontSize));
}

/** Joined letters in capitals cannot be read. */
export const suitsWords = (policy: Policy, look: CoverTextLook, element: CoverTextElement) => !look.joined || !coverTextValue(policy, withoutEffects(element)).split(/[^\p{L}]+/u).some((word) => word.length > 1 && inCapitals(word));

/** Lines of text that belong together: the date over the revision, or two beside each other. */
export function neighbours(policy: Policy, texts: readonly CoverTextElement[]): CoverTextElement[][] {
  const near = (left: CoverTextElement, right: CoverTextElement) => {
    if (left.groupId && left.groupId === right.groupId) return true;
    const [a, b] = [lettersOf(policy, left), lettersOf(policy, right)];
    const down = Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height);
    const across = Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width);
    return down < 8 && across < 8;
  };
  const clusters: CoverTextElement[][] = [];
  for (const text of texts) {
    const joined = clusters.filter((cluster) => cluster.some((other) => near(other, text)));
    for (const cluster of joined) clusters.splice(clusters.indexOf(cluster), 1);
    clusters.push([...joined.flat(), text]);
  }
  return clusters;
}

/** Whether two layers touch, by their boxes. */
export function touches(left: CoverElement, right: CoverElement): boolean {
  const [a, b] = [elementBounds(left), elementBounds(right)];
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}
