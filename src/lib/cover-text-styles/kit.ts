import { coverFontHasBold, coverTextValue } from "../cover-composition";
import { coverContrast, mixCoverColor, readable } from "../cover-gallery/palettes";
import { TALL_LINE, coverBaselineEm, coverHighlightBands, coverLetterMetrics, coverTextLines, hasTallMarks, measureCoverTextMm, resolveCoverTextLayout } from "../cover-renderer";
import type { CoverElement, CoverShapeElement, CoverTextContent, CoverTextElement, Policy } from "../types";
import type { CoverTextBox, CoverTextColours, CoverTextStyle, CoverTextStyleInput } from "./types";

/** Shared fitting and placing for the text styles. Lengths are mm, type sizes pt. */

export const MM = 25.4 / 72;
export const TITLE_GROUP = "cover-title";
const MAX_SIZE = 96;
/** How far a letter may reach past its box, so a title near the page edge stays on the page. */
const MAX_OVERHANG_MM = 14;
const AUTHORED = { sourceTemplateId: "", authored: true } as const;

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round = (value: number) => Math.round(value * 100) / 100;
const roundUp = (value: number) => Math.ceil(value * 100 - 1e-6) / 100;

export type Face = {
  font: string;
  lineHeight: number;
  bold?: boolean;
  italic?: boolean;
  caps?: boolean;
  /** Letter spacing as a share of the size, so it grows with the letters. */
  track?: number;
};

export type Fit = {
  /** Largest size, pt. */
  max?: number;
  /** Below this the text takes another line instead of shrinking. */
  min?: number;
  /** Widest it may be, mm. The block's width when left out. */
  width?: number;
  lines?: number;
  /** Tallest all its lines may be together, mm. */
  height?: number;
  /** How much larger the letters must get before another line is worth it. */
  gain?: number;
  /** Sizes and width are already in step with the rest of the block. */
  fixed?: boolean;
};

type Part = "lead" | "last";

/** A part of the title at its size, not yet placed. */
export type Setting = {
  part: Part;
  face: Face;
  content: CoverTextContent;
  size: number;
  em: number;
  letterSpacing: number;
  lines: number;
  /** Width of the element, and of its widest printed line. */
  width: number;
  ink: number;
  /** Height of the element's line boxes. */
  height: number;
  /** From the element's top to the top of its letters, and to their feet. */
  inkTop: number;
  inkBottom: number;
};

export type Placed = { element: CoverTextElement; setting: Setting; left: number; right: number; top: number; bottom: number };

type Effects = Pick<CoverTextElement, "gradient" | "outline" | "hollow" | "offsetShadow" | "highlight">;

type ShapeLook = { radius?: number; rotation?: number; opacity?: number; stroke?: string; strokeWidth?: number };

const SCRIPT_FACES = new Set(["Great Vibes", "Dancing Script", "Pacifico", "Caveat"]);

/** The largest size whose overhanging strokes stay within the page margin. */
export function largestSize(font: string): number {
  return Math.min(MAX_SIZE, Math.floor(MAX_OVERHANG_MM / (Math.max(0.3, coverLetterMetrics(font).side) * MM)));
}

/** The colour, or the nearest shade of it that reads on the ground at this size. */
export function onGround(color: string, ground: string, size: number): string {
  return readable(color.toUpperCase(), ground.toUpperCase(), size >= 18 ? 3.2 : 4.7);
}

/** Text for a solid fill: whichever of the two reads better on it. */
export function onFill(fill: string, light: string, dark: string): string {
  return readable(coverContrast(light, fill) >= coverContrast(dark, fill) ? light : dark, fill, 4.8);
}

export const isDark = (color: string) => coverContrast(color, "#FFFFFF") > coverContrast(color, "#000000");
export const mix = mixCoverColor;

/** The colour's hue at full strength and the lightness asked for: for marker bands and poster shadows. */
export function vivid(color: string, lightness: number): string {
  const [red, green, blue] = [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16) / 255);
  const top = Math.max(red, green, blue);
  const spread = top - Math.min(red, green, blue);
  if (!spread) return mixCoverColor("#FFC940", "#FFFFFF", Math.max(0, lightness - 0.6));
  const sixth = top === red ? ((green - blue) / spread + 6) % 6 : top === green ? (blue - red) / spread + 2 : (red - green) / spread + 4;
  const reach = 0.85 * Math.min(lightness, 1 - lightness);
  return `#${[0, 8, 4].map((offset) => {
    const k = (offset + sixth * 2) % 12;
    return Math.round((lightness - reach * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255).toString(16).padStart(2, "0");
  }).join("")}`.toUpperCase();
}

