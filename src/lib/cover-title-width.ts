import { COVER_TITLE_WIDTHS, COVER_TITLE_PARTS } from "./cover-title-widths";
import { DOCUMENT_FONT_ALIASES } from "./document-fonts";
import { entryOf } from "./plain-text";
import type { CoverTextElement } from "./types";

const MM_PER_POINT = 25.4 / 72;

/** The row for this size: the PDF draws a family with optical sizes with the nearest one. */
function rowFor(fontFamily: string, fontSizePt: number) {
  // Some Office fonts print in a look-alike that is measured under its own name.
  const plain = entryOf(COVER_TITLE_WIDTHS, fontFamily) ?? entryOf(COVER_TITLE_WIDTHS, entryOf(DOCUMENT_FONT_ALIASES, fontFamily) ?? "");
  if (plain) return plain;
  const sizes = Object.keys(COVER_TITLE_WIDTHS).flatMap((name) => name.startsWith(`${fontFamily} `) ? Number(/^([\d.]+)px$/.exec(name.slice(fontFamily.length + 1))?.[1] ?? []) || [] : []);
  if (!sizes.length) return undefined;
  const size = fontSizePt * 4 / 3;
  return COVER_TITLE_WIDTHS[`${fontFamily} ${sizes.reduce((best, next) => Math.abs(next - size) < Math.abs(best - size) ? next : best)}px`];
}

/** How wide the PDF draws words of a policy title in one line, kerning included, in mm. Undefined for any other text, and for italics. */
export function coverTitleWidthMm(text: string, { fontFamily, bold, italic, letterSpacing }: Pick<CoverTextElement, "fontFamily" | "bold" | "italic" | "letterSpacing">, fontSizePt: number): number | undefined {
  const widths = italic ? undefined : rowFor(fontFamily, fontSizePt)?.[bold ? 1 : 0];
  if (!widths) return undefined;
  const words = text.split(" ");
  const wide = (part: string) => widths[COVER_TITLE_PARTS.indexOf(part)] ?? NaN;
  const em = words.length < 2 ? wide(text) : words.slice(1).reduce((total, word, before) => total + wide(`${words[before]} ${word}`) - (before ? wide(words[before]) : 0), 0);
  if (Number.isNaN(em)) return undefined;
  // The PDF adds no letter spacing after the last letter.
  return (em / 10_000 * fontSizePt + letterSpacing * ([...text].length - 1)) * MM_PER_POINT;
}
