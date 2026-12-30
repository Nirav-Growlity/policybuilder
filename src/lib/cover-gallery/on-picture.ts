import { toAuthoredCover } from "../authored-cover";
import { onBand } from "../ai/cover";
import { areaPoints, coverReadability, coverTextGround, hides, readableCoverColour, settleGroup, type CoverGround } from "../ai/cover-ground";
import { COVER_HEIGHT_MM, COVER_WIDTH_MM, coverTextValue, normalizeCoverComposition } from "../cover-composition";
import type { CoverArea } from "../cover-renderer";
import { elementBounds, isDark, union } from "../cover-text-styles/kit";
import { findTitle, titleContent } from "../cover-text-styles/title";
import { knownLogoSize } from "../logo-artwork";
import { LOGO_PLATE_ID, PLATE_BLACK, PLATE_WHITE, mainColours, placeLogo } from "../logo-mark";
import type { CoverComposition, CoverElement, CoverLogoElement, CoverShapeElement, CoverTextContent, CoverTextElement, LogoMark, Policy } from "../types";
import { COVER_DESIGNS } from "./designs";
import { isBrand, layoutOfCover } from "./layout-of-cover";
import { coverContrast, coverPalettes, coverPaletteSwatches, type CoverPalette } from "./palettes";
import { PICTURE_LAYOUTS, quieter, toneOf, type PictureLayoutSpec, type Tone } from "./picture-layouts";
import { PictureStack, measureText, textLayer, type StackPart } from "./picture-stack";
import { quietPlaces, type QuietPlaces } from "./quiet-places";

/**
 * The ready-made designs as layouts for an AI cover: the picture stays as it
 * is, and the text is set where the picture has room for it.
 */

/** What stays of the cover: its picture and the words of its title. */
export type PictureCover = Pick<CoverComposition, "background" | "madeFrom"> & {
  /** The picture and its tint, when the user turned them into layers. */
  base: CoverElement[];
  title: CoverTextContent;
};

export type PictureLayout = {
  id: string;
  name: string;
  palettes: { id: string; name: string; swatches: string[] }[];
  build(paletteId?: string): CoverComposition;
};

/** The template's own layout, first in the list. */
export const TEMPLATE_LAYOUT_ID = "template";
const MARGIN = 18;
const RIGHT = COVER_WIDTH_MM - MARGIN;
const TOP = 16;
const BOTTOM = COVER_HEIGHT_MM - 16;
/** Kept free between the text and the logo or name, mm. */
const BRAND_GAP = 8;
/** A logo may get a plate around it, which takes some of the space. */
const LOGO_GAP = 12;
/** A panel hides at most this much of the picture. */
const PANEL_SHARE = COVER_WIDTH_MM * COVER_HEIGHT_MM / 3;
const LOGO = { width: 54, height: 18 };
/** Places that look good on the quiet map, held against the real pixels. */
const TRIED = 12;
/** From here on a place is too full of detail for text without something plain under it. */
const RESTLESS = 0.28;
/** Where a picture usually has its subject. */
const HEART: CoverArea = { x: 60, y: 60, width: 90, height: 150 };

const coversPage = (element: CoverElement) => {
  const { x, y, width, height } = elementBounds(element);
  return x <= 1 && y <= 1 && x + width >= COVER_WIDTH_MM - 1 && y + height >= COVER_HEIGHT_MM - 1;
};
const meet = (a: CoverArea, b: CoverArea, gap = 0) => a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
/** The share of the second area that the first one covers. */
const overlap = (a: CoverArea, b: CoverArea) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)) / (b.width * b.height);
const grown = ({ x, y, width, height }: CoverArea, by: number): CoverArea => ({ x: x - by, y: y - by, width: width + by * 2, height: height + by * 2 });
const middle = ({ x, y, width, height }: CoverArea) => ({ x: x + width / 2, y: y + height / 2 });
const range = (from: number, to: number, step: number) => Array.from({ length: Math.max(0, Math.floor((to - from) / step + 1)) }, (_, index) => from + index * step);

