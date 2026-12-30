import { COVER_BACKGROUND_OVERSCAN, COVER_HEIGHT_MM, COVER_SOFT_SHADOW, COVER_TEXT_EDGE, COVER_WIDTH_MM, coverTextFit, coverTextValue, getCoverTextPresentation, type CoverTextSource } from "./cover-composition";
import { COVER_FONT_GAPS, COVER_LETTER_METRICS } from "./cover-letter-metrics";
import { COVER_DISPLAY_SIZES, COVER_FONT_METRICS, COVER_ITALIC_WIDTH, COVER_METRIC_CHARACTERS } from "./cover-font-metrics";
import { entryOf, escapeXml, visibleCharacters } from "./plain-text";
import type { CoverComposition, CoverElement, CoverGradient, CoverOverlay, CoverShapeElement, CoverTextElement, Policy } from "./types";

export type CoverImageLayer = "background" | Exclude<CoverElement, { type: "text" | "shape" }>;

type CoverSvgOptions = {
  /** Render only the page background when DOCX supplies the layers separately. */
  includeElements?: boolean;
  includeText?: boolean;
  width?: number;
  height?: number;
  resolveAsset?: (assetId: string | undefined) => string | undefined;
  /** Images already cropped to their box. SVG itself can only align an image to thirds. */
  resolveImage?: (layer: CoverImageLayer) => string | undefined;
  /** Draw only these layers, on a transparent page. */
  only?: ReadonlySet<string>;
  /** The part of the page to draw, in mm. */
  area?: CoverArea;
};

export type CoverArea = { x: number; y: number; width: number; height: number };

const MM_PER_POINT = 25.4 / 72;

function alignment(value: number): "Min" | "Mid" | "Max" {
  return value <= 33 ? "Min" : value >= 67 ? "Max" : "Mid";
}

