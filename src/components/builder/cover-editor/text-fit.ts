import { COVER_WIDTH_MM, coverTextValue } from "@/lib/cover-composition";
import { measureCoverTextMm, resolveCoverTextLayout } from "@/lib/cover-renderer";
import type { CoverElement, CoverTextElement, Policy } from "@/lib/types";
import { resizeAround } from "./geometry";

/** The editor only ever holds authored covers. */
const AUTHORED = { sourceTemplateId: "custom", authored: true } as const;
const HUG_TOLERANCE_MM = 0.5;

export function textLayout(policy: Policy, element: CoverTextElement) {
  return resolveCoverTextLayout(coverTextValue(policy, element), element, AUTHORED);
}

/** The height that prints: text boxes grow with their lines. */
export function printedHeight(policy: Policy, element: CoverElement): number {
  return element.type === "text" ? Math.max(element.height, textLayout(policy, element).contentHeightMm) : element.height;
}

/** Writes the printed height into the layer, so its frame is exactly what prints. */
export function withPrintedHeight<T extends CoverElement>(policy: Policy, element: T): T {
  const height = printedHeight(policy, element);
  return height > element.height ? { ...element, height } : element;
}

function hugsText(policy: Policy, element: CoverTextElement): boolean {
  return element.height <= textLayout(policy, element).contentHeightMm + HUG_TOLERANCE_MM;
}

function widestWord(policy: Policy, element: CoverTextElement): number {
  return Math.max(0, ...coverTextValue(policy, element).split(/\s+/).map((word) => measureCoverTextMm(word, element, element.fontSize, element.letterSpacing)));
}

/** A new font, size or capitals should not cut a word in two, so the box widens for a word that used to fit. */
function keepWordsWhole(policy: Policy, before: CoverTextElement, after: CoverTextElement): CoverTextElement {
  const typeOnly = after.width === before.width && coverTextValue(policy, { content: after.content }) === coverTextValue(policy, { content: before.content });
  if (!typeOnly || widestWord(policy, before) > before.width) return after;
  const width = Math.min(COVER_WIDTH_MM, Math.ceil(widestWord(policy, after) * 10 + 1) / 10);
  if (width <= after.width) return after;
  return { ...after, ...resizeAround(after, { width, height: after.height }, { x: after.align === "right" ? 1 : after.align === "center" ? 0.5 : 0, y: 0.5 }) };
}

/**
 * After a change to a text layer, makes its box follow the lines. A box that
 * was made taller on purpose stays taller. The edge the text hangs from stays put.
 */
export function refitText(policy: Policy, before: CoverTextElement, changed: CoverTextElement, policyBefore = policy): CoverTextElement {
  const after = keepWordsWhole(policy, before, changed);
  const content = textLayout(policy, after).contentHeightMm;
  const height = hugsText(policyBefore, before) ? content : Math.max(after.height, content);
  if (Math.abs(height - after.height) < 0.001) return after;
  const anchorY = after.verticalAlign === "bottom" ? 1 : after.verticalAlign === "middle" ? 0.5 : 0;
  return { ...after, ...resizeAround(after, { width: after.width, height }, { x: 0.5, y: anchorY }) };
}

/** Typed text shown with the printed line breaks, plus the way back to the typed text. */
export type WrappedText = {
  text: string;
  /** For each position in `text`, the matching position in the typed text. */
  rawIndex: number[];
};

/**
 * Puts the printed line breaks into the typed text without losing a character:
 * the space a line breaks at becomes the break, and a word too long for its box
 * gets a break that exists on screen only.
 */
export function wrapForEditing(raw: string, lines: readonly string[]): WrappedText {
  const out: string[] = [];
  const rawIndex: number[] = [];
  const push = (character: string, index: number) => { out.push(character); rawIndex.push(index); };
  let position = 0;
  for (let index = 0; index < lines.length; index += 1) {
    // Spaces typed at the start of a line do not print.
    if (lines[index]) while (position < raw.length && /[^\S\n]/.test(raw[position])) { push(raw[position], position); position += 1; }
    for (const character of lines[index]) {
      if (character === " ") {
        while (position < raw.length && /[^\S\n]/.test(raw[position])) { push(raw[position], position); position += 1; }
      } else if (raw.startsWith(character, position)) {
        // A character outside the basic plane is two positions long.
        for (let unit = 0; unit < character.length; unit += 1) push(raw[position + unit], position + unit);
        position += character.length;
      } else return { text: raw, rawIndex: Array.from({ length: raw.length + 1 }, (_, at) => at) };
    }
    if (index === lines.length - 1) break;
    const spaceStart = position;
    while (position < raw.length && /[^\S\n]/.test(raw[position])) position += 1;
    if (raw[position] === "\n") {
      // The user's own line break, with any spaces before it.
      for (let at = spaceStart; at < position; at += 1) push(raw[at], at);
      push("\n", position);
      position += 1;
    } else if (position > spaceStart) {
      for (let at = spaceStart; at < position - 1; at += 1) push(raw[at], at);
      push("\n", position - 1);
    } else push("\n", position);
  }
  while (position < raw.length) { push(raw[position], position); position += 1; }
  rawIndex.push(raw.length);
  return { text: out.join(""), rawIndex };
}

/** Where a position in the typed text is shown. */
export function shownPosition(wrapped: WrappedText, raw: number): number {
  // After a screen-only break both sides share a position; the new line is where typing goes on.
  const at = wrapped.rawIndex.lastIndexOf(raw);
  return at >= 0 ? at : wrapped.text.length;
}

/** Applies what happened in the shown text to the typed text. */
export function applyShownEdit(raw: string, shown: WrappedText, next: string, caret: number): { raw: string; caret: number } {
  const tail = Math.min(next.length - caret, shown.text.length);
  let suffix = 0;
  while (suffix < tail && next[next.length - 1 - suffix] === shown.text[shown.text.length - 1 - suffix]) suffix += 1;
  let prefix = 0;
  const most = Math.min(next.length, shown.text.length) - suffix;
  while (prefix < most && next[prefix] === shown.text[prefix]) prefix += 1;
  const inserted = next.slice(prefix, next.length - suffix);
  let start = shown.rawIndex[prefix];
  const end = shown.rawIndex[shown.text.length - suffix];
  // Backspace on a break that is not in the text takes the character before it.
  if (!inserted && start === end && prefix < shown.text.length - suffix && start > 0) start -= 1;
  return { raw: raw.slice(0, start) + inserted + raw.slice(end), caret: start + inserted.length };
}