/** The words of the title: the policy's own, or the ones somebody typed. */
function titleOf(policy: Policy, composition: CoverComposition): CoverTextContent {
  const { lead, last } = titleContent(policy, findTitle(composition).texts);
  if (lead.kind === "binding" && last.kind === "binding") return { kind: "binding", binding: "policyTitle" };
  return { kind: "literal", text: [lead, last].map((content) => coverTextValue(policy, { content })).filter(Boolean).join(" ") };
}

/** Undefined for a cover without a picture of its own, which is laid out like any other. */
export function pictureCover(policy: Policy, composition: CoverComposition): PictureCover | undefined {
  const { background, madeFrom } = composition;
  const stack = composition.elements.filter((element) => element.visible).sort((a, b) => a.zIndex - b.zIndex);
  const at = background.assetId ? -1 : stack.findIndex((element) => element.type === "image" && (element.assetId === madeFrom?.picture || coversPage(element)));
  if (!background.assetId && at < 0) return undefined;
  const tint = stack[at + 1];
  const base = at < 0 ? [] : [stack[at], ...(tint?.type === "shape" && tint.opacity < 1 && coversPage(tint) ? [tint] : [])];
  return { background, madeFrom, base, title: titleOf(policy, composition) };
}

/** What the text stands on: the page with this picture and its tint, for the pixels. */
export function pictureGround({ background, base: [picture, tint] }: PictureCover): CoverComposition {
  const filled = picture?.type === "image" && coversPage(picture) && !picture.rotation && picture.opacity === 1;
  const page = filled ? { ...background, assetId: picture.assetId, fit: picture.fit, focalPoint: picture.focalPoint } : background;
  return {
    schemaVersion: 1, sourceTemplateId: "ai-generated", authored: true, elements: picture && !filled ? [picture] : [],
    background: filled && tint?.type === "shape" && tint.fill ? { ...page, overlay: { color: tint.fill, opacity: tint.opacity, from: "full" } } : page,
  };
}

/** The new layers on the picture, as an AI cover. */
function onPicture({ background, madeFrom, base }: PictureCover, elements: readonly CoverElement[]): CoverComposition {
  return normalizeCoverComposition({
    schemaVersion: 1, sourceTemplateId: "ai-generated", authored: true, ...(madeFrom ? { madeFrom } : {}),
    background, elements: [...base, ...elements].map((element, zIndex) => ({ ...element, zIndex })),
  })!;
}

/** Layers to be measured. The picture and its tint are in the ground already. */
const pageWith = (elements: readonly CoverElement[]): CoverComposition => ({
  schemaVersion: 1, sourceTemplateId: "ai-generated", authored: true, background: { color: PLATE_WHITE, fit: "cover", focalPoint: { x: 50, y: 50 } },
  elements: elements.map((element, zIndex) => ({ ...element, zIndex })),
});

/** 0 for a quiet place, up to 1. A quiet place is quiet everywhere: the worst sixth counts as much as the whole. */
function unrestAt(places: QuietPlaces, area: CoverArea): number {
  const width = area.width / 2, height = area.height / 3;
  let worst = 0;
  for (let row = 0; row < 3; row += 1) for (let column = 0; column < 2; column += 1) worst = Math.max(worst, places.unrest({ x: area.x + column * width, y: area.y + row * height, width, height }));
  return (places.unrest(area) + worst) / 2;
}

/** The logo in its box, on a plate where the page would hide it. */
function logoAt(policy: Policy, logo: CoverLogoElement, points: ReturnType<typeof areaPoints>, dark: boolean): CoverElement[] {
  const { companyLogo, logoPalette } = policy.company;
  const { x, y, width, height, focalPoint } = logo;
  const size = knownLogoSize(companyLogo);
  // When nothing is known of a logo's colours: most are made for white paper.
  const mark: LogoMark = logoPalette?.mark ?? { aspect: size ? size.width / size.height : width / height, inset: [0, 0, 0, 0], onWhite: 0, onBlack: 1 };
  return placeLogo(logo, {
    box: { x, y, width, height }, align: focalPoint.x < 34 ? "left" : focalPoint.x > 66 ? "right" : "center", name: { color: PLATE_BLACK },
    hidesLight: points.length ? hides(points, PLATE_WHITE) : !dark, hidesDark: (!logoPalette?.mark && dark) || hides(points, PLATE_BLACK),
    ...(points.length ? { ground: mainColours(points) } : {}),
  }, mark) ?? [logo];
}

