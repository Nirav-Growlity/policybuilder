/**
 * How well cover text reads on the page it is printed over, from the pixels
 * alone. Runs in the browser and on the server: `readCoverGround` in
 * cover-contrast.ts draws the page with sharp, the cover editor with a canvas.
 */
import { COVER_HEIGHT_MM, COVER_WIDTH_MM, coverTextValue } from "../cover-composition";
import { mixCoverColor } from "../cover-gallery/palettes";
import { coverGradientLine, coverHighlightBands, coverLetterMetrics, coverShapeGeometry, coverTextLines, resolveCoverTextLayout, type CoverArea } from "../cover-renderer";
import type { CoverTextBox, CoverTextColours } from "../cover-text-styles";
import { deriveColours } from "../cover-text-styles/colours";
import { elementBounds } from "../cover-text-styles/kit";
import { findTitle } from "../cover-text-styles/title";
import { channels, luminance, ratio, type Rgb } from "../logo-mark";
import type { CoverComposition, CoverElement, CoverShapeElement, CoverTextElement, Policy } from "../types";
import { onBand } from "./cover";

/** The page without its layers, as raw RGB. */
export type CoverGround = { width: number; height: number; pixels: Uint8Array };

/** Pixels of a ground per mm of the page. */
export const COVER_GROUND_PX_PER_MM = 4;
/** The size every ground is drawn at. */
export const COVER_GROUND_PX = { width: COVER_WIDTH_MM * COVER_GROUND_PX_PER_MM, height: COVER_HEIGHT_MM * COVER_GROUND_PX_PER_MM };
const MM_PER_POINT = 25.4 / 72;
/** Distance between two measured points, mm. Finer than the strokes of 9 pt text; larger letters need no more points than small ones. */
const stepMm = (em: number) => Math.min(1.25, Math.max(0.5, em / 12));

/** Perceived lightness, 0 to 100, so "busy" means the same on dark and on light artwork. */
const lightness = (value: number) => value > 0.008856 ? 116 * Math.cbrt(value) - 16 : 903.3 * value;
const blend = (under: Rgb, over: Rgb, amount: number): Rgb => [0, 1, 2].map((index) => under[index] + (over[index] - under[index]) * amount) as Rgb;

/** The colour a shape paints at a point on the page. Nothing when it does not reach there. */
function shapeColourAt(shape: CoverShapeElement, x: number, y: number): Rgb | undefined {
  if (shape.shape === "line" || (!shape.gradient && !shape.fill)) return undefined;
  const angle = -shape.rotation * Math.PI / 180;
  const dx = x - shape.x - shape.width / 2, dy = y - shape.y - shape.height / 2;
  const px = dx * Math.cos(angle) - dy * Math.sin(angle) + shape.width / 2;
  const py = dx * Math.sin(angle) + dy * Math.cos(angle) + shape.height / 2;
  if (px < 0 || py < 0 || px > shape.width || py > shape.height) return undefined;
  const path = coverShapeGeometry(shape);
  if (path.kind === "ellipse" && Math.hypot((px - path.cx) / (shape.width / 2), (py - path.cy) / (shape.height / 2)) > 1) return undefined;
  // Right angle at the bottom left.
  if (path.kind === "polygon" && py / shape.height < px / shape.width) return undefined;
  if (path.kind === "rect" && path.radius > 0) {
    const cornerX = Math.max(path.radius - px, px - (shape.width - path.radius), 0);
    const cornerY = Math.max(path.radius - py, py - (shape.height - path.radius), 0);
    if (Math.hypot(cornerX, cornerY) > path.radius) return undefined;
  }
  if (!shape.gradient) return channels(shape.fill!);
  const line = coverGradientLine(shape.gradient, shape.width, shape.height);
  const lx = line.x2 - line.x1, ly = line.y2 - line.y1;
  const along = ((px - line.x1) * lx + (py - line.y1) * ly) / (lx * lx + ly * ly || 1);
  return blend(channels(shape.gradient.from), channels(shape.gradient.to), Math.min(1, Math.max(0, along)));
}

