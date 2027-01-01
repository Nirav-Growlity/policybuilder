import { COVER_DETAILS_GROUP_ID, coverTextValue, getCoverBindingValue } from "../cover-composition";
import { resolveCoverTextLayout } from "../cover-renderer";
import type { CoverComposition, CoverElement, CoverTextContent, CoverTextElement, Policy } from "../types";
import { TITLE_GROUP, clamp, elementBounds, union } from "./kit";
import type { CoverTextBox } from "./types";

/** Finding the title a cover has now: its layers, words and place. */

/** Text is kept this far inside the page, so effects and swashes stay on it. */
const SAFE = { left: 15, right: 195, top: 12, bottom: 285 } as const;
const MIN_WIDTH = 60;
const DEFAULT_BOX: CoverTextBox = { x: 18, y: 90, width: 174, height: 80 };
const round = (value: number, step = 100) => Math.round(value * step) / step;

/** A layer a text style made or may replace. */
export const isTitleLayer = (element: CoverElement) => Boolean(element.role);

/** The ids the standard, ready-made and AI covers give their title, which it keeps when typed over. */
const TITLE_IDS: ReadonlySet<string> = new Set(["cover-policy-title", "ai-cover-policyTitle"]);

const unroledTitle = (element: CoverElement): element is CoverTextElement => element.type === "text"
  && (TITLE_IDS.has(element.id) || (element.content.kind === "binding" && element.content.binding === "policyTitle"));

/** The title's text layers and accents: by role, and on covers without roles the policy title's own layer. */
export function findTitle(composition: CoverComposition): { texts: CoverTextElement[]; accents: CoverElement[] } {
  const roled = composition.elements.filter((element): element is CoverTextElement => element.type === "text" && Boolean(element.role) && element.role !== "titleAccent");
  const linked = composition.elements.filter(unroledTitle);
  const shown = linked.filter((element) => element.visible);
  return {
    texts: roled.length ? roled : shown.length ? shown : linked,
    accents: composition.elements.filter((element) => element.role === "titleAccent"),
  };
}

const flat = (value: string) => value.split(/\s+/).filter(Boolean).join(" ");

/**
 * The two halves of the title as it reads now. A half that still says what the
 * policy says stays linked to it; words the user typed are kept as typed.
 */
export function titleContent(policy: Policy, texts: readonly CoverTextElement[]): { lead: CoverTextContent; last: CoverTextContent } {
  const linked = (part: "lead" | "last"): CoverTextContent => ({ kind: "binding", binding: "policyTitle", part });
  const full = getCoverBindingValue(policy, "policyTitle");
  const shown = texts.some((text) => text.visible) ? texts.filter((text) => text.visible) : texts;
  const order = (text: CoverTextElement) => text.role === "titleLead" ? 0 : text.role === "titleLast" ? 2 : 1;
  const typed = [...shown].sort((a, b) => order(a) - order(b))
    .map((text) => coverTextValue(policy, { content: text.content }).trim())
    .filter(Boolean)
    .join(" ");
  const match = /^([\s\S]*?)\s*(\S+)$/.exec(typed);
  if (!match || flat(typed) === flat(full)) return { lead: linked("lead"), last: linked("last") };
  const part = (name: "lead" | "last", text: string): CoverTextContent => flat(text) === flat(coverTextValue(policy, { content: linked(name) })) ? linked(name) : { kind: "literal", text };
  return { lead: match[1] ? part("lead", match[1]) : { kind: "literal", text: "" }, last: part("last", match[2]) };
}

/** A box inside the margins, wide enough to set a title in. */
function safeBox(box: CoverTextBox): CoverTextBox {
  const width = clamp(box.width, MIN_WIDTH, SAFE.right - SAFE.left);
  const height = clamp(box.height, 12, SAFE.bottom - SAFE.top);
  return {
    x: round(clamp(box.x, SAFE.left, SAFE.right - width), 10),
    y: round(clamp(box.y, SAFE.top, SAFE.bottom - height), 10),
    width: round(width, 10),
    height: round(height, 10),
  };
}