/** The middle of the text a cover has. */
function textMiddle(policy: Policy, composition: CoverComposition): { x: number; y: number } {
  const texts = composition.elements.filter((element) => element.visible && element.type === "text" && !isBrand(element) && coverTextValue(policy, element));
  return texts.length ? middle(union(texts)) : { x: COVER_WIDTH_MM / 2, y: 130 };
}

/** One way to set the text, at a place on the page. `area` is what is seen of it, `cover` what it takes with its panel. */
type Setting = { stack: PictureStack; area: CoverArea; cover: CoverArea; cost: number; brandBox?: CoverArea };
type BrandPlace = { box: CoverArea; align: CoverTextElement["align"]; cost: number };
/** `calm` when every text reads there in plain letters. */
type Attempt = { calm: boolean; texts: CoverElement[]; shapes: CoverShapeElement[]; brand: CoverElement[] };

class Layouter {
  private readonly places?: QuietPlaces;

  constructor(private readonly policy: Policy, private readonly source: PictureCover, private readonly ground: CoverGround | null, private readonly before: { x: number; y: number }) {
    this.places = ground ? quietPlaces(ground) : undefined;
  }

  private unrest(area: CoverArea) {
    return this.places ? unrestAt(this.places, area) : 0;
  }

  /** The text at every width and size of the design that keeps its words whole. */
  private stacks(spec: PictureLayoutSpec): PictureStack[] {
    const stacks: PictureStack[] = [];
    for (const width of spec.widths) for (let size = spec.size; size >= 15; size *= 0.9) {
      const stack = new PictureStack(this.policy, this.source.title, spec.align, width);
      spec.compose(stack, Math.round(size * 2) / 2);
      if (stack.fits) stacks.push(stack);
    }
    if (stacks.length) return stacks;
    // A title as long as a paragraph.
    const stack = new PictureStack(this.policy, this.source.title, spec.align, spec.widths[0]);
    spec.compose(stack, 12);
    return [stack];
  }

  private titleSize = (stack: PictureStack) => (stack.parts.find(({ element }) => element.id === "cover-policy-title")!.element as CoverTextElement).fontSize;

  /** Room for the logo or name inside a panel: over the text, or beside the details in a caption. */
  private brandRoom(spec: PictureLayoutSpec): { over: number; width: number; height: number } {
    if (spec.brand !== "panel") return { over: 0, width: 0, height: 0 };
    return { over: spec.panel?.kind === "caption" ? 0 : LOGO.height + (this.policy.company.companyLogo ? 13 : 9), ...LOGO };
  }