function approximateTextWidth(value: string, fontSize: number, letterSpacing: number): number {
  const estimate = [...value].reduce((total, character) => {
    const factor = character === " " ? 0.28 : /[ilI1.,'`]/.test(character) ? 0.28 : /[MW@#%&]/.test(character) ? 0.82 : 0.52;
    return total + fontSize * factor + letterSpacing;
  }, 0);
  // The shared estimate is intentionally conservative so Word's real font
  // metrics do not push an apparently fitting line past the saved box edge.
  return estimate * 1.08;
}

type FaceWidths = Map<string, number>;
const faceWidths = new Map<string, FaceWidths | null>();

function readFaceWidths(family: string, bold: boolean): FaceWidths | null {
  const key = `${family}|${bold}`;
  let widths = faceWidths.get(key);
  if (widths === undefined) {
    const table = entryOf(COVER_FONT_METRICS, family);
    widths = table ? new Map() : null;
    if (table && widths) {
      const [plain, accented] = bold ? [table[2], table[3]] : [table[0], table[1]];
      [...COVER_METRIC_CHARACTERS].forEach((character, index) => {
        const width = parseInt(plain.slice(index * 2, index * 2 + 2), 36);
        if (width) widths!.set(character, width / 1000);
      });
      for (let index = 0; index < accented.length; index += 3) widths.set(accented[index], parseInt(accented.slice(index + 1, index + 3), 36) / 1000);
    }
    faceWidths.set(key, widths);
  }
  return widths;
}

const SERIF_FONTS: readonly string[] = [
  "Cambria", "Georgia", "Times New Roman", "Cormorant Garamond", "EB Garamond", "Fraunces", "IBM Plex Serif", "Libre Baskerville", "Libre Caslon Text", "Lora",
  "Merriweather", "Noto Serif", "Playfair Display", "PT Serif", "Source Serif 4", "Abril Fatface", "DM Serif Display", "Cinzel", "Alfa Slab One",
];

/** The font that lends a cover font the characters it does not have, such as the rupee sign or Polish letters. */
export function coverFallbackFont(fontFamily: string): "Noto Serif" | "Noto Sans" {
  return SERIF_FONTS.includes(fontFamily) ? "Noto Serif" : "Noto Sans";
}

const gapPatterns = new Map<string, RegExp | null>();

function missingCharacters(fontFamily: string): RegExp | null {
  let pattern = gapPatterns.get(fontFamily);
  if (pattern === undefined) {
    const gaps = entryOf(COVER_FONT_GAPS, fontFamily);
    pattern = gaps ? new RegExp(`[${gaps}]`) : null;
    gapPatterns.set(fontFamily, pattern);
  }
  return pattern;
}

/** Text split where its font changes, for outputs that cannot fall back by themselves. */
export function coverFontRuns(text: string, fontFamily: string): { text: string; missing: boolean }[] {
  const pattern = missingCharacters(fontFamily);
  const runs: { text: string; missing: boolean }[] = [];
  for (const character of visibleCharacters(text)) {
    const previous = runs.at(-1);
    // Accents, and the parts of a joined emoji, stay with the character they start from.
    const [first] = character;
    const missing = previous && /\p{M}/u.test(first) ? previous.missing : Boolean(pattern?.test(first));
    if (previous?.missing === missing) previous.text += character;
    else runs.push({ text: character, missing });
  }
  return runs;
}

/** Indian scripts carry marks far above and below their letters, and every font draws them with the same borrowed letters. */
const TALL_SCRIPTS = /[\u0900-\u0DFF]/;
export const hasTallMarks = (text: string) => TALL_SCRIPTS.test(text);
/** The least line height that holds those marks. In a lower line Word cuts them off. */
export const TALL_LINE = 1.36;

/** The fonts the text of a cover is drawn with. Covers that are not authored leave missing characters to each program. */
export function coverFontFamilies(policy: Policy, composition: CoverComposition): string[] {
  return [...new Set(composition.elements.flatMap((element) => element.type !== "text" ? []
    : composition.authored && missingCharacters(element.fontFamily)?.test(coverTextValue(policy, element)) ? [element.fontFamily, coverFallbackFont(element.fontFamily)]
    : [element.fontFamily]))];
}

/**
 * Width of one line as the widest output draws it, in mm. Characters the font
 * tables do not cover, such as other scripts, use the estimate.
 */
export function measureCoverTextMm(value: string, font: Pick<CoverTextElement, "fontFamily" | "bold" | "italic">, fontSizePt: number, letterSpacingPt = 0): number {
  const fontSize = fontSizePt * MM_PER_POINT;
  const letterSpacing = letterSpacingPt * MM_PER_POINT;
  // Italics are only built at one optical size.
  const display = font.italic ? undefined : entryOf(COVER_DISPLAY_SIZES, font.fontFamily)?.findLast((size) => size <= fontSizePt * 4 / 3);
  const widths = readFaceWidths(display ? `${font.fontFamily} ${display}px` : font.fontFamily, font.bold);
  if (!widths) return approximateTextWidth(value, fontSize, letterSpacing);
  const missing = missingCharacters(font.fontFamily);
  const borrowed = missing && readFaceWidths(coverFallbackFont(font.fontFamily), font.bold);
  let total = 0;
  for (const character of value) {
    const face = borrowed && missing.test(character) ? borrowed : widths;
    const width = face.get(character) ?? face.get(character.normalize("NFD")[0]);
    total += width === undefined ? approximateTextWidth(character, fontSize, 0) : width * fontSize;
    total += letterSpacing;
  }
  // Word slants the upright face of a family without italics, so those keep their width.
  return font.italic ? total * (entryOf(COVER_ITALIC_WIDTH, font.fontFamily)?.[font.bold ? 1 : 0] ?? 1) : total;
}

function wrapText(value: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split(/\r?\n/)) {
    if (!paragraph) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate) <= width) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      let remaining = word;
      let characters = measure(word) > width ? visibleCharacters(word) : [];
      while (measure(remaining) > width && characters.length > 1) {
        let split = characters.length;
        let head = remaining;
        while (split > 1 && measure(head) > width) {
          split -= 1;
          head = head.slice(0, -characters[split].length);
        }
        lines.push(head);
        characters = characters.slice(split);
        remaining = remaining.slice(head.length);
      }
      line = remaining;
    }
    lines.push(line);
  }
  return lines.length ? lines : [""];
}

