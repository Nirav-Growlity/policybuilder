import { COVER_DETAILS_GROUP_ID, coverTextValue } from "@/lib/cover-composition";
import { coverTextLines, measureCoverTextMm } from "@/lib/cover-renderer";
import { findTitle } from "@/lib/cover-text-styles/title";
import type { CoverComposition, CoverElement, CoverTextElement, Policy } from "@/lib/types";
import { boundsOf, unionOf, type Box } from "./geometry";
import { findLayer, mapLayers } from "./layers";
import { refitText, textLayout } from "./text-fit";

/**
 * Text that changes its height takes along what hangs under it: the other parts
 * of the title, and the detail lines it would run into. Lengths are page mm.
 */

const MM_PER_PT = 25.4 / 72;
/** How far down the title and the detail lines may go. */
const TITLE_LOWEST = 285;
const DETAILS_LOWEST = 291;
/** A title is not made smaller than this to fit, pt. */
export const TITLE_READABLE_PT = 18;
/** The room a growing title leaves above detail lines that stood further away, */
const CLEARANCE = 4;
/** and how near they have to be to follow a title that gets shorter. */
const ATTACHED = 8;
/** A title that stays near its place may give up this share of its size, */
const NEAR_LEAST = 0.5;
/** and go up by this share of its height, */
const NEAR_RISE = 0.6;
/** with this much room to the page edge and to what is above it. */
const PAGE_TOP = 15;
const ABOVE = 7;
const SAME = 0.05;

/** Where the letters are, without the empty room in their box. */
export function inkOf(policy: Policy, element: CoverTextElement): Box {
  const layout = textLayout(policy, element);
  const lines = coverTextLines(element, layout);
  const left = Math.min(...lines.map((line) => line.x));
  const right = Math.max(...lines.map((line) => line.x + line.width));
  return { x: element.x + left, y: element.y + layout.offsetMm, width: Math.max(0, right - left), height: layout.contentHeightMm };
}

/** The part of the page a layer takes: a text's lines, or the box of anything else. */
function areaOf(policy: Policy, element: CoverElement): Box {
  if (element.type !== "text" || element.rotation) return boundsOf(element);
  const { y, height } = inkOf(policy, element);
  return { x: element.x, y, width: element.width, height };
}

const bottomOf = (box: Box) => box.y + box.height;
const middleOf = (box: Box) => box.y + box.height / 2;
const sideBySide = (left: Box, right: Box) => left.x + left.width <= right.x || right.x + right.width <= left.x;

export const isDetail = (element: CoverElement) => !element.role && (element.groupId === COVER_DETAILS_GROUP_ID
  || (element.type === "text" && element.content.kind === "binding" && (element.content.binding === "effectiveDate" || element.content.binding === "revision")));

/** The title's layers, with whatever the user grouped with them. */
export function titleLayers(composition: CoverComposition): CoverElement[] {
  const { texts, accents } = findTitle(composition);
  const own = new Set<CoverElement>([...texts, ...accents]);
  const groups = new Set([...own].map((element) => element.groupId).filter(Boolean));
  return composition.elements.filter((element) => own.has(element) || (groups.has(element.groupId) && !isDetail(element)));
}

/** A shape beside or behind a text gets as much taller as the text, and one that wraps it as wide. */
function follow(shape: CoverElement, before: Box, after: Box, oneLine: boolean): CoverElement {
  const by = bottomOf(after) - bottomOf(before);
  if (shape.rotation) return { ...shape, width: Math.max(1, shape.width + by), x: shape.x - by / 2, y: shape.y + by / 2 };
  const taller = { ...shape, height: Math.max(1, shape.height + by) };
  const left = before.x - shape.x;
  const right = shape.x + shape.width - before.x - before.width;
  if (left < 0 || right < 0) return taller;
  // A label around a single word fits it exactly; a panel only has to stay wide enough.
  if (oneLine && Math.abs(left - right) < 1.5) return { ...taller, x: after.x - left, width: after.width + left + right };
  const room = Math.min(left, right);
  const x = Math.min(shape.x, after.x - room);
  return { ...taller, x, width: Math.max(shape.x + shape.width, after.x + after.width + room) - x };
}

export const hasPicture = (composition: CoverComposition) => Boolean(composition.background.assetId) || composition.elements.some((element) => element.type === "image" && element.visible);

/** The detail lines under the title. On a cover with a picture also the text that hangs right under them, such as a document number. */
function linesUnder(policy: Policy, composition: CoverComposition, title: readonly CoverElement[], block: Box, slack: number): CoverElement[] {
  const below = composition.elements.filter((element) => element.visible && !element.locked && !title.includes(element) && middleOf(areaOf(policy, element)) > bottomOf(block) - slack / 2);
  const lines = below.filter(isDetail);
  if (!hasPicture(composition)) return lines;
  let end = lines.length ? unionOf(lines.map((element) => areaOf(policy, element))) : block;
  const others = below.filter((element) => element.type === "text" && !isDetail(element)).map((element) => ({ element, area: areaOf(policy, element) })).sort((left, right) => left.area.y - right.area.y);
  for (const { element, area } of others) {
    if (sideBySide(area, end) || area.y - bottomOf(end) > ATTACHED) continue;
    lines.push(element);
    end = unionOf([end, area]);
  }
  return lines;
}