  private settings(spec: PictureLayoutSpec): Setting[] {
    const { panel } = spec;
    const { over, width: brandWidth, height: brandHeight } = this.brandRoom(spec);
    const found: Setting[] = [];
    // A panel for want of a quiet place goes where it hides least; the design has no say in that.
    // Without pixels nobody knows where that is, but the cover had its text somewhere.
    const [wanted, homely] = this.ground ? [spec.home, spec.brand === "panel" && spec.panel?.kind !== "caption" ? 0.12 : 0.35] : [this.before, 2];
    for (const stack of this.stacks(spec)) {
      const pad = panel?.pad ?? 0;
      const add = (area: CoverArea, cover: CoverArea, brandBox?: CoverArea) => {
        const at = middle(area);
        const home = Math.hypot((at.x - wanted.x) / COVER_WIDTH_MM * (spec.align === "center" ? 2 : 0.6), (at.y - wanted.y) / COVER_HEIGHT_MM);
        const away = panel ? 0 : Math.abs(area.x - MARGIN) > 0.1 && spec.align === "left" ? 0.05 : 0;
        const hidden = panel ? cover.width * cover.height / PANEL_SHARE * 0.35 + overlap(cover, HEART) * 0.5 : 0;
        // Another place is nearly always better than one that cuts into a face.
        const people = (this.places?.people(cover) ?? 0) * 0.6 + (this.places?.faces(cover) ?? 0) * 2;
        found.push({ stack, area, cover, cost: this.unrest(grown(cover, panel ? 0 : 5)) * (panel ? 1.6 : 3) + home * homely + away + hidden + people, brandBox });
      };
      const inner = { width: Math.max(stack.seen, over ? brandWidth : 0), height: stack.height + over };
      if (panel?.kind === "caption") {
        const beside = stack.smallText(brandHeight);
        const height = Math.max(inner.height, beside.y + brandHeight) + pad * 2;
        if (height > 99 || beside.width > RIGHT - MARGIN - brandWidth - BRAND_GAP) continue;
        for (const y of [0, COVER_HEIGHT_MM - height]) {
          // The edge of the paper needs a little more room than the edge on the picture.
          const cover = { x: 0, y, width: COVER_WIDTH_MM, height };
          const area = { x: MARGIN, y: y + pad + (y ? 0 : 1), width: stack.seen, height: stack.height };
          add(area, cover, { x: RIGHT - brandWidth, y: area.y + beside.y, width: brandWidth, height: brandHeight });
        }
        continue;
      }
      const cover = { width: inner.width + pad * 2 + (panel?.kind === "side" ? MARGIN - pad : 0), height: inner.height + pad * 2 };
      if (panel && cover.width * cover.height > PANEL_SHARE) continue;
      const lefts = panel?.kind === "side" ? [0, COVER_WIDTH_MM - cover.width]
        : spec.align === "center" ? range(panel ? 14 : MARGIN, COVER_WIDTH_MM - (panel ? 14 : MARGIN) - cover.width, 6).concat((COVER_WIDTH_MM - cover.width) / 2)
        : range(MARGIN, RIGHT - cover.width, 6);
      const [first, last] = panel ? [14, COVER_HEIGHT_MM - 14] : [TOP, BOTTOM];
      for (const x of lefts) for (const y of range(first, last - cover.height, 6)) {
        const left = panel?.kind === "side" && !x ? MARGIN : x + pad + (spec.align === "center" ? (inner.width - stack.seen) / 2 : 0);
        const area = { x: left, y: y + pad + over, width: stack.seen, height: stack.height };
        add(area, { x, y, ...cover }, over ? { x: spec.align === "center" ? x + (cover.width - brandWidth) / 2 : left, y: y + pad, width: brandWidth, height: brandHeight } : undefined);
      }
    }
    // Smaller letters leave more of the picture free, but a title has to look like one.
    const largest = Math.max(...found.map(({ stack }) => this.titleSize(stack)));
    return found.filter(({ stack }) => this.titleSize(stack) >= largest * 0.5)
      .map((setting) => ({ ...setting, cost: setting.cost + (1 - this.titleSize(setting.stack) / largest) * 0.9 }))
      .sort((a, b) => a.cost - b.cost);
  }

  /** The best places that differ from each other, so the pixels are not asked about the same spot twelve times. */
  private shortlist(settings: readonly Setting[]): Setting[] {
    const picked: Setting[] = [];
    for (const setting of settings) {
      if (picked.length === TRIED) break;
      if (picked.every((other) => Math.abs(other.area.x - setting.area.x) + Math.abs(other.area.y - setting.area.y) + Math.abs(this.titleSize(other.stack) - this.titleSize(setting.stack)) * 2 > 12)) picked.push(setting);
    }
    return picked;
  }