/** Lines of a cover that is not authored: estimated widths and at most 40 lines, as they have always printed. */
function wrapLegacyText(value: string, widthMm: number, fontSizePt: number, letterSpacingPt: number): string[] {
  return wrapText(value, widthMm, (text) => estimateCoverTextWidthMm(text, fontSizePt, letterSpacingPt)).slice(0, 40);
}

/** Estimated width of one unwrapped line. */
export function estimateCoverTextWidthMm(value: string, fontSizePt: number, letterSpacingPt = 0): number {
  return approximateTextWidth(value, fontSizePt * MM_PER_POINT, letterSpacingPt * MM_PER_POINT);
}

export type CoverTextLayout = {
  presentation: ReturnType<typeof getCoverTextPresentation>;
  lines: string[];
  /** Space above the first line, from the vertical alignment. */
  offsetMm: number;
  /** Height of the text itself. An authored box is drawn at least this tall. */
  contentHeightMm: number;
};

/** The line breaks an older cover was opened with, while nothing they depend on has changed. */
function keptCoverLines(value: string, element: CoverTextElement): string[] | undefined {
  return element.keptLines?.fit === coverTextFit(value, element) ? element.keptLines.lines : undefined;
}

/** Authored text keeps its size and grows its box; other covers shrink text to fit the box, as they always have. */
export function resolveCoverTextLayout(value: string, element: CoverTextElement, composition: CoverTextSource): CoverTextLayout {
  const presentation = getCoverTextPresentation(element, composition);
  const measure = (fontSize: number) => {
    const lines = composition.authored
      ? keptCoverLines(value, element) ?? wrapText(value, element.width, (text) => measureCoverTextMm(text, element, fontSize, presentation.letterSpacing))
      : wrapLegacyText(value, element.width, fontSize, presentation.letterSpacing);
    const contentHeightMm = lines.length * fontSize * MM_PER_POINT * element.lineHeight;
    return { lines, contentHeightMm, fits: Boolean(composition.authored) || contentHeightMm <= element.height };
  };

  let fontSize = presentation.fontSize;
  let layout = measure(fontSize);
  if (!layout.fits && fontSize > 6) {
    let low = 6;
    let high = fontSize;
    for (let iteration = 0; iteration < 14; iteration += 1) {
      const candidate = (low + high) / 2;
      if (measure(candidate).fits) low = candidate;
      else high = candidate;
    }
    fontSize = low;
    layout = measure(fontSize);
  }

  const free = Math.max(0, element.height - layout.contentHeightMm);
  return {
    presentation: { ...presentation, fontSize },
    lines: layout.lines,
    offsetMm: element.verticalAlign === "bottom" ? free : element.verticalAlign === "middle" ? free / 2 : 0,
    contentHeightMm: layout.contentHeightMm,
  };
}

/**
 * The lines of an older cover's text as they really print, and the height of
 * one. Its lines come from estimated widths, and every output breaks a line
 * that turns out too wide again. `measure` is how wide one output draws a text;
 * without it the widest counts.
 */
export function drawnCoverTextRows(element: CoverTextElement, { presentation, lines }: CoverTextLayout, measure?: (text: string) => number): { lines: string[]; rowMm: number } {
  const { fontSize, letterSpacing, bold } = presentation;
  const drawn = lines.flatMap((line) => wrapText(line, element.width, measure ?? ((text) => measureCoverTextMm(text, { ...element, bold }, fontSize, letterSpacing))));
  return { lines: drawn, rowMm: fontSize * MM_PER_POINT * element.lineHeight };
}

/** Heights of a cover font in em. A font we do not know is drawn like Arial. */
export function coverLetterMetrics(fontFamily: string) {
  const [ascent, descent, capital, top, bottom, side, small] = (entryOf(COVER_LETTER_METRICS, fontFamily) ?? COVER_LETTER_METRICS.Arial).map((value) => value / 1000);
  return { ascent, descent, capital, top, bottom, side, small };
}

/** From the top of a line box to the baseline in it, in em, as CSS places it. */
export function coverBaselineEm(fontFamily: string, lineHeight: number): number {
  const { ascent, descent } = coverLetterMetrics(fontFamily);
  return (lineHeight - ascent - descent) / 2 + ascent;
}