/** A title that had a single line's room gets more, where the page is free, so it can be set in two parts. */
function roomier(composition: CoverComposition, box: CoverTextBox, replaced: ReadonlySet<CoverElement>): CoverTextBox {
  if (box.height >= box.width * 0.24) return box;
  let top: number = SAFE.top;
  let bottom: number = SAFE.bottom;
  for (const element of composition.elements) {
    if (replaced.has(element) || !element.visible) continue;
    const area = elementBounds(element);
    if (area.x >= box.x + box.width || area.x + area.width <= box.x) continue;
    const gap = element.type === "shape" ? 2 : 4;
    const end = area.y + area.height;
    if (area.y <= box.y && end >= box.y + box.height) {
      // What the title stands on holds it in.
      top = Math.max(top, area.y + gap);
      bottom = Math.min(bottom, end - gap);
    } else if (area.y >= box.y + box.height / 2) bottom = Math.min(bottom, area.y - gap);
    else top = Math.max(top, end + gap);
  }
  let { y, height } = box;
  const wanted = box.width * 0.3;
  const grow = (up: boolean) => {
    const more = Math.max(0, Math.min(wanted - height, up ? y - top : bottom - y - height));
    if (up) y -= more;
    height += more;
  };
  const upFirst = box.y + box.height / 2 > 180;
  grow(upFirst);
  grow(!upFirst);
  return safeBox({ ...box, y, height });
}

/** Where the title goes: the box given, else the one its layers fill now. */
export function titleBox(policy: Policy, composition: CoverComposition, layers: readonly CoverElement[], given?: CoverTextBox): CoverTextBox {
  if (given) return safeBox(given);
  if (!layers.length) return DEFAULT_BOX;
  const box = safeBox(union(layers.map((element) => {
    if (element.type !== "text") return element;
    const content = resolveCoverTextLayout(coverTextValue(policy, element), element, composition).contentHeightMm;
    return { ...element, height: Math.max(element.height, content) };
  })));
  // A title a style has set already fills the box it is to have.
  return layers.some((element) => element.id.startsWith(`${TITLE_GROUP}-`)) ? box : roomier(composition, box, new Set(layers));
}

const isDetail = (element: CoverElement) => element.groupId === COVER_DETAILS_GROUP_ID
  || (element.type === "text" && element.content.kind === "binding" && (element.content.binding === "effectiveDate" || element.content.binding === "revision"));

/** Text right under the detail lines, such as a document number, no further off than this, mm. */
const ATTACHED = 8;

/** The detail lines, moved just clear of the title when it now reaches them. With `attached`, the text right under them goes along. */
export function clearDetails(elements: CoverElement[], box: CoverTextBox, attached = false): CoverElement[] {
  const free = elements.filter((element) => element.visible && !element.locked && !element.role);
  const details = free.filter(isDetail);
  if (!details.length) return elements;
  let area = union(details);
  if (attached) for (const line of free.filter((element) => element.type === "text" && !isDetail(element)).sort((a, b) => a.y - b.y)) {
    const gap = line.y - area.y - area.height;
    if (line.y <= area.y || gap > ATTACHED || line.x >= area.x + area.width || line.x + line.width <= area.x) continue;
    details.push(line);
    area = union(details);
  }
  const bottom = box.y + box.height;
  if (area.x >= box.x + box.width || area.x + area.width <= box.x || area.y >= bottom - 0.05 || area.y + area.height <= box.y + 0.05) return elements;
  const down = area.y + area.height / 2 >= box.y + box.height / 2;
  const move = down ? Math.min(bottom + 2, 291 - area.height) - area.y : Math.max(box.y - 2 - area.height, 6) - area.y;
  return elements.map((element) => details.includes(element) ? { ...element, y: round(element.y + move) } : element);
}