  private panel(spec: PictureLayoutSpec, palette: CoverPalette, cover: CoverArea): CoverShapeElement[] {
    if (!spec.panel) return [];
    const shape = (name: string, area: CoverArea, fill: string | null, stroke: string | null): CoverShapeElement => ({
      ...area, id: `cover-panel${stroke ? "-line" : ""}`, name, groupId: "cover-panel", type: "shape", shape: "rectangle", rotation: 0, opacity: 1, zIndex: 0, visible: true, locked: false, aspectLocked: false,
      fill, stroke, strokeWidth: stroke ? 1 : 0, cornerRadius: 0,
    });
    // A side at the page's edge runs a little past it, so no hairline of the picture shows there.
    const left = cover.x <= 0 ? -1 : cover.x, top = cover.y <= 0 ? -1 : cover.y;
    const right = cover.x + cover.width >= COVER_WIDTH_MM ? COVER_WIDTH_MM + 1 : cover.x + cover.width, bottom = cover.y + cover.height >= COVER_HEIGHT_MM ? COVER_HEIGHT_MM + 1 : cover.y + cover.height;
    const line = spec.panel.line?.(palette);
    return [shape("Panel", { x: left, y: top, width: right - left, height: bottom - top }, spec.panel.fill(palette), null), ...(line ? [shape("Panel line", grown(cover, -3.5), null, line)] : [])];
  }

  /** The typical colour of the page at a place, with the panel over it. */
  private colourAt(area: CoverArea, shapes: readonly CoverShapeElement[]): string {
    if (!this.ground) return shapes[0]?.fill ?? PLATE_WHITE;
    return mainColours(areaPoints(this.ground, shapes, area))[0]?.color ?? PLATE_WHITE;
  }

  /** The first of the design's colours that can be seen there. */
  private accentColour(palette: CoverPalette, first: string, dark: boolean, behind: string): string {
    const wanted = [first, palette.accent, palette.brand, toneOf(palette, ["ink", "onDeep"], dark)];
    return wanted.find((colour) => coverContrast(colour, behind) >= 1.8) ?? wanted[3];
  }

  private settle(spec: PictureLayoutSpec, palette: CoverPalette, { stack, area, cover }: Setting): { shapes: CoverShapeElement[]; texts: CoverElement[]; score: number } {
    const panel = this.panel(spec, palette, cover);
    // A box may reach into the panel's padding, where no line of the text gets.
    const [left, right] = spec.panel && spec.panel.kind !== "caption" ? [cover.x + 6, cover.x + cover.width - 6] : [MARGIN - 5, RIGHT + 5];
    const parts: StackPart[] = stack.placed(area.x, area.y, left, right);
    const title = parts.find(({ element }) => element.id === "cover-policy-title")!.element as CoverTextElement;
    const letters = (composition: CoverComposition, element: CoverTextElement) => this.ground ? coverTextGround(this.policy, composition, element, this.ground) : undefined;
    const plain = pageWith([...panel, title]);
    const under = letters(plain, title);
    const titleTone = parts.find(({ element }) => element === title)!.tone as Tone;
    const reads = (dark: boolean) => under ? coverReadability(under, toneOf(palette, titleTone, dark)) : 0;
    const dark = under ? (Math.min(1.5, reads(true)) === Math.min(1.5, reads(false)) ? isDark(under.colour) : reads(true) > reads(false)) : isDark(this.colourAt(area, panel));
    const tone = dark ? palette.deep : palette.paper;
    const own = toneOf(palette, ["ink", "onDeep"], dark);
    let score = 1;

    const settled = parts.map(({ element, tone: wanted }): CoverElement => {
      const colour = wanted === "quiet" ? quieter(palette, dark) : toneOf(palette, wanted === "own" ? ["ink", "onDeep"] : wanted, dark);
      if (element.type === "shape") {
        const seen = this.accentColour(palette, wanted === "own" ? element.fill ?? element.stroke ?? colour : colour, dark, this.colourAt(element, panel));
        return element.stroke ? { ...element, stroke: seen } : { ...element, fill: seen };
      }
      return element.type === "text" ? { ...element, color: colour } : element;
    });
    if (!this.ground) return { shapes: panel, texts: settled, score };

    const texts = settled.filter((element): element is CoverTextElement => element.type === "text");
    const small = texts.filter((element) => element.id !== title.id);
    const wanted = texts.find((element) => element.id === title.id)!;
    let lettering = wanted;
    if (under) {
      const found = readableCoverColour(wanted.color, [under], false, own);
      const shadowed = found.score >= 1 ? found : readableCoverColour(wanted.color, [under], true, own);
      score = Math.min(1, found.score);
      lettering = found.score >= 1 ? { ...wanted, color: found.colour } : shadowed.score >= 1 ? { ...wanted, color: shadowed.colour, shadow: true } : onBand(this.policy, wanted, tone);
    }
    const page = pageWith([...panel, ...settled]);
    const main = small.filter((element) => element.groupId !== "cover-extras"), extras = small.filter((element) => element.groupId === "cover-extras");
    // One look for all small lines: a band under some of them would look like a mistake.
    const lines = [main, extras].map((group) => group.length ? settleGroup(this.policy, page, group, this.ground!, own, tone) : group);
    const banded = lines.flat().some((element) => element.highlight), shaded = lines.flat().some((element) => element.shadow);
    if (banded || shaded) score = Math.min(score, banded ? 0.4 : 0.7);
    const calm = banded ? small.map((element) => onBand(this.policy, element, tone)) : shaded ? settleGroup(this.policy, page, small.map((element) => ({ ...element, color: own })), this.ground, own, tone) : lines.flat();
    const done = new Map([lettering, ...calm].map((element) => [element.id, element]));
    return { shapes: panel, texts: settled.map((element) => done.get(element.id) ?? element), score };
  }