/**
 * Where the letter gradient of one printed line starts and ends, in em from the
 * top of its line box: from the top of the capitals to the baseline. Accents
 * above and tails below keep the end colours.
 */
export function coverLineGradientEm(element: Pick<CoverTextElement, "fontFamily" | "lineHeight">): { start: number; end: number } {
  const end = coverBaselineEm(element.fontFamily, element.lineHeight);
  return { start: end - coverLetterMetrics(element.fontFamily).capital, end };
}

export type CoverTextLine = CoverArea & { text: string; baseline: number };

/** Every printed line in mm from the element's own top-left corner, before it is turned. */
export function coverTextLines(element: CoverTextElement, layout: CoverTextLayout): CoverTextLine[] {
  const { presentation } = layout;
  const em = presentation.fontSize * MM_PER_POINT;
  const spacing = presentation.letterSpacing * MM_PER_POINT;
  const height = em * element.lineHeight;
  return layout.lines.map((text, index) => {
    // The spacing after the last letter counts when a line is aligned, but nothing is drawn there.
    const width = measureCoverTextMm(text, { ...element, bold: presentation.bold }, presentation.fontSize, presentation.letterSpacing);
    const free = element.width - width;
    const y = layout.offsetMm + index * height;
    return { text, x: element.align === "right" ? free : element.align === "center" ? free / 2 : 0, y, width: Math.max(0, width - spacing), height, baseline: y + coverBaselineEm(element.fontFamily, element.lineHeight) * em };
  });
}

/**
 * What a highlight band leaves free above the capitals and below the baseline,
 * besides its padding. The same on both sides, so the capitals stand in the
 * middle, and enough for the tails of letters such as g and y to stay inside.
 */
function highlightRoomMm(fontFamily: string, em: number, padding: number, tall: boolean): number {
  return Math.max(0.14 * em, (tall ? 0.3 : Math.min(0.28, coverLetterMetrics(fontFamily).bottom)) * em - padding);
}

/** The highlight bands in mm from the element's own top-left corner, before it is turned. Empty lines have none. */
export function coverHighlightBands(element: CoverTextElement, layout: CoverTextLayout): (CoverArea & { radius: number })[] {
  const { highlight, fontSize } = layout.presentation;
  if (!highlight) return [];
  const em = fontSize * MM_PER_POINT;
  // Text in capitals has no tails to make room for. All lines get the same height.
  const tall = layout.lines.some(hasTallMarks);
  const room = tall || layout.lines.some((line) => line !== line.toUpperCase()) ? highlightRoomMm(element.fontFamily, em, highlight.padding, tall) : 0;
  const capital = coverLetterMetrics(element.fontFamily).capital * em;
  return coverTextLines(element, layout).filter((line) => line.text.trim()).map((line) => {
    const width = line.width + highlight.padding * 2;
    const height = capital + (room + highlight.padding) * 2;
    return { x: line.x - highlight.padding, y: line.baseline - capital - room - highlight.padding, width, height, radius: Math.min(highlight.radius, width / 2, height / 2) };
  });
}

/** How far text can paint past its box, in mm, to each side and above or below. */
function coverTextOverflowMm(element: CoverTextElement): { x: number; y: number } {
  const em = element.fontSize * MM_PER_POINT;
  const { capital, top, bottom, side } = coverLetterMetrics(element.fontFamily);
  const baseline = coverBaselineEm(element.fontFamily, element.lineHeight);
  const { outline, offsetShadow, highlight, textShadow } = getCoverTextPresentation(element, { sourceTemplateId: "", authored: true });
  // Pointed corners of an outline reach up to four times as far as its edge.
  const edge = outline ? outline.width * MM_PER_POINT * 2 : 0;
  // The soft shadow is 7 CSS pixels wide.
  const soft = textShadow ? 2 : 0;
  const band = highlight?.padding ?? 0;
  return {
    x: Math.max(Math.max(0.3, side) * em + edge + Math.max(soft, Math.abs(offsetShadow?.x ?? 0)), band),
    y: Math.max(
      Math.max(0.3, top - baseline, baseline + bottom - element.lineHeight) * em + edge + Math.max(soft, Math.abs(offsetShadow?.y ?? 0)),
      highlight ? Math.max(capital - baseline, baseline - element.lineHeight) * em + highlightRoomMm(element.fontFamily, em, band, true) + band : 0,
    ),
  };
}

