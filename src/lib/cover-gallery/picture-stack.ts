import { coverDetailElements, coverDetailLines, coverTextValue } from "../cover-composition";
import { coverTextLines, resolveCoverTextLayout } from "../cover-renderer";
import type { CoverElement, CoverShapeElement, CoverTextContent, CoverTextElement, Policy } from "../types";
import type { Tone } from "./picture-layouts";

/** A layer of the text block, measured from the block's top left corner, and the colour it wants: `own` is the one it has. */
export type StackPart = { element: CoverElement; tone: Tone | "quiet" | "own"; stretch?: boolean };
export type StackText = { font: string; size: number; bold?: boolean };
type TitleStyle = { font: string; bold?: boolean; italic?: boolean; uppercase?: boolean; lineHeight: number; letterSpacing?: number };

const AUTHORED = { authored: true, sourceTemplateId: "ai-generated" } as const;
const DETAIL_LINE = 1.4;
const SMALL_TEXT: Tone = ["ink", "onDeep"];
const BRAND: Tone = ["brand", "onDeep"];
const ACCENT: Tone = ["accent", "accent"];
const geometry = { rotation: 0, opacity: 1, zIndex: 0, visible: true, locked: false, aspectLocked: false };
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
const roundUp = (value: number) => Math.ceil(value * 100) / 100;

export function textLayer(id: string, name: string, content: CoverTextContent, width: number, style: StackText & Partial<TitleStyle>, align: CoverTextElement["align"]): CoverTextElement {
  return {
    ...geometry, id, name, type: "text", x: 0, y: 0, width, height: 10, content, fontFamily: style.font, fontSize: style.size, color: "#000000",
    bold: style.bold ?? false, italic: style.italic ?? false, underline: false, align, lineHeight: style.lineHeight ?? DETAIL_LINE, letterSpacing: style.letterSpacing ?? 0, ...(style.uppercase ? { uppercase: true } : {}),
  };
}

/** How a text prints: its lines, their height and the width of the longest. `whole` when no word is cut in two. */
export function measureText(policy: Policy, element: CoverTextElement) {
  const value = coverTextValue(policy, element);
  const layout = resolveCoverTextLayout(value, element, AUTHORED);
  return {
    lines: layout.lines.length,
    height: roundUp(layout.contentHeightMm),
    width: Math.max(0, ...coverTextLines(element, layout).map((line) => line.width)),
    whole: words(layout.lines.join(" ")) === words(value),
  };
}

/** The text of a layout and its small accents, one under the other, before it has a place on the page. */
export class PictureStack {
  readonly parts: StackPart[] = [];
  /** Width of what is seen, which is less than the width the text may take. */
  seen = 0;
  height = 0;
  /** Every word fits its line and the title does not run to too many lines. */
  fits = true;
  private left = 0;

  constructor(private readonly policy: Policy, private readonly content: CoverTextContent, readonly align: "left" | "center", readonly width: number) {}

  private add(element: CoverElement, seen: number, tone: StackPart["tone"], stretch = false) {
    this.parts.push({ element, tone, ...(stretch ? { stretch } : {}) });
    this.seen = Math.max(this.seen, this.left + seen);
  }

  private accent(name: string, shape: CoverShapeElement["shape"], box: { x: number; y: number; width: number; height: number }, tone: Tone, stretch = false) {
    this.add({ ...geometry, ...box, id: `cover-accent-${this.parts.length + 1}`, name, groupId: "cover-accents", role: "titleAccent", type: "shape", shape, fill: "#000000", stroke: null, strokeWidth: 0, cornerRadius: 0 }, stretch ? 0 : box.x + box.width, tone, stretch);
  }

  gap(height: number) {
    this.height += height;
  }

  title(style: TitleStyle, size: number, tone: Tone) {
    const element: CoverTextElement = { ...textLayer("cover-policy-title", "Policy title", this.content, this.width - this.left, { ...style, size }, this.align), role: "title" };
    const { lines, height, width, whole } = measureText(this.policy, element);
    // A long title may run to more lines before it gives up size.
    this.fits &&= whole && lines <= (coverTextValue(this.policy, element).length > 40 ? 6 : 4);
    this.add({ ...element, x: this.left, y: this.height, height }, width, tone);
    this.height += height;
  }

  /** Effective date and revision, then the document number and next review when they have a value. */
  details({ font, size, bold }: StackText) {
    const width = this.width - this.left;
    const lines = coverDetailElements(this.policy, { x: this.left, y: this.height, width, fontFamily: font, fontSize: size, color: "#000000", align: this.align, lineHeight: DETAIL_LINE, bold });
    const filled = coverDetailLines(this.policy).length;
    lines.forEach((line, index) => this.add({ ...line, name: line.id === "cover-revision" ? "Revision number" : "Effective date" }, index < filled ? measureText(this.policy, line).width : 0, SMALL_TEXT));
    this.height += filled * lines[0].height;
    // The empty lines print nothing and wait under the full ones, so there is room for them later.
    const extras = [
      textLayer("cover-document-number", "Document number", { kind: "binding", binding: "documentNumber", prefix: "Document no.: " }, width, { font, size: size - 2 }, this.align),
      textLayer("cover-next-review", "Next review", { kind: "binding", binding: "nextReview", prefix: "Next review: ", dateFormat: "short" }, width, { font, size: size - 2 }, this.align),
    ].filter((element) => coverTextValue(this.policy, element));
    if (!extras.length) return;
    this.height += filled ? 2 : 0;
    for (const element of extras) {
      const { height, width: seen } = measureText(this.policy, element);
      this.add({ ...element, groupId: "cover-extras", x: this.left, y: this.height, height }, seen, "quiet");
      this.height += height;
    }
  }