  private nameLayer(spec: PictureLayoutSpec, width: number, height: number, align: CoverTextElement["align"]): CoverTextElement {
    let element = textLayer("cover-company-name", "Company name", { kind: "binding", binding: "companyName" }, width, { ...spec.brandFont, lineHeight: 1.25 }, align);
    let printed = measureText(this.policy, element);
    while (element.fontSize > 8 && (!printed.whole || printed.height > height)) {
      element = { ...element, fontSize: element.fontSize - 0.5 };
      printed = measureText(this.policy, element);
    }
    return { ...element, height: printed.height, width: Math.min(width, Math.ceil(printed.width * 1.03 + 1)) };
  }

  /** The logo or company name in its box, with a colour or a plate that shows it there. */
  private brandAt(spec: PictureLayoutSpec, palette: CoverPalette, box: CoverArea, align: CoverTextElement["align"], shapes: readonly CoverShapeElement[]): CoverElement[] {
    const points = this.ground ? areaPoints(this.ground, shapes, box) : [];
    const behind = this.colourAt(box, shapes);
    const dark = isDark(behind);
    if (this.policy.company.companyLogo) {
      const logo: CoverLogoElement = {
        ...box, id: "cover-logo", name: "Company logo", type: "logo", rotation: 0, opacity: 1, zIndex: 0, visible: true, locked: false, aspectLocked: true,
        fit: "contain", focalPoint: { x: align === "left" ? 0 : align === "right" ? 100 : 50, y: 50 }, altText: "Company logo",
      };
      return logoAt(this.policy, logo, points, dark);
    }
    const own = toneOf(palette, ["ink", "onDeep"], dark);
    const name = { ...this.nameLayer(spec, box.width, box.height, align), color: own };
    const x = align === "right" ? box.x + box.width - name.width : align === "center" ? box.x + (box.width - name.width) / 2 : box.x;
    const placed = { ...name, x, y: spec.brand === "panel" ? box.y + (box.height - name.height) / (spec.panel?.kind === "caption" ? 1 : 2) : box.y };
    return this.ground ? [...settleGroup(this.policy, pageWith([...shapes, placed]), [placed], this.ground, own, dark ? palette.deep : palette.paper)] : [placed];
  }