/** Start and end of a CSS-angle gradient across a box, for renderers without CSS. */
export function coverGradientLine(gradient: CoverGradient, width: number, height: number) {
  const angle = gradient.angle * Math.PI / 180;
  const dx = Math.sin(angle);
  const dy = -Math.cos(angle);
  const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
  return { x1: width / 2 - dx * half, y1: height / 2 - dy * half, x2: width / 2 + dx * half, y2: height / 2 + dy * half };
}

export type CoverShapeGeometry =
  | { kind: "rect"; x: number; y: number; width: number; height: number; radius: number; strokeMm: number }
  | { kind: "ellipse"; cx: number; cy: number; rx: number; ry: number; strokeMm: number }
  | { kind: "polygon"; points: [number, number][]; strokeMm: number }
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; strokeMm: number };

/** The path to draw, in mm from the box's top-left. Outlines sit inside the box, so nothing is cut off when a layer is cropped to it. */
export function coverShapeGeometry(element: CoverShapeElement): CoverShapeGeometry {
  const { width, height } = element;
  const wanted = element.stroke ? element.strokeWidth * MM_PER_POINT : 0;
  if (element.shape === "line") return { kind: "line", x1: 0, y1: height / 2, x2: width, y2: height / 2, strokeMm: wanted };
  if (element.shape === "triangle") {
    // Shrinking towards the incentre moves all three sides in by the same distance.
    const inradius = (width + height - Math.hypot(width, height)) / 2;
    const strokeMm = Math.min(wanted, inradius);
    const scale = 1 - strokeMm / 2 / inradius;
    const inset = (x: number, y: number): [number, number] => [inradius + (x - inradius) * scale, height - inradius + (y - height + inradius) * scale];
    return { kind: "polygon", points: [inset(0, 0), inset(0, height), inset(width, height)], strokeMm };
  }
  const strokeMm = Math.min(wanted, width / 2, height / 2);
  const innerWidth = width - strokeMm;
  const innerHeight = height - strokeMm;
  if (element.shape === "ellipse") return { kind: "ellipse", cx: width / 2, cy: height / 2, rx: innerWidth / 2, ry: innerHeight / 2, strokeMm };
  const radius = Math.max(0, Math.min(element.cornerRadius, width / 2, height / 2) - strokeMm / 2);
  return { kind: "rect", x: strokeMm / 2, y: strokeMm / 2, width: innerWidth, height: innerHeight, radius, strokeMm };
}

/**
 * The page area an element can paint, turned and with overflowing letters,
 * their effects and line ends included. Used to find overlaps and to crop layer images.
 */
export function coverElementAreaMm(element: CoverElement, contentHeightMm = 0): CoverArea {
  const height = Math.max(element.height, contentHeightMm);
  // A thick line reaches past its own height.
  const line = element.type === "shape" ? Math.max(0, (element.shape === "line" ? element.strokeWidth * MM_PER_POINT - height : 0) / 2) + 0.1 : 0;
  const overflow = element.type === "text" ? coverTextOverflowMm(element) : { x: line, y: line };
  const halfWidth = element.width / 2 + overflow.x;
  const halfHeight = height / 2 + overflow.y;
  const angle = element.rotation * Math.PI / 180;
  const reachX = Math.abs(halfWidth * Math.cos(angle)) + Math.abs(halfHeight * Math.sin(angle));
  const reachY = Math.abs(halfWidth * Math.sin(angle)) + Math.abs(halfHeight * Math.cos(angle));
  return { x: element.x + element.width / 2 - reachX, y: element.y + height / 2 - reachY, width: reachX * 2, height: reachY * 2 };
}

function svgId(prefix: string, elementId: string): string {
  return `${prefix}-${elementId.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function gradientMarkup(id: string, gradient: CoverGradient, width: number, height: number): string {
  const line = coverGradientLine(gradient, width, height);
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${line.x1}" y1="${line.y1}" x2="${line.x2}" y2="${line.y2}"><stop offset="0" stop-color="${gradient.from}"/><stop offset="1" stop-color="${gradient.to}"/></linearGradient>`;
}