  /** A small text of another cover, in its own type. */
  text(source: CoverTextElement) {
    const { id, name, groupId, content, fontFamily, bold, italic, uppercase, lineHeight, letterSpacing } = source;
    const width = this.width - this.left;
    const element: CoverTextElement = { ...textLayer(id, name ?? "", content, width, { font: fontFamily, size: Math.min(24, Math.max(10, source.fontSize)), bold, italic, uppercase, lineHeight, letterSpacing }, this.align), ...(groupId ? { groupId } : {}) };
    const { height, width: seen, whole } = measureText(this.policy, element);
    const prints = Boolean(coverTextValue(this.policy, element));
    this.fits &&= whole;
    this.add({ ...element, x: this.left, y: this.height, height: Math.max(height, 1) }, prints ? seen : 0, SMALL_TEXT);
    if (prints) this.height += height;
  }

  /** Small shapes or pictures of another cover that stand together. */
  sign(elements: readonly CoverElement[]) {
    const [first] = elements;
    // A rule across the page runs as far as the text does.
    if (elements.length === 1 && first.type === "shape" && first.width > 90) {
      this.add({ ...first, x: 0, y: this.height, width: 0, rotation: 0 }, 0, "own", true);
      this.height += first.height;
      return;
    }
    const x = Math.min(...elements.map((element) => element.x)), y = Math.min(...elements.map((element) => element.y));
    for (const element of [...elements].sort((a, b) => a.zIndex - b.zIndex)) this.add({ ...element, x: element.x - x, y: element.y - y + this.height }, Math.min(this.width, element.x - x + element.width), "own");
    this.fits &&= elements.every((element) => element.x - x + element.width <= this.width);
    this.height += Math.max(...elements.map((element) => element.y - y + element.height));
  }

  /** A heavy rule as wide as the text. */
  bar(height: number, tone: Tone) {
    this.accent("Rule", "rectangle", { x: 0, y: this.height, width: 0, height }, tone, true);
    this.height += height;
  }

  /** A short rule. */
  rule(width: number, height: number) {
    this.accent("Rule", "rectangle", { x: 0, y: this.height, width, height }, BRAND);
    this.height += height;
  }

  squares(size: number) {
    this.accent("First square", "rectangle", { x: 0, y: this.height, width: size, height: size }, BRAND);
    this.accent("Second square", "rectangle", { x: size, y: this.height, width: size, height: size }, ACCENT);
    this.height += size;
  }

  slopes(size: number) {
    this.accent("Upper slope", "triangle", { x: 0, y: this.height, width: size * 1.7, height: size }, ACCENT);
    this.accent("Lower slope", "triangle", { x: 0, y: this.height + size * 0.35, width: size * 1.1, height: size * 0.65 }, BRAND);
    this.height += size;
  }

  bands() {
    for (const tone of [ACCENT, BRAND, ["deep", "accent"]] as const) {
      this.accent("Band", "rectangle", { x: 0, y: this.height, width: 0, height: 1.4 }, tone, true);
      this.height += 2.4;
    }
    this.height -= 1;
  }

  ring(radius: number, stroke: number) {
    this.accent("Ring", "ellipse", { x: 0, y: this.height, width: radius * 2, height: radius * 2 }, ACCENT);
    const ring = this.parts[this.parts.length - 1].element as CoverShapeElement;
    Object.assign(ring, { fill: null, stroke: "#000000", strokeWidth: stroke * 72 / 25.4 });
    this.height += radius * 2;
  }

  /** Three circles in each other. */
  circles(radius: number) {
    ([[radius, BRAND], [radius * 0.66, ACCENT], [radius * 0.32, ["deep", "onDeep"]]] as const).forEach(([size, tone]) =>
      this.accent("Circle", "ellipse", { x: radius - size, y: this.height + radius - size, width: size * 2, height: size * 2 }, tone));
    this.height += radius * 2;
  }

  /** A bar along the left side of everything that follows. */
  column(width: number, gap: number) {
    this.accent("Bar", "rectangle", { x: 0, y: this.height, width, height: 0 }, BRAND);
    this.left = width + gap;
  }

  /** Where something of this height stands beside the small lines, and how far they run. Under the title when it does not fit there. */
  smallText(height: number): { y: number; width: number } {
    const lines = this.parts.filter(({ element }) => element.type === "text" && element.role !== "title" && coverTextValue(this.policy, element)).map(({ element }) => element as CoverTextElement);
    const title = this.parts.find(({ element }) => element.role === "title")!.element;
    const top = Math.min(this.height, ...lines.map((line) => line.y)), bottom = Math.max(0, ...lines.map((line) => line.y + line.height));
    return { y: top + height + 3 <= title.y ? top : Math.max(title.y + title.height + 3, bottom - height), width: Math.max(0, ...lines.map((line) => measureText(this.policy, line).width)) };
  }

  /** The layers at a place on the page. Text boxes keep the room they have between `left` and `right`, so the lines break where they were measured. */
  placed(x: number, y: number, left: number, right: number): StackPart[] {
    const middle = x + this.seen / 2;
    return this.parts.map(({ element, tone, stretch }) => {
      const width = stretch ? this.seen : element.width;
      const height = element.height || this.height - element.y;
      if (this.align === "center") {
        const room = element.type === "text" ? Math.min(width, Math.min(middle - left, right - middle) * 2) : width;
        return { tone, element: { ...element, x: middle - room / 2, y: y + element.y, width: room, height } };
      }
      return { tone, element: { ...element, x: x + element.x, y: y + element.y, width: element.type === "text" ? Math.min(width, right - x - element.x) : width, height } };
    });
  }
}
