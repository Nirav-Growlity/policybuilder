import { TITLE_READABLE_PT, changeText, inkOf, isDetail } from "@/components/builder/cover-editor/follow-title";
import { boundsOf } from "@/components/builder/cover-editor/geometry";
import { textLayout } from "@/components/builder/cover-editor/text-fit";
import { coverTextValue, getCoverBindingValue } from "./cover-composition";
import { measureCoverTextMm } from "./cover-renderer";
import { findTitle } from "./cover-text-styles/title";
import type { CoverComposition, CoverElement, CoverTextElement, Policy } from "./types";

const MM_PER_PT = 25.4 / 72;
/** Lines may stand this much out of a box that was measured for them, mm. */
const LOOSE = 1;
/** Room between a wider title and what is beside it, mm. */
const BESIDE = 4;

const lineOf = (text: CoverTextElement) => text.fontSize * MM_PER_PT * text.lineHeight;

function cutsWord(policy: Policy, text: CoverTextElement): boolean {
  const words = new Set(coverTextValue(policy, text).split(/\s+/));
  return textLayout(policy, text).lines.some((line) => line.split(/\s+/).some((word) => word && !words.has(word)));
}

function sized(text: CoverTextElement, fontSize: number): CoverTextElement {
  return { ...text, fontSize, letterSpacing: text.letterSpacing * fontSize / text.fontSize };
}

/** The lines the cover has room for: as many as its box holds, or fewer when other text stands lower in that box. */
function rowsFor(composition: CoverComposition, text: CoverTextElement): number {
  const line = lineOf(text);
  const under = text.rotation || (text.verticalAlign && text.verticalAlign !== "top") ? [] : composition.elements.filter((element) => element.visible && (element.type === "text" || element.role)).map(boundsOf)
    .filter((area) => area.y > text.y + line * 0.6 && area.x < text.x + text.width && text.x < area.x + area.width);
  return Math.max(1, Math.floor(Math.min(text.height + LOOSE, ...under.map((area) => area.y - text.y + line * 0.25)) / line));
}

/** The words this policy puts here do not fit where others were. A word is only cut when no size can hold it. */
function outgrown(policy: Policy, text: CoverTextElement, rows: number): boolean {
  return textLayout(policy, text).lines.length > rows
    || (text.content.kind === "binding" && cutsWord(policy, text) && !cutsWord(policy, sized(text, Math.min(text.fontSize, TITLE_READABLE_PT))));
}

/** The words the cover was made for are not known: whole words that fill its lines stand in for them. */
function filled(text: CoverTextElement, rows: number): CoverTextElement {
  let word = "N";
  while (measureCoverTextMm(`${word}N`, text, text.fontSize, text.letterSpacing) <= text.width) word += "N";
  const height = text.verticalAlign && text.verticalAlign !== "top" ? text.height : Math.min(text.height, rows * lineOf(text));
  return { ...text, height, content: { kind: "literal", text: Array.from({ length: rows }, () => word).join("\n") } };
}

/** A box that was drawn around a short word may be as wide as the lines above and below it, up to what stands beside it. */
function columnFor(composition: CoverComposition, text: CoverTextElement): { x: number; width: number } {
  const { texts, accents } = findTitle(composition);
  const right = text.x + text.width;
  let from = text.x, to = right;
  for (const element of composition.elements) {
    if (element === text || element.type !== "text" || !element.visible || element.rotation || !(texts.includes(element) || isDetail(element))) continue;
    from = Math.min(from, element.x);
    to = Math.max(to, element.x + element.width);
  }
  for (const element of composition.elements) {
    if (!element.visible || element.type === "text" && (texts.includes(element) || isDetail(element)) || accents.includes(element)) continue;
    const area = boundsOf(element);
    if (area.y >= text.y + text.height || area.y + area.height <= text.y) continue;
    const [left, end] = [area.x, area.x + area.width];
    if (left <= text.x && end >= right) {
      // It stands on a panel, and keeps as much room on the other side.
      const room = Math.min(text.x - left, end - right);
      [from, to] = [Math.max(from, left + room), Math.min(to, end - room)];
    } else if (left >= right) to = Math.min(to, Math.max(right, left - BESIDE));
    else if (end <= text.x) from = Math.max(from, Math.min(text.x, end + BESIDE));
  }
  if (text.align === "right") return { x: from, width: right - from };
  if (text.align !== "center") return { x: text.x, width: to - text.x };
  const more = Math.max(0, Math.min(text.x - from, to - right));
  return { x: text.x - more, width: text.width + more * 2 };
}

/** A rule as long as the title was gets as long as it is now. */
function rulesAsLong(policy: Policy, before: CoverComposition, after: CoverComposition, wrong: readonly CoverTextElement[]): CoverElement[] {
  const rules = new Map(findTitle(before).accents.flatMap((rule) => {
    const old = Math.abs(rule.rotation) < 3 ? wrong.find((text) => Math.abs(text.x - rule.x) < 1 && Math.abs(text.width - rule.width) < 1) : undefined;
    const text = old && after.elements.find((element) => element.id === old.id);
    if (text?.type !== "text" || text.width < old!.width + 1) return [];
    const { x, width } = inkOf(policy, text);
    return [[rule.id, { x, width }] as const];
  }));
  return after.elements.map((element) => rules.has(element.id) ? { ...element, ...rules.get(element.id) } : element);
}

/** A turned title has nothing hanging under it: it gets smaller inside its own box. */
function smallerInBox(policy: Policy, text: CoverTextElement): CoverTextElement {
  let after = text;
  while (after.fontSize > TITLE_READABLE_PT && (cutsWord(policy, after) || textLayout(policy, after).contentHeightMm > text.height + LOOSE)) after = sized(after, Math.max(TITLE_READABLE_PT, after.fontSize - 0.5));
  return after;
}

/**
 * A stored cover as it has to look with this policy's title. It may have been
 * made for another one: a saved cover used in another policy, or a policy whose
 * title changed since. A title that does not fit where the other one was takes
 * the width of its column, gets smaller, uses the room above it and only then
 * grows down with what is under it. A cover whose title fits, or that was
 * edited with this very title, is returned as it is.
 */
export function withTitleInPlace(policy: Policy, composition: CoverComposition): CoverComposition {
  const titled = getCoverBindingValue(policy, "policyTitle");
  if (!composition.authored || composition.titled === titled) return composition;
  const wrong = new Map(findTitle(composition).texts.flatMap((text) => {
    const rows = rowsFor(composition, text);
    return outgrown(policy, text, rows) ? [[text.id, { text, rows }] as const] : [];
  }));
  if (!wrong.size) return composition;
  const swap = (elements: CoverElement[], change: (text: CoverTextElement, rows: number) => CoverTextElement) => elements.map((element) => {
    const found = wrong.get(element.id);
    return found && element.type === "text" ? change(element, found.rows) : element;
  });
  // A lock keeps the user's hand off the title, not the words of another policy.
  const from = { ...composition, elements: swap(composition.elements, (text, rows) => ({ ...(text.rotation ? smallerInBox(policy, text) : filled(text, rows)), locked: false })) };
  const ids = [...wrong.values()].flatMap(({ text }) => text.rotation ? [] : [text.id]);
  const placed = changeText(policy, from, ids, (element) => ({ ...element, content: wrong.get(element.id)!.text.content, ...columnFor(composition, wrong.get(element.id)!.text) }), policy, "rise");
  return { ...placed, titled, elements: swap(rulesAsLong(policy, composition, placed, [...wrong.values()].map(({ text }) => text)), (text) => ({ ...text, locked: wrong.get(text.id)!.text.locked })) };
}