function overlayMarkup({ color, opacity, from }: CoverOverlay): string {
  if (from === "full") return `<rect width="210" height="297" fill="${color}" fill-opacity="${opacity}"/>`;
  const [start, end] = from === "top" ? [0, 1] : [1, 0];
  return `<linearGradient id="cover-overlay" x1="0" x2="0" y1="${start}" y2="${end}"><stop offset="0" stop-color="${color}" stop-opacity="${opacity}"/><stop offset=".7" stop-color="${color}" stop-opacity="0"/></linearGradient><rect width="210" height="297" fill="url(#cover-overlay)"/>`;
}

function shapeMarkup(element: CoverShapeElement): string {
  const geometry = coverShapeGeometry(element);
  const gradient = element.shape === "line" ? undefined : element.gradient;
  const gradientId = svgId("cover-gradient", element.id);
  const fill = element.shape === "line" ? "none" : gradient ? `url(#${gradientId})` : element.fill ?? "none";
  const paint = `fill="${fill}" stroke="${geometry.strokeMm && element.stroke ? element.stroke : "none"}" stroke-width="${geometry.strokeMm}" stroke-miterlimit="20"`;
  const path = geometry.kind === "rect" ? `<rect x="${geometry.x}" y="${geometry.y}" width="${geometry.width}" height="${geometry.height}" rx="${geometry.radius}" ${paint}/>`
    : geometry.kind === "ellipse" ? `<ellipse cx="${geometry.cx}" cy="${geometry.cy}" rx="${geometry.rx}" ry="${geometry.ry}" ${paint}/>`
    : geometry.kind === "polygon" ? `<polygon points="${geometry.points.map((point) => point.join(",")).join(" ")}" ${paint}/>`
    : `<line x1="${geometry.x1}" y1="${geometry.y1}" x2="${geometry.x2}" y2="${geometry.y2}" ${paint}/>`;
  return `${gradient ? gradientMarkup(gradientId, gradient, element.width, element.height) : ""}<g opacity="${element.opacity}">${path}</g>`;
}

function defaultAssetSource(assetId: string | undefined): string | undefined {
  if (!assetId) return undefined;
  return assetId.startsWith("data:image/") ? assetId : `/api/policycraft/cover-assets/${encodeURIComponent(assetId)}`;
}

function imageMarkup(element: { assetId?: string; fit: "contain" | "cover"; focalPoint: { x: number; y: number }; opacity: number; altText: string }, x: number, y: number, width: number, height: number, resolveAsset: (assetId: string | undefined) => string | undefined, prepared?: string): string {
  if (prepared) return `<image x="${x}" y="${y}" width="${width}" height="${height}" preserveAspectRatio="none" opacity="${element.opacity}" href="${escapeXml(prepared)}" />`;
  const source = resolveAsset(element.assetId);
  if (!source) return "";
  const preserveAspectRatio = `x${alignment(element.focalPoint.x)}Y${alignment(element.focalPoint.y)} ${element.fit === "contain" ? "meet" : "slice"}`;
  return `<image x="${x}" y="${y}" width="${width}" height="${height}" preserveAspectRatio="${preserveAspectRatio}" opacity="${element.opacity}" href="${escapeXml(source)}" aria-label="${escapeXml(element.altText)}" />`;
}