/** One patch of ground, about as wide as a letter is tall: a word is lost as soon as one letter is. */
type Patch = {
  /** Sorted, and at most `PATCH_SAMPLES` evenly spread over the patch's own. */
  luminances: Float64Array;
  /** Difference in lightness between its dark and its light spots. */
  spread: number;
};
const PATCH_SAMPLES = 60;

export type CoverTextGround = {
  element: CoverTextElement;
  /** 4.5 for small text, 3 for large letters. */
  minimum: number;
  patches: Patch[];
  /** The typical colour behind the text. */
  colour: string;
};

function patchOf(points: Rgb[]): Patch {
  const sorted = Float64Array.from(points, luminance).sort();
  const at = (share: number) => sorted[Math.round((sorted.length - 1) * share)];
  const count = Math.min(PATCH_SAMPLES, sorted.length);
  return { luminances: Float64Array.from({ length: count }, (_, index) => at(count > 1 ? index / (count - 1) : 0)), spread: lightness(at(0.95)) - lightness(at(0.05)) };
}

/** The middle value of each channel, counted instead of sorted: a long title has tens of thousands of points. */
function colourOf(points: Rgb[]): string {
  const counts = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  for (const point of points) for (let index = 0; index < 3; index += 1) counts[index][Math.round(point[index])] += 1;
  const middle = counts.map((count) => {
    let value = 0;
    for (let seen = count[0]; seen <= points.length / 2 && value < 255; seen += count[value]) value += 1;
    return value;
  });
  return `#${middle.map((value) => value.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

function pixelAt({ width, height, pixels }: CoverGround, x: number, y: number): Rgb | undefined {
  const column = Math.floor(x * COVER_GROUND_PX_PER_MM), row = Math.floor(y * COVER_GROUND_PX_PER_MM);
  if (column < 0 || row < 0 || column >= width || row >= height) return undefined;
  const offset = (row * width + column) * 3;
  return [pixels[offset], pixels[offset + 1], pixels[offset + 2]];
}

/** The artwork at a point with the shapes over it, lowest first. Undefined off the page. */
export function paintAt(ground: CoverGround, shapes: readonly CoverShapeElement[], x: number, y: number): Rgb | undefined {
  let colour = pixelAt(ground, x, y);
  if (!colour) return undefined;
  for (const shape of shapes) {
    const paint = shapeColourAt(shape, x, y);
    if (paint) colour = blend(colour, paint, shape.opacity);
  }
  return colour;
}

/** The shapes drawn before this layer, or all of them. Layers with the same z-index stack in their order. */
function shapesUnder(composition: CoverComposition, above?: CoverElement): CoverShapeElement[] {
  const stack = [...composition.elements].sort((a, b) => a.zIndex - b.zIndex);
  return (above ? stack.slice(0, stack.indexOf(above)) : stack).filter((item): item is CoverShapeElement => item.type === "shape" && item.visible);
}

export function areaPoints(ground: CoverGround, shapes: readonly CoverShapeElement[], area: CoverArea): Rgb[] {
  const points: Rgb[] = [];
  for (let y = area.y; y <= area.y + area.height; y += 2) for (let x = area.x; x <= area.x + area.width; x += 2) {
    const paint = paintAt(ground, shapes, x, y);
    if (paint) points.push(paint);
  }
  return points;
}

/** The typical colour under the title: the artwork and the user's own shapes there, without the title's accents. */
export function coverColourBehindTitle(ground: CoverGround, composition: CoverComposition, box: CoverArea): string {
  const points = areaPoints(ground, shapesUnder(composition, findTitle(composition).texts[0]).filter((shape) => !shape.role), box);
  return points.length ? colourOf(points) : composition.background.color;
}

/** The policy's own colours for a title on this artwork, chosen for what is really behind it. */
export function titleColoursOnArtwork(policy: Policy, ground: CoverGround, composition: CoverComposition, box: CoverTextBox): CoverTextColours {
  return deriveColours(policy, composition, box, coverColourBehindTitle(ground, composition, box));
}

/** The quietest of the usual places for a title, for artwork without one. */
export function calmTitleBox(ground: CoverGround): CoverTextBox {
  const boxes = [66, 90, 120, 150, 180, 200].flatMap((y) => [22, 62].map((x) => ({ x, y, width: 126, height: 64 })));
  const spreads = boxes.map((box) => patchOf(areaPoints(ground, [], box)).spread);
  // The first box wins unless another one is clearly quieter.
  return boxes[spreads.reduce((best, spread, index) => spread < spreads[best] - 3 ? index : best, 0)];
}

/** Measured grounds of one artwork, by all that decides them. Trying colours does not move a letter. */
export type GroundCache = Map<string, Omit<CoverTextGround, "element"> | undefined>;

/** What lies behind the printed letters of one text. Undefined when it prints nothing on the page. */
export function coverTextGround(policy: Policy, composition: CoverComposition, element: CoverTextElement, ground: CoverGround, cache?: GroundCache): CoverTextGround | undefined {
  // Only shapes that reach the text, with a little room for what letters paint past their box.
  const { x, y, width, height } = elementBounds({ ...element, x: element.x - 5, y: element.y - 5, width: element.width + 10, height: element.height + 10 });
  const under = shapesUnder(composition, element).filter((shape) => {
    const area = elementBounds(shape);
    return area.x < x + width && x < area.x + area.width && area.y < y + height && y < area.y + area.height;
  });
  const measure = () => measureTextGround(policy, composition, element, ground, under);
  if (!cache) return measure();
  const plain: Partial<CoverTextElement> = { ...element };
  for (const look of ["color", "gradient", "outline", "hollow", "offsetShadow", "shadow", "id", "name", "zIndex"] as const) delete plain[look];
  const key = JSON.stringify([plain, under.map((shape) => ({ ...shape, id: "", name: "", zIndex: 0 }))]);
  if (!cache.has(key)) cache.set(key, measure());
  const found = cache.get(key);
  return found && { ...found, element };
}

function measureTextGround(policy: Policy, composition: CoverComposition, element: CoverTextElement, ground: CoverGround, under: readonly CoverShapeElement[]): CoverTextGround | undefined {
  const value = coverTextValue(policy, element);
  if (!element.visible || !value.trim()) return undefined;
  const layout = resolveCoverTextLayout(value, element, composition);
  const { fontSize, bold, highlight } = layout.presentation;
  const em = fontSize * MM_PER_POINT;
  const { capital } = coverLetterMetrics(element.fontFamily);
  const tail = value === value.toUpperCase() ? 0 : 0.2;
  const bands = coverHighlightBands(element, layout);
  const step = stepMm(em);
  const height = Math.max(element.height, layout.contentHeightMm);
  const angle = element.rotation * Math.PI / 180;
  const all: Rgb[] = [];
  const patches: Patch[] = [];
  for (const line of coverTextLines(element, layout).filter(({ text }) => text.trim())) {
    const top = line.baseline - capital * em;
    const bottom = line.baseline + tail * em;
    const count = Math.max(1, Math.round(line.width / Math.max(em, 3)));
    for (let index = 0; index < count; index += 1) {
      const points: Rgb[] = [];
      const end = line.x + line.width * (index + 1) / count;
      for (let x = line.x + line.width * index / count; x < end; x += step) for (let y = top; y <= bottom; y += step) {
        const dx = x - element.width / 2, dy = y - height / 2;
        const pageX = element.x + element.width / 2 + dx * Math.cos(angle) - dy * Math.sin(angle);
        const pageY = element.y + height / 2 + dx * Math.sin(angle) + dy * Math.cos(angle);
        let colour = paintAt(ground, under, pageX, pageY);
        if (!colour) continue;
        if (highlight && bands.some((band) => x >= band.x && x <= band.x + band.width && y >= band.y && y <= band.y + band.height)) colour = blend(colour, channels(highlight.color), element.opacity);
        points.push(colour);
      }
      if (points.length) patches.push(patchOf(points));
      // One by one: a long text has more points than a call may have arguments.
      for (const point of points) all.push(point);
    }
  }
  if (!patches.length) return undefined;
  return { element, minimum: fontSize >= 18 || (fontSize >= 14 && bold) ? 3 : 4.5, patches, colour: colourOf(all) };
}

/** Lightness differences within a letter's width that do not disturb reading. */
const CALM_SPREAD = 8;
/** The soft shadow is black at .88 close to the letters and .55 around them; about this much of it lies behind a stroke. */
export const SHADOW_AMOUNT = 0.5;

/**
 * How well one colour reads on the ground, where 1 is just enough: the contrast
 * in the worst patch over the contrast wanted there. A fifth of a patch may be
 * worse, because a speck does not hide a letter. On busy ground letters compete
 * with the shapes behind them, so up to twice the contrast is wanted.
 */
export function coverReadability(ground: CoverTextGround, colour: string, shadow = false): number {
  const ink = luminance(channels(colour));
  let worst = Infinity;
  const under = shadow ? (1 - SHADOW_AMOUNT) ** 2.2 : 1;
  for (const { luminances, spread } of ground.patches) {
    // The least contrast is at the luminances nearest to the ink's, so walk outwards from there.
    let above = 0;
    while (above < luminances.length && luminances[above] * under < ink) above += 1;
    let below = above - 1;
    let contrast = 21;
    for (let left = Math.floor((luminances.length - 1) * 0.2); left >= 0; left -= 1) {
      const lower = below >= 0 ? ratio(ink, luminances[below] * under) : Infinity;
      const higher = above < luminances.length ? ratio(ink, luminances[above] * under) : Infinity;
      contrast = Math.min(lower, higher);
      if (lower <= higher) below -= 1;
      else above += 1;
    }
    // The shadow does not calm the ground: shapes still show through it between the letters.
    const busy = Math.min(1, Math.max(0, spread - CALM_SPREAD) / 40);
    worst = Math.min(worst, contrast / (ground.minimum * (1 + busy)));
  }
  return worst;
}

/** Every colour a text's letters are drawn with. */
export function coverTextInks(policy: Policy, composition: CoverComposition, element: CoverTextElement): string[] {
  const { presentation } = resolveCoverTextLayout(coverTextValue(policy, element), element, composition);
  if (presentation.hollow && presentation.outline) return [presentation.outline.color];
  return presentation.gradient ? [presentation.gradient.from, presentation.gradient.to] : [presentation.color];
}

/** Readability of a text as it prints: its weakest colour, with its shadow if it has one. */
export function coverTextReadability(policy: Policy, composition: CoverComposition, ground: CoverTextGround): number {
  const { presentation } = resolveCoverTextLayout(coverTextValue(policy, ground.element), ground.element, composition);
  return Math.min(...coverTextInks(policy, composition, ground.element).map((colour) => coverReadability(ground, colour, Boolean(presentation.textShadow))));
}

const INK_LIGHT = "#FFFFFF";
const INK_DARK = "#0B1215";
/** A colour that has to change goes to a comfortable contrast, not to just enough, or it looks washed out. */
const COMFORTABLE = 7;
/** Below this difference between its channels a colour reads as grey, white or black. */
const COLOURFUL = 48;

const chroma = (hex: string) => Math.max(...channels(hex)) - Math.min(...channels(hex));

/** The colour's hue at another lightness, 0 to 1. Mixing with white or black would turn it grey. */
function atLightness(hex: string, lightness: number): string {
  const [red, green, blue] = channels(hex).map((value) => value / 255);
  const top = Math.max(red, green, blue), low = Math.min(red, green, blue), spread = top - low;
  if (!spread) return mixCoverColor("#000000", "#FFFFFF", lightness);
  const sixth = top === red ? ((green - blue) / spread + 6) % 6 : top === green ? (blue - red) / spread + 2 : (red - green) / spread + 4;
  const reach = Math.min(0.85, spread / (1 - Math.abs(top + low - 1) || 1)) * Math.min(lightness, 1 - lightness);
  return `#${[0, 8, 4].map((offset) => {
    const k = (offset + sixth * 2) % 12;
    return Math.round((lightness - reach * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255).toString(16).padStart(2, "0");
  }).join("")}`.toUpperCase();
}

/**
 * A colour to use instead of one that cannot be read: its own hue, lighter or
 * darker, as long as that still looks like a colour, else a shade of `own`, the
 * cover's own colour for this text. When nothing is comfortable, the best there is.
 */
export function comfortableColour(wanted: string, grounds: readonly CoverTextGround[], shadow: boolean, own?: string): { colour: string; score: number } {
  const judge = (colour: string) => {
    let score = Infinity, comfort = Infinity;
    for (const ground of grounds) {
      const reads = coverReadability(ground, colour, shadow);
      score = Math.min(score, reads);
      comfort = Math.min(comfort, reads * ground.minimum / COMFORTABLE);
    }
    return { colour, score, comfort };
  };
  let best = judge(wanted.toUpperCase());
  const search = (colours: string[]) => {
    for (const colour of colours) {
      const item = judge(colour);
      if (item.score > best.score) best = item;
      if (item.comfort >= 1) return item;
    }
    return undefined;
  };
  const steps = Array.from({ length: 24 }, (_, index) => (index + 1) / 24);
  const shades = (colour: string) => {
    const [top, low] = [Math.max(...channels(colour)), Math.min(...channels(colour))];
    const from = (top + low) / 510;
    // Both directions at each distance, so the nearest shade wins.
    return steps.flatMap((step) => [from + step, from - step].filter((value) => value > 0.05 && value < 0.95).map((value) => atLightness(colour, value))).filter((shade) => chroma(shade) >= COLOURFUL);
  };
  const plain = [INK_LIGHT, INK_DARK].flatMap((ink) => steps.map((step) => ({ step, colour: mixCoverColor(own ?? wanted, ink, step) }))).sort((a, b) => a.step - b.step).map(({ colour }) => colour);
  return (chroma(wanted) >= COLOURFUL ? search(shades(wanted)) : undefined)
    ?? (own ? search([own.toUpperCase(), ...(chroma(own) >= COLOURFUL ? shades(own) : [])]) : undefined)
    ?? search(plain)
    ?? best;
}

/** The wanted colour when it reads on every ground, else a comfortable one. A `score` below 1 is still hard to read. */
export function readableCoverColour(wanted: string, grounds: readonly CoverTextGround[], shadow = false, own?: string): { colour: string; score: number } {
  const score = Math.min(...grounds.map((ground) => coverReadability(ground, wanted, shadow)));
  if (score >= 1) return { colour: wanted.toUpperCase(), score };
  const found = comfortableColour(wanted, grounds, shadow, own);
  return { colour: found.colour, score: found.score };
}

/**
 * Small text in one colour: a readable one first, then bold with the soft
 * shadow, and on artwork too restless for that a band.
 */
export function settleGroup(policy: Policy, composition: CoverComposition, group: readonly CoverTextElement[], ground: CoverGround, own: string, tone: string): readonly CoverTextElement[] {
  const grounds = group.flatMap((element) => coverTextGround(policy, composition, element, ground) ?? []);
  if (!grounds.length) return group;
  const plain = readableCoverColour(group[0].color, grounds, false, own);
  if (plain.score >= 1) return group.map((element) => ({ ...element, color: plain.colour }));
  const shadowed = readableCoverColour(group[0].color, grounds, true, own);
  if (shadowed.score >= 1) return group.map((element) => ({ ...element, color: shadowed.colour, shadow: true, bold: true }));
  return group.map((element) => onBand(policy, element, tone));
}

/** Whether a real part of this place is too close to the colour for a logo in that tone. */
export function hides(points: readonly Rgb[], hex: string): boolean {
  const tone = luminance(channels(hex));
  return points.filter((point) => ratio(luminance(point), tone) < 2.5).length > points.length * 0.1;
}