/** Least room between the bands of two lines, mm. */
const BAND_GAP = 0.4;

/** The row a highlight band needs, with the gap to the next one, mm. */
export function bandHeight(policy: Policy, element: CoverTextElement, padding = 0): number {
  const banded: CoverTextElement = { ...element, highlight: { color: "#000000", padding, radius: 0 } };
  return (coverHighlightBands(banded, resolveCoverTextLayout(coverTextValue(policy, banded), banded, AUTHORED))[0]?.height ?? 0) + BAND_GAP;
}

/** The padding wanted for a highlight band, or as much of it as keeps the band inside its own row. */
export function bandPadding(policy: Policy, element: CoverTextElement, wanted: number): number {
  const row = element.fontSize * MM * element.lineHeight;
  let padding = wanted;
  while (padding > 0 && bandHeight(policy, element, padding) > row) padding = Math.max(0, round(padding - 0.05));
  return padding;
}

const words = (value: string) => value.split(/\s+/).filter(Boolean);

/** One composition of a title, built from the top down in coordinates of its own box. */
export class Block {
  private readonly items: CoverElement[] = [];
  private accents = 0;
  readonly width: number;
  readonly boxHeight: number;
  readonly align: CoverTextElement["align"];
  readonly colours: CoverTextColours;
  /** False for a one-word title, which is set as `main` alone. */
  readonly split: boolean;
  /** The part that carries the title, and the quiet one after it. */
  readonly main: Part;

  constructor(private readonly input: CoverTextStyleInput, private readonly scale: number) {
    this.width = input.box.width;
    this.boxHeight = input.box.height;
    this.align = input.align;
    this.colours = input.colours;
    this.split = Boolean(this.value("lead").trim());
    this.main = this.split ? "lead" : "last";
  }

  value(part: Part, caps = false): string {
    return coverTextValue(this.input.policy, { content: this.input.title[part], uppercase: caps });
  }

  /** A letter colour that reads on what is behind the title. */
  ink(color: string, size: number): string {
    return onGround(color, this.colours.behind, size);
  }