/** Bands, shadows and letters of authored text, in mm from the element's own corner. */
function letteringMarkup(element: CoverTextElement, layout: CoverTextLayout, includeText: boolean): string {
  const { presentation } = layout;
  const bands = coverHighlightBands(element, layout).map((band) => `<rect x="${band.x}" y="${band.y}" width="${band.width}" height="${band.height}" rx="${band.radius}" fill="${presentation.highlight?.color}"/>`).join("");
  if (!includeText) return bands;
  const { gradient, outline, hollow, offsetShadow } = presentation;
  const em = presentation.fontSize * MM_PER_POINT;
  const anchor = element.align === "center" ? "middle" : element.align === "right" ? "end" : "start";
  const anchorX = element.align === "center" ? element.width / 2 : element.align === "right" ? element.width : 0;
  const font = [
    `font-family:'${escapeXml(presentation.fontFamily.replaceAll("'", ""))}','${coverFallbackFont(presentation.fontFamily)}'`,
    `font-size:${em}`, `font-weight:${presentation.bold ? 700 : 400}`, `font-style:${element.italic ? "italic" : "normal"}`,
    `text-decoration:${element.underline ? "underline" : "none"}`, `letter-spacing:${presentation.letterSpacing * MM_PER_POINT}`,
  ].join(";");
  const lines = coverTextLines(element, layout);
  const letters = (fill: (index: number) => string, stroke: string | undefined) => lines.map((line, index) => line.text
    ? `<text x="${anchorX}" y="${line.baseline}" text-anchor="${anchor}" fill="${fill(index)}"${stroke && outline ? ` stroke="${stroke}" stroke-width="${outline.width * MM_PER_POINT}"` : ""} style="${font}">${escapeXml(line.text)}</text>` : "").join("");
  const id = (name: string) => svgId(`cover-text-${name}`, element.id);
  const shadow = offsetShadow ? `<g transform="translate(${offsetShadow.x} ${offsetShadow.y})">${letters(() => offsetShadow.color, offsetShadow.color)}</g>`
    : presentation.textShadow ? COVER_SOFT_SHADOW.map(({ y, blur, opacity }, index) => `<filter id="${id(`shadow-${index}`)}" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="${blur / 2 * 25.4 / 96}"/></filter><g transform="translate(0 ${y * 25.4 / 96})" opacity="${opacity}" filter="url(#${id(`shadow-${index}`)})">${letters(() => "#000000", "#000000")}</g>`).join("")
    : "";
  const edge = presentation.edge ? ` style="stroke:${COVER_TEXT_EDGE.color};stroke-width:${COVER_TEXT_EDGE.widthMm};paint-order:stroke fill"` : "";
  const range = coverLineGradientEm(element);
  const gradients = gradient ? lines.map((line, index) => `<linearGradient id="${id(`gradient-${index}`)}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${line.y + range.start * em}" y2="${line.y + range.end * em}"><stop offset="0" stop-color="${gradient.from}"/><stop offset="1" stop-color="${gradient.to}"/></linearGradient>`).join("") : "";
  const drawn = letters((index) => hollow ? "none" : gradient ? `url(#${id(`gradient-${index}`)})` : presentation.color, outline?.color);
  return `${bands}${shadow}${gradients}${edge ? `<g${edge}>${drawn}</g>` : drawn}`;
}