  /** A quiet place for the logo or name, clear of the text. Undefined when the text leaves no room. */
  private brandPlace(spec: PictureLayoutSpec, { area, cover }: Setting): BrandPlace | undefined {
    const logo = Boolean(this.policy.company.companyLogo);
    const name = logo ? undefined : this.nameLayer(spec, 120, 22, "left");
    const size = name ? { width: name.width, height: name.height } : LOGO;
    const options: { x: number; align: CoverTextElement["align"]; off: number }[] = spec.align === "center" ? [{ x: middle(cover).x - size.width / 2, align: "center", off: 0 }, { x: MARGIN, align: "left", off: 0.3 }, { x: RIGHT - size.width, align: "right", off: 0.3 }]
      : [{ x: spec.panel ? MARGIN : area.x, align: "left", off: 0 }, { x: MARGIN, align: "left", off: 0.06 }, { x: RIGHT - size.width, align: "right", off: 0.14 }];
    const gap = logo ? LOGO_GAP : BRAND_GAP;
    const under = cover.y + cover.height + gap;
    const tops = [...range(TOP, BOTTOM - size.height, 6), BOTTOM - size.height, under, cover.y - gap - size.height].filter((y) => y >= TOP - 0.01 && y <= BOTTOM - size.height + 0.01);
    const goal = spec.brand === "bottom" ? BOTTOM - size.height : spec.brand === "below" ? under : TOP;
    let best: BrandPlace | undefined;
    for (const { x, align, off } of options) for (const y of tops) {
      const box = { x, y, ...size };
      if (x < MARGIN - 0.01 || x + size.width > RIGHT + 0.01 || meet(box, cover, gap - 0.01)) continue;
      // At an edge of the page or close to the text it belongs somewhere; in between it floats.
      const loose = Math.min(Math.abs(y - TOP), Math.abs(y - BOTTOM + size.height), Math.abs(y - under), Math.abs(y - cover.y + gap + size.height)) > 0.1 ? 0.15 : 0;
      const cost = this.unrest(grown(box, 2)) * 2.5 + off + loose + Math.abs(y - goal) / COVER_HEIGHT_MM * 0.7;
      if (!best || cost < best.cost) best = { box, align, cost };
    }
    return best;
  }

  /** A ribbon from the top edge, where the page is quiet and nothing else is. */
  private ribbon(palette: CoverPalette, taken: readonly CoverElement[]): CoverShapeElement[] {
    const area = [RIGHT - 11, MARGIN].map((x) => ({ x, y: -1, width: 11, height: 38 }))
      .find((place) => this.unrest(place) < RESTLESS && taken.every((element) => !meet(elementBounds(element), place, 5)));
    if (!area) return [];
    const behind = this.colourAt(area, []);
    return [{
      ...area, id: "cover-ribbon", name: "Ribbon", type: "shape", shape: "rectangle", rotation: 0, opacity: 1, zIndex: 0, visible: true, locked: false, aspectLocked: false,
      fill: this.accentColour(palette, palette.accent, isDark(behind), behind), stroke: null, strokeWidth: 0, cornerRadius: 0,
    }];
  }

  /** For a title so long that it fills the page. */
  private anywhere(spec: PictureLayoutSpec): Setting {
    const stack = this.stacks(spec).at(-1)!;
    const area = { x: MARGIN, y: TOP, width: stack.seen, height: stack.height };
    return { stack, area, cover: area, cost: 0 };
  }

  private attempt(spec: PictureLayoutSpec, palette: CoverPalette, last = false): Attempt | undefined {
    const settings = this.settings(spec);
    const placeOf = (setting: Setting): BrandPlace | undefined => setting.brandBox
      ? { box: setting.brandBox, align: spec.panel?.kind === "caption" ? "right" : spec.align, cost: 0 }
      : this.brandPlace(spec, setting);
    const measured = (setting: Setting, place: BrandPlace) => {
      const { score, ...layers } = this.settle(spec, palette, setting);
      return { setting, place, score, layers, cost: setting.cost + place.cost * 0.6 + (1 - score) * 0.8 };
    };
    let best: ReturnType<typeof measured> | undefined;
    for (const setting of this.shortlist(settings)) {
      const place = placeOf(setting);
      const result = place && measured(setting, place);
      if (result && (!best || result.cost < best.cost)) best = result;
    }
    if (!best) {
      // The best places leave no room for the logo or name: the first one that does.
      const setting = settings.find((item) => placeOf(item));
      if (setting) best = measured(setting, placeOf(setting)!);
      else if (last) best = measured(settings[0] ?? this.anywhere(spec), { box: { x: RIGHT - LOGO.width, y: BOTTOM - LOGO.height, ...LOGO }, align: "right", cost: 0 });
      else return undefined;
    }
    const { setting, place, score, layers } = best;
    const brand = this.brandAt(spec, palette, place.box, place.align, layers.shapes);
    const plain = brand.length > 1 || spec.brand === "panel" || (this.unrest(place.box) < RESTLESS && brand.every((element) => element.type !== "text" || (!element.highlight && !element.shadow)));
    return { calm: score >= 1 && plain && (Boolean(spec.panel) || this.unrest(grown(setting.area, 3)) < RESTLESS), ...layers, brand };
  }