  /** Sizes a part so it fills the width with whole words, on as few lines as gives it good size. */
  set(part: Part, wanted: Face, fit: Fit = {}): Setting {
    const value = this.value(part, wanted.caps);
    const tall = hasTallMarks(value);
    // Rows as tall as the marks, and no space between the letters: it tears the marks off.
    const face = tall ? { ...wanted, track: 0, lineHeight: Math.max(TALL_LINE, wanted.lineHeight) } : wanted;
    const bold = Boolean(face.bold) && coverFontHasBold(face.font);
    const font = { fontFamily: face.font, bold, italic: Boolean(face.italic) };
    const track = face.track ?? 0;
    const scale = fit.fixed ? 1 : this.scale;
    // The width stays: narrowing it would only give a long title more lines.
    const maxWidth = fit.width ?? this.width;
    const tallest = (fit.height ?? Infinity) * scale;
    // A short title has room to be larger than a long one.
    const boost = part === this.main && value.length <= 12 ? 1.35 : 1;
    const cap = Math.min((fit.max ?? MAX_SIZE) * boost * scale, largestSize(face.font));
    const min = Math.min(fit.min ?? 9, cap);
    const spacing = (size: number) => round(clamp(track * size, -2, 20));
    const probe = { ...font, lineHeight: face.lineHeight, verticalAlign: undefined, height: 10, type: "text", color: "#000000" } as unknown as CoverTextElement;
    const lay = (size: number, width: number) => resolveCoverTextLayout(value, { ...probe, fontSize: size, letterSpacing: spacing(size), width }, AUTHORED).lines;
    const wide = (text: string, size: number) => measureCoverTextMm(text, font, size, spacing(size));
    const whole = (lines: string[]) => words(lines.join(" ")).join(" ") === words(value).join(" ");

    const all = words(value);
    const paragraphs = value.split(/\r?\n/).length;
    const longest = Math.max(1, ...all.map((word) => measureCoverTextMm(word, font, 100, track * 100)));
    const single = Math.max(longest, measureCoverTextMm(value.replace(/\s+/g, " "), font, 100, track * 100));
    // Widths add up, so each word is measured once and trying a width is only arithmetic.
    const space = measureCoverTextMm(" ", font, 100, track * 100);
    const measured = value.split(/\r?\n/).map((paragraph) => paragraph ? paragraph.split(/\s+/).map((word) => ({ word, width: measureCoverTextMm(word, font, 100, track * 100) })) : []);
    /** The lines at this width and 100 pt, or nothing when a word would be cut. */
    const wrap = (width: number): string[] | undefined => {
      const lines: string[] = [];
      for (const paragraph of measured) {
        let line = "";
        let taken = 0;
        for (const { word, width: own } of paragraph) {
          const wanted = line ? taken + space + own : own;
          if (wanted <= width) {
            line = line ? `${line} ${word}` : word;
            taken = wanted;
            continue;
          }
          if (line) lines.push(line);
          if (own > width) return undefined;
          line = word;
          taken = own;
        }
        lines.push(line);
      }
      return lines;
    };
    const found = new Map<number, number>();
    /** The narrowest width, at 100 pt, that sets the text in this many lines. */
    const narrowest = (count: number) => {
      const known = found.get(count);
      if (known) return known;
      let low = longest;
      let high = single + 1;
      for (let step = 0; step < 18 && high - low > 0.2; step += 1) {
        const middle = (low + high) / 2;
        const lines = wrap(middle);
        if (lines && lines.length <= count) high = middle;
        else low = middle;
      }
      found.set(count, high);
      return high;
    };

    // A long typed title may run to more lines before it gives up size.
    const most = Math.max(paragraphs, Math.min(all.length, (fit.lines ?? 2) + (all.length > 8 ? 2 : 0)));
    let best = { count: paragraphs, size: 0 };
    for (let count = paragraphs; count <= Math.max(most, Math.min(all.length, 12)); count += 1) {
      // More lines than asked for only when the text would otherwise be tiny.
      if (count > most && best.size >= Math.min(min * 1.5, cap)) break;
      const narrow = narrowest(count);
      const size = Math.min(cap, 100 * (maxWidth - 0.8) / narrow, tallest / (count * face.lineHeight * MM));
      // A line that opens with "&" reads badly, so such a break has to earn much more.
      const awkward = wrap(narrow)?.some((line) => line.startsWith("&"));
      const worth = awkward ? size * 0.75 : size;
      if (worth > best.size * (count > most ? 1 : fit.gain ?? 1.18)) best = { count, size: worth };
    }

    let size = Math.max(4, Math.floor(best.size * 2) / 2);
    // Wrapped at the narrowest width that takes this many lines, so they come out even.
    const balanced = narrowest(best.count);
    let limit = Math.min(maxWidth, balanced * size / 100 + 0.8);
    let lines = lay(size, limit);
    while (size > 4 && (!whole(lines) || lines.length > best.count)) {
      // Small optical sizes run a little wider, so widen before giving up size.
      if (limit < maxWidth) limit = Math.min(maxWidth, limit * 1.02 + 0.5);
      else size -= 0.5;
      lines = lay(size, limit);
    }
    const ink = Math.max(0, ...lines.map((line) => wide(line, size) - spacing(size) * MM));
    // Wide enough for the lines, narrow enough that they stay as they are.
    let width = Math.min(maxWidth, roundUp(Math.max(...lines.map((line) => wide(line, size))) + 0.8));
    if (lay(size, width).join("\n") !== lines.join("\n")) width = limit;

    const em = size * MM;
    const metrics = coverLetterMetrics(face.font);
    const upper = value === value.toUpperCase();
    const script = SCRIPT_FACES.has(face.font);
    const ascender = tall ? 1.02 : script ? metrics.top * 0.92 : upper ? metrics.capital : Math.max(metrics.capital * 1.06, 0.74);
    const descender = tall ? 0.25 : upper ? 0.02 : script ? metrics.bottom * 0.85 : 0.22;
    const baseline = coverBaselineEm(face.font, face.lineHeight);
    return {
      part, face, content: this.input.title[part], size, em, letterSpacing: spacing(size), lines: lines.length, width: roundUp(width), ink,
      height: roundUp(lines.length * em * face.lineHeight),
      inkTop: (baseline - ascender) * em,
      inkBottom: ((lines.length - 1) * face.lineHeight + baseline + descender) * em,
    };
  }

  /** The quiet part at a size that follows the main one, on one line where the width allows. */
  sub(part: Part, face: Face, size: number, width = this.width): Setting {
    return this.set(part, face, { max: size, min: Math.min(size, 11), width, lines: 1, fixed: true });
  }