/** How a longer title may stay near its place: only smaller, or smaller and higher up. */
export type Near = "stay" | "rise";

type Placed = { composition: CoverComposition; fits: boolean };

/** How far the title can go up before it meets something, or leaves what it stands on. */
function roomAbove(policy: Policy, composition: CoverComposition, title: readonly CoverElement[], block: Box): number {
  const top = composition.elements.reduce((highest, element) => {
    if (!element.visible || title.includes(element)) return highest;
    const area = areaOf(policy, element);
    if (sideBySide(area, block) || area.y > block.y) return highest;
    return Math.max(highest, bottomOf(area) >= bottomOf(block) ? area.y + CLEARANCE : bottomOf(area) + ABOVE);
  }, PAGE_TOP);
  return Math.min(Math.max(0, block.y - top), block.height * NEAR_RISE);
}

/** Puts `after` in the place of `before` in the title and moves the rest along. With "rise" the title goes up rather than down; `held`, it only fits when its end stays where it is. */
function placeInTitle(policy: Policy, composition: CoverComposition, before: CoverTextElement, after: CoverTextElement, policyBefore: Policy, near: Near | undefined, held: boolean): Placed {
  const from = inkOf(policyBefore, before);
  const to = inkOf(policy, after);
  const by = bottomOf(to) - bottomOf(from);
  const slack = before.fontSize * MM_PER_PT * 0.5;
  const oneLine = from.height < before.fontSize * MM_PER_PT * before.lineHeight * 1.5;
  const title = titleLayers(composition);
  const moved = new Map<string, CoverElement>([[before.id, after]]);
  for (const layer of title) {
    if (layer === before || layer.locked) continue;
    const area = layer.type === "text" && !layer.rotation ? inkOf(policyBefore, layer) : boundsOf(layer);
    const upright = !layer.rotation || Math.abs(Math.abs(layer.rotation) - 90) < 0.5;
    if (layer.type === "shape" && upright && area.y <= from.y + slack && bottomOf(area) >= bottomOf(from) - slack && area.height > slack) moved.set(layer.id, follow(layer, from, to, oneLine));
    else if (Math.abs(by) > SAME && middleOf(area) > bottomOf(from) - slack / 2) moved.set(layer.id, { ...layer, y: layer.y + by });
  }
  const shown = title.filter((layer) => layer.visible || layer === before);
  const was = unionOf(shown.map((layer) => areaOf(policyBefore, layer)));
  const lower = unionOf(shown.map((layer) => areaOf(policy, moved.get(layer.id) ?? layer)));
  // A title that stays near ends where it ended, so what stands under it need not move.
  const longer = bottomOf(lower) - bottomOf(was);
  const rise = near && !title.some((layer) => layer.locked) ? Math.min(longer, near === "rise" ? roomAbove(policyBefore, composition, title, was) : 0) : 0;
  if (rise) for (const layer of title) moved.set(layer.id, { ...moved.get(layer.id) ?? layer, y: (moved.get(layer.id) ?? layer).y - rise });
  const now = { ...lower, y: lower.y - rise };

  const details = linesUnder(policyBefore, composition, title, was, slack);
  const block = details.length ? unionOf(details.map((element) => areaOf(policyBefore, element))) : null;
  let detailsFit = true;
  if (block && !sideBySide(block, now)) {
    const gap = block.y - bottomOf(was);
    const grown = bottomOf(now) - bottomOf(was);
    let shift = grown > SAME ? Math.max(0, Math.min(gap, CLEARANCE) - (block.y - bottomOf(now))) : grown < -SAME && gap <= ATTACHED ? grown : 0;
    const most = Math.max(0, DETAILS_LOWEST - bottomOf(block));
    if (shift > most + SAME) {
      detailsFit = false;
      shift = most;
    }
    if (shift) for (const element of details) moved.set(element.id, { ...element, y: element.y + shift });
  }
  return {
    composition: { ...composition, elements: composition.elements.map((element) => moved.get(element.id) ?? element) },
    fits: detailsFit && bottomOf(now) <= (held ? bottomOf(was) : Math.max(TITLE_LOWEST, bottomOf(was))) + SAME,
  };
}

function wordsWhole(policy: Policy, element: CoverTextElement): boolean {
  return coverTextValue(policy, element).split(/\s+/).every((word) => measureCoverTextMm(word, element, element.fontSize, element.letterSpacing) <= element.width + 0.01);
}