  build(spec: PictureLayoutSpec, palette: CoverPalette): CoverComposition {
    const open = this.ground ? this.attempt(spec, palette) : undefined;
    // One plain panel looks better than a band behind every line.
    const calm = open?.calm ? undefined : this.attempt({ ...spec, panel: { pad: 13, ...spec.panel, ...spec.calm }, brand: "panel" }, palette);
    const { texts, shapes, brand } = calm ?? open ?? this.attempt({ ...spec, panel: undefined, brand: "top", size: spec.size * 0.6 }, palette, true)!;
    const ribbon = spec.ribbon && this.places ? this.ribbon(palette, [...shapes, ...texts, ...brand]) : [];
    return onPicture(this.source, [...ribbon, ...shapes, ...brand, ...texts]);
  }
}

/**
 * The template's layout and the twelve designs for the picture of an AI cover.
 * `opened` is the cover as the editor opened it: without pixels every layout
 * gets its panel, close to where that cover has its text. A layout depends on the picture, the policy, the
 * title and the palette only, never on what was clicked before.
 */
export function pictureLayouts(policy: Policy, source: PictureCover, ground: CoverGround | null, opened: CoverComposition): PictureLayout[] {
  const palettes = coverPalettes(policy);
  const layouter = new Layouter(policy, source, ground, textMiddle(policy, opened));
  const choices = palettes.map((palette) => ({ id: palette.id, name: palette.name, swatches: coverPaletteSwatches(palette) }));
  const standard = toAuthoredCover(policy);
  const template = layoutOfCover(policy, TEMPLATE_LAYOUT_ID, standard, findTitle(standard).texts[0]);
  const built = new Map<string, CoverComposition>();
  const layout = (id: string, name: string, make: (palette: CoverPalette) => CoverComposition): PictureLayout => ({
    id, name, palettes: choices,
    build(paletteId) {
      const palette = palettes.find((item) => item.id === paletteId) ?? palettes[0];
      const key = `${id}:${palette.id}`;
      if (!built.has(key)) built.set(key, make(palette));
      return built.get(key)!;
    },
  });
  return [
    layout(TEMPLATE_LAYOUT_ID, "Template layout", () => layouter.build(template.spec, template.palette)),
    ...PICTURE_LAYOUTS.map((spec) => layout(spec.id, COVER_DESIGNS.find((design) => design.id === spec.id)!.name, (palette) => layouter.build(spec, palette))),
  ];
}

/**
 * A saved cover on the picture of an AI cover: its words, type, colours and
 * small accents, set where the picture has room.
 */
export function savedOnPicture(policy: Policy, source: PictureCover, ground: CoverGround | null, opened: CoverComposition, saved: CoverComposition): CoverComposition {
  const cover = toAuthoredCover(policy, saved);
  const { texts } = findTitle(cover);
  // A title in two parts becomes one again, in the type of the larger one.
  const title = [...texts].sort((a, b) => b.fontSize - a.fontSize)[0];
  const words = title ? { ...source, title: titleOf(policy, cover) } : source;
  const { spec, palette } = layoutOfCover(policy, "saved", cover, title ?? findTitle(toAuthoredCover(policy)).texts[0]);
  const composition = new Layouter(policy, words, ground, textMiddle(policy, opened)).build(spec, palette);
  if (cover.elements.some((element) => element.visible && isBrand(element))) return composition;
  // Somebody left the logo and name off this cover on purpose.
  return { ...composition, elements: composition.elements.filter((element) => !isBrand(element) && element.id !== LOGO_PLATE_ID) };
}
