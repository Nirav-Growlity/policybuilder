import type { CoverBrandNote, CoverElement, CoverLogoElement, CoverShapeElement, LogoColour, LogoMark } from "./types";

/**
 * What a cover has to know about a company logo to print it over artwork
 * without looking at pixels again: its shape, its main colours, and how much of
 * it grounds of those colours, white and near-black hide. Runs in the browser
 * and on the server.
 */

export type Rgb = [number, number, number];
export type LogoPixels = { width: number; height: number; /** RGBA. */ data: ArrayLike<number> };
type Area = { x: number; y: number; width: number; height: number };

export const LOGO_GROUP_ID = "ai-cover-brand";
/** The panel behind a logo that is hard to see on the artwork. It goes when the logo does. */
export const LOGO_PLATE_ID = "ai-cover-logo-plate";
export const PLATE_WHITE = "#FFFFFF";
export const PLATE_BLACK = "#14181B";
/** For a logo with both white and black parts. */
export const PLATE_GREY = "#7A858A";
/** The share of a logo that may be hard to see: thin edges and specks. */
export const LOST_SHARE = 0.04;
/** The longest side a logo is read at, px. */
export const LOGO_READ_PX = 320;

const PLATE_PADDING_MM = 3;
/** Kept free at the page's edge around the plate, mm. */
const PLATE_MARGIN_MM = 8;
const PAGE = { width: 210, height: 297 } as const;

const round = (value: number) => Math.round(value * 1000) / 1000;