function elementMarkup(policy: Policy, composition: CoverComposition, element: CoverElement, includeText: boolean, resolveAsset: (assetId: string | undefined) => string | undefined, resolveImage?: CoverSvgOptions["resolveImage"]): string {
  const layout = element.type === "text" ? resolveCoverTextLayout(coverTextValue(policy, element), element, composition) : null;
  const height = composition.authored && layout ? Math.max(element.height, layout.contentHeightMm) : element.height;
  const transform = `translate(${element.x} ${element.y}) rotate(${element.rotation} ${element.width / 2} ${height / 2})`;
  if (element.type === "text" && layout) {
    if (composition.authored) {
      const lettering = letteringMarkup(element, layout, includeText);
      return lettering && `<g transform="${transform}" opacity="${element.opacity}">${lettering}</g>`;
    }
    if (!includeText) return "";
    const presentation = layout.presentation;
    const fontSize = presentation.fontSize * MM_PER_POINT;
    const lineHeight = fontSize * element.lineHeight;
    const letterSpacing = presentation.letterSpacing * MM_PER_POINT;
    const lines = layout.lines;
    const anchor = element.align === "center" ? "middle" : element.align === "right" ? "end" : "start";
    const anchorX = element.align === "center" ? element.width / 2 : element.align === "right" ? element.width : 0;
    const styles = [
      `font-family:${escapeXml(presentation.fontFamily)}`,
      `font-size:${fontSize}`,
      `font-weight:${presentation.bold ? 700 : 400}`,
      `font-style:${element.italic ? "italic" : "normal"}`,
      `text-decoration:${element.underline ? "underline" : "none"}`,
      `letter-spacing:${letterSpacing}`,
      `fill:${presentation.color}`,
      ...(presentation.textShadow ? ["stroke:rgba(0,0,0,.45)", "stroke-width:.35", "paint-order:stroke fill"] : []),
    ].join(";");
    const tspans = lines.map((line, index) => `<tspan x="${anchorX}" dy="${index ? lineHeight : 0}">${escapeXml(line)}</tspan>`).join("");
    const id = svgId("cover-text-clip", element.id);
    const clip = `<clipPath id="${id}"><rect width="${element.width}" height="${height}" /></clipPath>`;
    return `<g transform="${transform}" opacity="${element.opacity}">${clip}<text x="${anchorX}" y="${layout.offsetMm}" clip-path="url(#${id})" dominant-baseline="hanging" text-anchor="${anchor}" style="${styles}">${tspans}</text></g>`;
  }
  if (element.type === "text") return "";
  if (element.type === "shape") return `<g transform="${transform}">${shapeMarkup(element)}</g>`;
  const assetId = element.type === "logo" ? element.assetId || policy.company.companyLogo : element.assetId;
  const image = imageMarkup({ assetId, fit: element.fit, focalPoint: element.focalPoint, opacity: element.opacity, altText: element.altText }, 0, 0, element.width, element.height, resolveAsset, resolveImage?.(element));
  const radius = element.type === "image" ? Math.min(element.cornerRadius ?? 0, element.width / 2, element.height / 2) : 0;
  if (!radius) return `<g transform="${transform}">${image}</g>`;
  const id = svgId("cover-image-clip", element.id);
  return `<g transform="${transform}"><clipPath id="${id}"><rect width="${element.width}" height="${element.height}" rx="${radius}"/></clipPath><g clip-path="url(#${id})">${image}</g></g>`;
}

/** Canonical first-page composition used by the editor, browser preview, PDF, and DOCX raster. */
export function createCoverCompositionSvg(policy: Policy, composition: CoverComposition, options: CoverSvgOptions = {}): string {
  const width = options.width ?? 210;
  const height = options.height ?? 297;
  const includeText = options.includeText !== false;
  const includeElements = options.includeElements !== false;
  const resolveAsset = options.resolveAsset || defaultAssetSource;
  const backgroundScale = COVER_BACKGROUND_OVERSCAN;
  const background = imageMarkup({
    assetId: composition.background.assetId,
    fit: composition.background.fit,
    focalPoint: composition.background.focalPoint,
    opacity: 1,
    altText: "Cover background",
  },
    -(COVER_WIDTH_MM * (backgroundScale - 1)) / 2,
    -(COVER_HEIGHT_MM * (backgroundScale - 1)) / 2,
    COVER_WIDTH_MM * backgroundScale,
    COVER_HEIGHT_MM * backgroundScale,
    resolveAsset,
    options.resolveImage?.("background"));
  const elements = includeElements
    ? composition.elements.filter((element) => element.visible && (!options.only || options.only.has(element.id))).sort((left, right) => left.zIndex - right.zIndex).map((element) => elementMarkup(policy, composition, element, includeText, resolveAsset, options.resolveImage)).join("")
    : "";
  const { gradient, overlay } = composition.background;
  const ground = options.only ? "" : [
    `<rect width="210" height="297" fill="${composition.background.color}"/>`,
    gradient ? `${gradientMarkup("cover-background", gradient, COVER_WIDTH_MM, COVER_HEIGHT_MM)}<rect width="210" height="297" fill="url(#cover-background)"/>` : "",
    background,
    overlay ? overlayMarkup(overlay) : "",
  ].join("");
  const area = options.area ?? { x: 0, y: 0, width: COVER_WIDTH_MM, height: COVER_HEIGHT_MM };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${area.x} ${area.y} ${area.width} ${area.height}">${ground}${elements}</svg>`;
}

export function coverCompositionSvgDataUrl(policy: Policy, composition: CoverComposition, options: Omit<CoverSvgOptions, "width" | "height"> = {}): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(createCoverCompositionSvg(policy, composition, options))}`;
}