  /** Where the letters start inside the element's width. */
  inkOffset(setting: Setting): number {
    const free = setting.width - setting.ink - setting.letterSpacing * MM;
    return this.align === "left" ? 0 : this.align === "right" ? free : free / 2;
  }

  /** The last printed line of a placed text, in the block's coordinates. */
  lastLine({ element }: Placed): { left: number; width: number; baseline: number; text: string } {
    const layout = resolveCoverTextLayout(coverTextValue(this.input.policy, element), element, AUTHORED);
    const line = coverTextLines(element, layout).at(-1)!;
    return { left: element.x + line.x, width: line.width, baseline: element.y + line.baseline, text: line.text };
  }

  /** How tall the letters of a setting are, from the top of the first line to the feet of the last. */
  inkHeight(setting: Setting): number {
    return setting.inkBottom - setting.inkTop;
  }

  /**
   * Places a setting with the top of its letters at `top`. It lines up with the
   * title's side of the block, or of the `from`..`to` part of it.
   */
  put(setting: Setting, options: { top: number; color: string; from?: number; to?: number; x?: number; name?: string } & Effects): Placed {
    const { top, color, from = 0, to = this.width, x, name, ...effects } = options;
    const align = this.align;
    const left = x ?? (align === "left" ? from : align === "right" ? to - setting.width : (from + to - setting.width) / 2);
    const element: CoverTextElement = {
      id: `${TITLE_GROUP}-${setting.part}`,
      type: "text",
      role: !this.split ? "titleLast" : setting.part === "lead" ? "titleLead" : "titleLast",
      groupId: TITLE_GROUP,
      name: name ?? (!this.split ? "Policy title" : setting.part === "lead" ? "Title" : "Title, last word"),
      x: left,
      y: top - setting.inkTop,
      width: setting.width,
      height: setting.height,
      aspectLocked: false,
      rotation: 0,
      opacity: 1,
      zIndex: 0,
      visible: true,
      locked: false,
      content: { ...setting.content },
      fontFamily: setting.face.font,
      fontSize: setting.size,
      color: color.toUpperCase(),
      bold: Boolean(setting.face.bold) && coverFontHasBold(setting.face.font),
      italic: Boolean(setting.face.italic),
      underline: false,
      align,
      lineHeight: setting.face.lineHeight,
      letterSpacing: setting.letterSpacing,
      ...(setting.face.caps ? { uppercase: true } : {}),
      ...effects,
    };
    this.items.push(element);
    const inkLeft = left + this.inkOffset(setting);
    return { element, setting, left: inkLeft, right: inkLeft + setting.ink, top, bottom: element.y + setting.inkBottom };
  }

  private shape(name: string, shape: CoverShapeElement["shape"], box: CoverTextBox, fill: string | null, look: ShapeLook = {}) {
    this.accents += 1;
    this.items.push({
      id: `${TITLE_GROUP}-accent-${this.accents}`,
      type: "shape",
      role: "titleAccent",
      groupId: TITLE_GROUP,
      name,
      ...box,
      aspectLocked: false,
      rotation: look.rotation ?? 0,
      opacity: look.opacity ?? 1,
      zIndex: 0,
      visible: true,
      locked: false,
      shape,
      fill,
      stroke: look.stroke ?? null,
      strokeWidth: look.strokeWidth ?? 1,
      cornerRadius: look.radius ?? 0,
    });
  }

  /** A solid bar. Both sides are at least 1 mm, the least the cover keeps. */
  bar(name: string, x: number, y: number, width: number, height: number, fill: string, look?: ShapeLook) {
    this.shape(name, "rectangle", { x, y, width: Math.max(1, width), height: Math.max(1, height) }, fill.toUpperCase(), look);
  }

  /** A hairline across, centred on `y`. */
  rule(name: string, x: number, y: number, width: number, color: string, points = 0.75) {
    this.shape(name, "line", { x, y: y - 1, width: Math.max(1, width), height: 2 }, null, { stroke: color.toUpperCase(), strokeWidth: points });
  }

  /** Where something `width` wide starts, on the title's side of the block. */
  side(width: number): number {
    return this.align === "left" ? 0 : this.align === "right" ? this.width - width : (this.width - width) / 2;
  }

  /** How far down the drawing reaches. */
  get height(): number {
    const extent = union(this.items);
    return extent.height;
  }