const LINEAR = Float64Array.from({ length: 256 }, (_, value) => {
  const share = value / 255;
  return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
});
export const luminance = ([red, green, blue]: Rgb) => 0.2126 * LINEAR[Math.round(red)] + 0.7152 * LINEAR[Math.round(green)] + 0.0722 * LINEAR[Math.round(blue)];
export const ratio = (first: number, second: number) => (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
const hexOf = (colour: readonly number[]) => `#${colour.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
export const channels = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

const lab = ([red, green, blue]: Rgb) => {
  const [r, g, b] = [LINEAR[Math.round(red)], LINEAR[Math.round(green)], LINEAR[Math.round(blue)]];
  const curve = (value: number) => value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116;
  const x = curve((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), y = curve(0.2126 * r + 0.7152 * g + 0.0722 * b), z = curve((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};

const labDistance = (first: Rgb, second: Rgb) => {
  const [a, b] = [lab(first), lab(second)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
};

/**
 * Too close to tell apart at a glance: little contrast, and no other hue to
 * make up for it. A symbol is seen by its hue alone, beside a name that stands
 * out. When the whole logo has one colour, its name needs some contrast too.
 */
function blendsIn(colour: Rgb, ground: Rgb, oneColour = false): boolean {
  const contrast = ratio(luminance(colour), luminance(ground));
  return contrast < 2 && ((oneColour && contrast < 1.5) || labDistance(colour, ground) < 60);
}

const MAIN_COLOURS = 8;

/** The few colours that make up most of a picture, largest first, with their shares. Shades of one colour count as one. */
export function mainColours(colours: Iterable<Rgb>, least = 0.01): { color: string; share: number }[] {
  const bins = new Map<number, { sum: Rgb; count: number }>();
  let total = 0;
  for (const [red, green, blue] of colours) {
    const key = (red >> 3) << 10 | (green >> 3) << 5 | blue >> 3;
    const bin = bins.get(key) ?? { sum: [0, 0, 0], count: 0 };
    bin.sum[0] += red;
    bin.sum[1] += green;
    bin.sum[2] += blue;
    bin.count += 1;
    bins.set(key, bin);
    total += 1;
  }
  const shades = [...bins.values()].sort((a, b) => b.count - a.count).map(({ sum, count }) => ({ sum, count, lab: lab(sum.map((value) => value / count) as Rgb) }));
  const distance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const groups: { lab: number[]; sum: Rgb; count: number }[] = [];
  for (const shade of shades) if (groups.length < MAIN_COLOURS && groups.every((group) => distance(group.lab, shade.lab) >= 18)) groups.push({ lab: shade.lab, sum: [0, 0, 0], count: 0 });
  for (const shade of shades) {
    const group = groups.reduce((near, item) => distance(item.lab, shade.lab) < distance(near.lab, shade.lab) ? item : near);
    shade.sum.forEach((value, index) => { group.sum[index] += value; });
    group.count += shade.count;
  }
  return groups.filter(({ count }) => count >= total * least).sort((a, b) => b.count - a.count)
    .map(({ sum, count }) => ({ color: hexOf(sum.map((value) => value / count)), share: round(count / total) }));
}

/**
 * The share of the logo's own area that cannot be told from what is behind it.
 * A part inside the logo, such as a white mark in a green disc, is seen against
 * the logo, so only parts that border on the ground count.
 */
export function lostLogoShare({ width, height, data }: LogoPixels, behind: (column: number, row: number) => Rgb | undefined, oneColour = false): number {
  const EMPTY = 0, SEEN = 1, FAINT = 2, DONE = 3;
  const state = new Uint8Array(width * height);
  let area = 0;
  for (let index = 0; index < state.length; index += 1) {
    if (data[index * 4 + 3] < 200) continue;
    area += 1;
    const ground = behind(index % width, Math.floor(index / width));
    state[index] = ground && blendsIn([data[index * 4], data[index * 4 + 1], data[index * 4 + 2]], ground, oneColour) ? FAINT : SEEN;
  }
  if (!area) return 0;
  let lost = 0;
  const stack: number[] = [];
  for (let start = 0; start < state.length; start += 1) {
    if (state[start] !== FAINT) continue;
    let size = 0, open = 0, edge = 0;
    state[start] = DONE;
    stack.push(start);
    while (stack.length) {
      const index = stack.pop()!;
      size += 1;
      const column = index % width;
      for (const next of [column ? index - 1 : -1, column < width - 1 ? index + 1 : -1, index - width, index + width]) {
        const neighbour = next < 0 || next >= state.length ? EMPTY : state[next];
        if (neighbour === FAINT) {
          state[next] = DONE;
          stack.push(next);
        } else if (neighbour !== DONE) {
          edge += 1;
          if (neighbour === EMPTY) open += 1;
        }
      }
    }
    if (open > edge * 0.2) lost += size;
  }
  return lost / area;
}

/** Nearly all of the logo has one colour, so nothing else in it stands out where that is hard to see. */
export const hasOneColour = ({ colours }: Pick<LogoMark, "colours">) => (colours?.[0]?.area ?? 0) >= 0.75;

function* opaquePixels({ data }: LogoPixels): Generator<Rgb> {
  for (let offset = 0; offset < data.length; offset += 4) if (data[offset + 3] >= 200) yield [data[offset], data[offset + 1], data[offset + 2]];
}

/** Undefined for a picture that shows nothing. */
export function readLogoMark(logo: LogoPixels): LogoMark | undefined {
  const { width, height, data } = logo;
  if (width < 1 || height < 1 || data.length < width * height * 4) return undefined;
  let left = width, right = -1, top = height, bottom = -1, count = 0;
  for (let index = 0; index < width * height; index += 1) {
    if (data[index * 4 + 3] < 40) continue;
    count += 1;
    const column = index % width, row = Math.floor(index / width);
    left = Math.min(left, column);
    right = Math.max(right, column);
    top = Math.min(top, row);
    bottom = Math.max(bottom, row);
  }
  if (!count) return undefined;
  // A photo or a scan brings its own background, so nothing behind it can hide it.
  const solid = count >= (right - left + 1) * (bottom - top + 1) * 0.98;
  const colours = mainColours(opaquePixels(logo), 0.02).map(({ color, share: area }) => ({ color, area, lost: 0 }));
  const hidden = (hex: string) => {
    const ground = channels(hex);
    return solid ? 0 : round(lostLogoShare(logo, () => ground, hasOneColour({ colours })));
  };
  return {
    aspect: round(width / height),
    inset: [round(left / width), round(top / height), round(1 - (right + 1) / width), round(1 - (bottom + 1) / height)],
    onWhite: hidden(PLATE_WHITE),
    onBlack: hidden(PLATE_BLACK),
    ...(solid ? { solid } : { colours: colours.map((colour) => ({ ...colour, lost: hidden(colour.color) })) }),
  };
}

const share = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= 1;
const isHex = (value: unknown): value is string => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

/** Undefined when it is not a list. Entries that make no sense are left out. */
export function normalizeGroundColours(value: unknown): CoverBrandNote["ground"] {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, MAIN_COLOURS).flatMap((item: Partial<{ color: string; share: number }> | null) => isHex(item?.color) && share(item.share) ? [{ color: item.color.toUpperCase(), share: item.share }] : []);
}

function normalizeLogoColours(value: unknown): LogoColour[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, MAIN_COLOURS).flatMap((item: Partial<LogoColour> | null) => isHex(item?.color) && share(item.area) && share(item.lost) ? [{ color: item.color.toUpperCase(), area: item.area, lost: item.lost }] : []);
}

export function normalizeLogoMark(value: unknown): LogoMark | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { aspect, inset, onWhite, onBlack, solid, colours: given } = value as Partial<LogoMark>;
  if (typeof aspect !== "number" || !(aspect > 0.001 && aspect < 1000) || !share(onWhite) || !share(onBlack)) return undefined;
  if (!Array.isArray(inset) || inset.length !== 4 || !inset.every(share) || inset[0] + inset[2] >= 1 || inset[1] + inset[3] >= 1) return undefined;
  const colours = solid === true ? undefined : normalizeLogoColours(given);
  return { aspect, inset: [inset[0], inset[1], inset[2], inset[3]], onWhite, onBlack, ...(solid === true ? { solid } : {}), ...(colours ? { colours } : {}) };
}

/** Every colour that takes up a real part of the one logo is in the other too. */
const hasColoursOf = (a: LogoMark, b: LogoMark) => !a.colours || !b.colours
  || b.colours.filter(({ area }) => area >= 0.08).every(({ color }) => a.colours!.some((own) => labDistance(channels(own.color), channels(color)) < 25));

/** The same logo read twice, by the browser and by the server, differs a little. */
function sameMark(a: LogoMark, b: LogoMark): boolean {
  return Math.abs(a.aspect / b.aspect - 1) < 0.04
    && a.inset.every((value, index) => Math.abs(value - b.inset[index]) < 0.03)
    && (["onWhite", "onBlack"] as const).every((key) => Math.abs(a[key] - b[key]) < 0.15)
    && Boolean(a.solid) === Boolean(b.solid) && hasColoursOf(a, b) && hasColoursOf(b, a);
}

/** The share of a logo that cannot be seen on a ground of one colour. */
function lostOn(mark: LogoMark, hex: string): number {
  if (hex === PLATE_WHITE) return mark.onWhite;
  if (hex === PLATE_BLACK) return mark.onBlack;
  const ground = channels(hex);
  // What is lost on a colour includes the shades next to it, so these are not added up.
  return Math.max(0, ...(mark.colours ?? []).filter(({ color }) => blendsIn(channels(color), ground, hasOneColour(mark))).map(({ lost }) => lost));
}

/** The picture's own place inside the logo's box, which keeps its proportions. */
export function logoFrame({ x, y, width, height, focalPoint }: Area & Pick<CoverLogoElement, "focalPoint">, aspect: number): Area {
  const drawn = Math.min(width, height * aspect);
  const tall = drawn / aspect;
  return { x: x + (width - drawn) * focalPoint.x / 100, y: y + (height - tall) * focalPoint.y / 100, width: drawn, height: tall };
}

/** The plate that shows most of the logo, and the share it still hides. */
export function plateFor(mark: LogoMark): { fill: string; lost: number } {
  const fill = mark.onWhite <= mark.onBlack ? PLATE_WHITE : PLATE_BLACK;
  const lost = lostOn(mark, fill);
  const onGrey = mark.colours?.length ? lostOn(mark, PLATE_GREY) : 1;
  return lost >= LOST_SHARE && onGrey < lost ? { fill: PLATE_GREY, lost: onGrey } : { fill, lost };
}

/** What is seen of a logo in its box. */
function seenLogo(logo: CoverLogoElement, { aspect, inset }: Pick<LogoMark, "aspect" | "inset">): Area {
  const frame = logoFrame(logo, aspect);
  return { x: frame.x + frame.width * inset[0], y: frame.y + frame.height * inset[1], width: frame.width * (1 - inset[0] - inset[2]), height: frame.height * (1 - inset[1] - inset[3]) };
}

/** A logo's shape: its mark, or only its size when that is all there is. */
type LogoShape = Pick<LogoMark, "aspect" | "inset"> | { width: number; height: number };
const shapeMark = (shape: LogoShape) => "aspect" in shape ? shape : { aspect: shape.width / shape.height, inset: [0, 0, 0, 0] as LogoMark["inset"] };

/**
 * The plate behind a logo, in the shape for another picture in the same box.
 * Undefined unless the plate lies around the old picture just as it was made:
 * one that the user moved, turned or resized stays as it is.
 */
export function plateBehind(elements: readonly CoverElement[], logo: CoverLogoElement, from?: LogoShape, to?: LogoShape): CoverShapeElement | undefined {
  const plate = elements.find((element): element is CoverShapeElement => element.id === LOGO_PLATE_ID && element.type === "shape");
  if (!plate || !from || !to || plate.rotation || logo.rotation) return undefined;
  const around = (shape: LogoShape): Area => {
    const { x, y, width, height } = seenLogo(logo, shapeMark(shape));
    return { x: x - PLATE_PADDING_MM, y: y - PLATE_PADDING_MM, width: width + PLATE_PADDING_MM * 2, height: height + PLATE_PADDING_MM * 2 };
  };
  const made = around(from);
  return (["x", "y", "width", "height"] as const).every((key) => Math.abs(made[key] - plate[key]) < 0.6) ? { ...plate, ...around(to) } : undefined;
}

/**
 * The logo on a plate. It keeps its size and moves in by the padding, so the
 * plate starts where the logo's box did and keeps the cover's margin.
 */
export function logoOnPlate(logo: CoverLogoElement, mark: LogoMark, fill: string): [CoverShapeElement, CoverLogoElement] {
  const seen = seenLogo(logo, mark);
  const width = seen.width + PLATE_PADDING_MM * 2, height = seen.height + PLATE_PADDING_MM * 2;
  const fit = (value: number, size: number, page: number) => Math.max(PLATE_MARGIN_MM, Math.min(page - PLATE_MARGIN_MM - size, value));
  const x = fit(logo.x + (logo.width - width) * logo.focalPoint.x / 100, width, PAGE.width), y = fit(seen.y - PLATE_PADDING_MM, height, PAGE.height);
  return [{
    id: LOGO_PLATE_ID, name: "Logo background", groupId: LOGO_GROUP_ID, type: "shape", shape: "rectangle",
    x, y, width, height, rotation: 0, opacity: 1, zIndex: logo.zIndex, visible: logo.visible, locked: false, aspectLocked: false,
    fill, stroke: null, strokeWidth: 0, cornerRadius: 2,
  }, { ...logo, groupId: LOGO_GROUP_ID, x: logo.x + x + PLATE_PADDING_MM - seen.x, y: logo.y + y + PLATE_PADDING_MM - seen.y }];
}

/**
 * The company's logo in the place the cover keeps for it, on a plate when the
 * artwork there would hide a real part of it. Undefined when the cover was made
 * with this very logo: then it was held against the artwork itself.
 */
export function placeLogo(logo: CoverLogoElement, note: CoverBrandNote, mark: LogoMark): CoverElement[] | undefined {
  if (note.logo && sameMark(note.logo, mark)) return undefined;
  const placed: CoverLogoElement = { ...logo, ...note.box, focalPoint: { x: note.align === "left" ? 0 : note.align === "right" ? 100 : 50, y: 50 } };
  if (mark.solid) return [placed];
  const plate = plateFor(mark);
  // Notes from before the colours were kept only know light and dark.
  const lost = note.ground && mark.colours ? note.ground.reduce((sum, { color, share: part }) => sum + part * lostOn(mark, color), 0) : undefined;
  const hidden = lost === undefined
    ? (note.hidesLight && mark.onWhite >= LOST_SHARE) || (note.hidesDark && mark.onBlack >= LOST_SHARE)
    : lost >= LOST_SHARE && plate.lost < lost;
  return hidden ? logoOnPlate(placed, mark, plate.fill) : [placed];
}