function changeTitle(policy: Policy, composition: CoverComposition, before: CoverTextElement, changed: CoverTextElement, policyBefore: Policy, near?: Near, held = Boolean(near)): CoverComposition {
  const at = (fontSize: number): Placed & { whole: boolean } => {
    const sized = fontSize === changed.fontSize ? changed : { ...changed, fontSize, letterSpacing: changed.letterSpacing * fontSize / changed.fontSize };
    // Its first line stays, also where the text hangs from the bottom of its box: what is under it makes room.
    const fitted = refitText(policy, before, sized, policyBefore);
    const after = { ...fitted, y: before.y + textLayout(policyBefore, before).offsetMm - textLayout(policy, fitted).offsetMm };
    return { ...placeInTitle(policy, composition, before, after, policyBefore, near, held), whole: wordsWhole(policy, after) };
  };
  const full = at(changed.fontSize);
  const keepsWords = wordsWhole(policyBefore, before);
  let least = Math.min(changed.fontSize, held ? Math.max(TITLE_READABLE_PT, Math.ceil(changed.fontSize * NEAR_LEAST * 2) / 2) : TITLE_READABLE_PT);
  // Rather a still smaller title than a word cut in two.
  const whole = (fontSize: number) => wordsWhole(policy, { ...changed, fontSize, letterSpacing: changed.letterSpacing * fontSize / changed.fontSize });
  if (held && keepsWords && whole(Math.min(least, TITLE_READABLE_PT))) while (!whole(least)) least = Math.max(TITLE_READABLE_PT, least - 0.5);
  if (full.fits && (full.whole || !keepsWords)) return full.composition;
  // As small as it may be to stay near, and still too long: from there it grows down.
  const beyond = () => changeTitle(policy, composition, before, { ...changed, fontSize: least, letterSpacing: changed.letterSpacing * least / changed.fontSize }, policyBefore, near, false);
  if (least === changed.fontSize) return held ? beyond() : full.composition;
  const smallest = at(least);
  // A word that is too long at any size may break; that alone is no reason to shrink.
  const good = keepsWords && smallest.whole && smallest.fits ? (placed: Placed & { whole: boolean }) => placed.fits && placed.whole : (placed: Placed) => placed.fits;
  if (good(full)) return full.composition;
  if (!good(smallest)) return held ? beyond() : smallest.composition;
  let best = smallest;
  let low = Math.ceil(least * 2);
  let high = Math.floor(changed.fontSize * 2);
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const placed = at(middle / 2);
    if (good(placed)) {
      best = placed;
      low = middle + 1;
    } else high = middle - 1;
  }
  return best.composition;
}

/** A detail line that takes more or fewer lines moves the ones under it. */
function changeDetail(policy: Policy, composition: CoverComposition, before: CoverTextElement, after: CoverTextElement, policyBefore: Policy): CoverComposition {
  const from = inkOf(policyBefore, before);
  const by = bottomOf(inkOf(policy, after)) - bottomOf(from);
  return { ...composition, elements: composition.elements.map((element) => {
    if (element === before) return after;
    if (Math.abs(by) <= SAME || !isDetail(element) || element.locked || element.rotation) return element;
    const area = areaOf(policyBefore, element);
    return middleOf(area) > bottomOf(from) && area.y - bottomOf(from) <= ATTACHED && !sideBySide(area, before) ? { ...element, y: element.y + by } : element;
  }) };
}

/**
 * Changes text layers and lets their boxes, and what hangs under them, follow.
 * `policyBefore` is the policy the present layout was made for. With `near`, a
 * longer title gets smaller, and may use the room above, before it goes further down.
 */
export function changeText(policy: Policy, composition: CoverComposition, ids: readonly string[], change: (element: CoverTextElement) => CoverTextElement, policyBefore = policy, near?: Near): CoverComposition {
  const top = (id: string) => findLayer(composition, id)?.y ?? 0;
  return [...ids].sort((left, right) => top(left) - top(right)).reduce((current, id) => {
    const before = findLayer(current, id);
    if (before?.type !== "text") return current;
    const changed = change(before);
    const from = inkOf(policyBefore, before);
    const to = inkOf(policy, changed);
    // A color, or words that take the same room: nothing has to move.
    if (Math.abs(from.height - to.height) < 0.01 && Math.abs(from.width - to.width) < 0.01) return mapLayers(current, [id], () => changed);
    if (!before.rotation && !before.locked) {
      if (titleLayers(current).includes(before)) return changeTitle(policy, current, before, changed, policyBefore, near);
      if (isDetail(before)) return changeDetail(policy, current, before, refitText(policy, before, changed, policyBefore), policyBefore);
    }
    return mapLayers(current, [id], () => refitText(policy, before, changed, policyBefore));
  }, composition);
}

/** After the policy's own details change, the text linked to them is laid out again. */
export function changeLinkedText(composition: CoverComposition, before: Policy, after: Policy): CoverComposition {
  const ids = composition.elements.filter((element) => {
    if (element.type !== "text" || coverTextValue(before, element) === coverTextValue(after, element)) return false;
    // The same number of lines: a hair's difference is no reason to touch the layer.
    return Math.abs(refitText(after, element, element, before).height - element.height) >= 0.1;
  }).map((element) => element.id);
  return ids.length ? changeText(after, composition, ids, (element) => element, before) : composition;
}