  /** The drawing moved into the box, with its layers together filling it exactly. */
  place(box: CoverTextBox): CoverElement[] {
    const extent = union(this.items);
    const horizontal = this.items.filter((element): element is CoverTextElement => element.type === "text" && !element.rotation);
    // Near the middle of the page the title stays centred on its place, else it holds the top or the bottom.
    const centre = box.y + box.height / 2;
    let anchor = centre < 118 ? "top" : centre > 180 ? "bottom" : "middle";
    if (anchor === "middle" && horizontal.length < 2) anchor = "top";
    const free = Math.max(0, box.height - extent.height);
    const dy = box.y - extent.y + (anchor === "top" ? 0 : anchor === "bottom" ? free : free / 2);
    const right = round(box.x + box.width);
    const bottom = round(box.y + box.height);
    for (const element of this.items) {
      element.x = round(element.x + box.x);
      element.y = round(element.y + dy);
      element.width = round(element.width);
      element.height = round(element.height);
      if (element.rotation) continue;
      element.x = Math.max(box.x, element.x);
      element.width = round(Math.min(element.width, right - element.x));
    }
    this.reachSides(horizontal, box, right);

    const now = union(this.items);
    if (horizontal.length && now.y - box.y > 0.005) {
      const top = horizontal.reduce((a, b) => (b.y < a.y ? b : a));
      top.height = round(top.height + top.y - box.y);
      top.y = box.y;
      top.verticalAlign = "bottom";
    }
    if (horizontal.length && bottom - (now.y + now.height) > 0.005) {
      const low = horizontal.reduce((a, b) => (b.y + b.height > a.y + a.height ? b : a));
      low.height = round(bottom - low.y);
    }
    return this.items;
  }

  /** Widens a text on its free side, where that leaves its letters where they are. */
  private reachSides(texts: CoverTextElement[], box: CoverTextBox, right: number) {
    const lines = (element: CoverTextElement) => resolveCoverTextLayout(coverTextValue(this.input.policy, element), element, AUTHORED).lines.join("\n");
    const resize = (element: CoverTextElement, x: number, width: number) => {
      const next = { ...element, x: round(x), width: round(width) };
      if (lines(next) !== lines(element)) return false;
      element.x = next.x;
      element.width = next.width;
      return true;
    };
    const lowestFirst = [...texts].sort((a, b) => b.y - a.y);
    for (const side of ["left", "right"] as const) {
      const now = union(this.items);
      if (side === "left" ? now.x - box.x < 0.005 : right - (now.x + now.width) < 0.005) continue;
      lowestFirst.some((element) => {
        if (element.align === "center") {
          // Text centred by its letters sits half a letter space off; that much is not seen.
          return Math.abs(element.x + element.width / 2 - (box.x + box.width / 2)) < 1.5 && resize(element, box.x, box.width);
        }
        if (element.align === "left" && side === "right") return resize(element, element.x, right - element.x);
        if (element.align === "right" && side === "left") return resize(element, box.x, element.x + element.width - box.x);
        return false;
      });
    }
  }
}

/** The area of an element's box as it sits on the page, turned by quarter turns or a little. */
export function elementBounds(element: Pick<CoverElement, "x" | "y" | "width" | "height" | "rotation">): CoverTextBox {
  if (!element.rotation) return { x: element.x, y: element.y, width: element.width, height: element.height };
  const angle = element.rotation * Math.PI / 180;
  const width = Math.abs(element.width * Math.cos(angle)) + Math.abs(element.height * Math.sin(angle));
  const height = Math.abs(element.width * Math.sin(angle)) + Math.abs(element.height * Math.cos(angle));
  return { x: element.x + (element.width - width) / 2, y: element.y + (element.height - height) / 2, width, height };
}

export function union(elements: readonly Pick<CoverElement, "x" | "y" | "width" | "height" | "rotation">[]): CoverTextBox {
  const boxes = elements.map(elementBounds);
  if (!boxes.length) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
}

export type StyleSpec = Omit<CoverTextStyle, "build"> & { compose(block: Block): void };

/** A style that shrinks as a whole until it is no taller than its box. */
export function textStyle({ compose, ...spec }: StyleSpec): CoverTextStyle {
  return {
    ...spec,
    build(input) {
      let scale = 1;
      for (;;) {
        const block = new Block(input, scale);
        compose(block);
        if (block.height <= input.box.height + 0.005 || scale < 0.12) return block.place(input.box);
        scale *= Math.max(0.75, Math.min(0.96, Math.sqrt(input.box.height / block.height)));
      }
    },
  };
}
