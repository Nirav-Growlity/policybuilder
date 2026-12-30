/**
 * Server only: how well cover text reads on the artwork it is printed over.
 * The page is drawn by the exporters' own renderer, so fit, focal point,
 * overscan, tint and see-through artwork are the ones that print. What only
 * needs the drawn page is in cover-ground.ts.
 */
import sharp from "sharp";
import { COVER_DETAILS_GROUP_ID, normalizeCoverComposition, withCompanyBrand } from "../cover-composition";
import { mixCoverColor } from "../cover-gallery/palettes";
import { renderCoverRaster } from "../cover-raster";
import type { CoverTextBox, CoverTextColours } from "../cover-text-styles";
import { onGround, union } from "../cover-text-styles/kit";
import { LOGO_READ_PX, LOST_SHARE, PLATE_BLACK, PLATE_WHITE, channels, hasOneColour, logoFrame, logoOnPlate, lostLogoShare, mainColours, normalizeLogoMark, plateFor, readLogoMark, type LogoPixels } from "../logo-mark";
import type { CoverBrandNote, CoverComposition, CoverElement, CoverElementRole, CoverLogoElement, CoverTextElement, Policy } from "../types";
import { aiCoverLettering, applyAICoverLettering, coverBandTone, isTitleText, titleTakesShadow, type AICoverLettering, type AICoverTextPick } from "./cover";
import { COVER_GROUND_PX, SHADOW_AMOUNT, areaPoints, comfortableColour, coverTextGround, coverTextInks, coverTextReadability, hides, paintAt, readableCoverColour, settleGroup, titleColoursOnArtwork, type CoverGround, type CoverTextGround, type GroundCache } from "./cover-ground";

export { calmTitleBox, coverColourBehindTitle, coverReadability, coverTextGround, coverTextInks, coverTextReadability, readableCoverColour, titleColoursOnArtwork, type CoverGround, type CoverTextGround, type GroundCache } from "./cover-ground";

export class CoverArtworkUnreadableError extends Error {
  constructor() { super("The cover artwork could not be read."); }
}

/** Draws the page under the layers. `artwork` stands in for the background's asset id. */
export async function readCoverGround(policy: Policy, background: CoverComposition["background"], artwork: Buffer): Promise<{ ground: CoverGround; jpeg: Buffer }> {
  try {
    // Bounded first: the renderer inlines the picture, and nothing here needs print resolution.
    const upright = await sharp(artwork).rotate().resize({ width: 1600, height: 2263, fit: "inside", withoutEnlargement: true }).png({ compressionLevel: 1 }).toBuffer();
    const composition = normalizeCoverComposition({
      schemaVersion: 1, authored: true, sourceTemplateId: "ai-generated", elements: [],
      background: { ...background, assetId: `data:image/png;base64,${upright.toString("base64")}` },
    })!;
    const page = await renderCoverRaster(policy, composition, { includeElements: false, includeText: false });
    const { data } = await page.resize({ ...COVER_GROUND_PX, fit: "fill" }).flatten({ background: composition.background.color }).toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
    const jpeg = await sharp(data, { raw: { ...COVER_GROUND_PX, channels: 3 } }).jpeg({ quality: 82 }).toBuffer();
    return { ground: { ...COVER_GROUND_PX, pixels: data }, jpeg };
  } catch (error) {
    console.error("Cover artwork could not be drawn", error instanceof Error ? error.message : error);
    throw new CoverArtworkUnreadableError();
  }
}

type Settled = {
  lettering: AICoverLettering;
  /** Readability of the weakest part of the title, and of the words that carry it. */
  score: number;
  main: number;
};
type Build = (lettering: AICoverLettering) => CoverComposition;
type MeasuredText = { ground: CoverTextGround; inks: string[]; score: number };

const colourDistance = (first: string, second: string) => {
  const [a, b] = [channels(first), channels(second)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
};
const KEYS = ["letters", "accent", "second"] as const;

function measureTitle(policy: Policy, ground: CoverGround, composition: CoverComposition, cache: GroundCache): MeasuredText[] {
  return composition.elements.filter(isTitleText).flatMap((element) => {
    const found = coverTextGround(policy, composition, element, ground, cache);
    return found ? [{ ground: found, inks: coverTextInks(policy, composition, element), score: coverTextReadability(policy, composition, found) }] : [];
  });
}

/**
 * The colours without those that cannot be read as letters. A style would lift
 * such a colour to just enough, which looks dull. A colour used only as a fill
 * stays: a yellow marker on white is as it should be.
 */
function withoutWeakColours(texts: readonly MeasuredText[], colours: CoverTextColours, own: CoverTextColours, shadow: boolean): CoverTextColours {
  const next = { ...colours };
  for (const key of KEYS) {
    const users = texts.filter(({ ground: { element }, inks }) => {
      const lifted = onGround(colours[key], colours.behind, element.fontSize);
      if (lifted === colours[key].toUpperCase()) return false;
      // Gradients are mixed from the accent.
      return inks.includes(lifted) || (key === "accent" && Boolean(element.gradient));
    });
    if (users.length) next[key] = comfortableColour(colours[key], users.map((text) => text.ground), shadow, own[key]).colour;
  }
  return next;
}

/**
 * The lettering with colours that read on this artwork: the wanted ones where
 * they do, comfortable ones where they do not. The soft shadow comes on only
 * when no colour does it alone and the style can print one. `score` stays below
 * 1 when nothing helped.
 */
function settleLettering(policy: Policy, ground: CoverGround, wanted: AICoverLettering, own: CoverTextColours, build: Build, cache: GroundCache): Settled {
  let best: Settled = { lettering: wanted, score: -1, main: -1 };
  for (const shadow of [false, true]) {
    // Styles hold their colours against `behind`, so with the shadow they are told about the darker ground it makes.
    const behind = shadow ? mixCoverColor(wanted.colours.behind, "#000000", SHADOW_AMOUNT) : wanted.colours.behind;
    let lettering: AICoverLettering = { ...wanted, shadow, colours: { ...wanted.colours, behind } };
    lettering = { ...lettering, colours: withoutWeakColours(measureTitle(policy, ground, build(lettering), cache), lettering.colours, own, shadow) };
    for (let round = 0; round < 5; round += 1) {
      const composition = build(lettering);
      if (shadow && !titleTakesShadow(composition)) break;
      const texts = measureTitle(policy, ground, composition, cache);
      if (!texts.length) break;
      const score = Math.min(...texts.map((text) => text.score));
      if (score > best.score) best = { lettering, score, main: (texts.find((text) => text.ground.element.role === "titleLead") ?? texts[0]).score };
      if (score >= 1) return best;
      const colours = { ...lettering.colours };
      for (const text of texts.filter((item) => item.score < 1)) for (const ink of text.inks) {
        // A shade the style mixed itself comes from the colour nearest to it.
        const key = KEYS.reduce((nearest, item) => colourDistance(lettering.colours[item], ink) < colourDistance(lettering.colours[nearest], ink) ? item : nearest);
        const users = texts.filter((item) => item === text || item.inks.includes(ink)).map((item) => item.ground);
        colours[key] = readableCoverColour(ink, users, shadow, own[key]).colour;
      }
      if (KEYS.every((key) => colours[key] === lettering.colours[key])) break;
      lettering = { ...lettering, colours };
    }
  }
  return best;
}

/** Puts the parts of the title that no colour or shadow makes readable on a calm band. */
function withBands(policy: Policy, ground: CoverGround, settled: Settled, tone: string, build: Build, cache: GroundCache): AICoverLettering {
  if (settled.score >= 1) return settled.lettering;
  const roles = new Set<CoverElementRole>();
  let lettering = settled.lettering;
  // A band moves its neighbours a little, so look again. There are at most two parts.
  for (let round = 0; round < 3; round += 1) {
    const weak = measureTitle(policy, ground, build(lettering), cache).filter((text) => text.score < 1);
    if (!weak.length) break;
    for (const { ground: { element } } of weak) roles.add(element.role!);
    lettering = { ...lettering, band: { color: tone, roles: [...roles] } };
  }
  const plain = { ...lettering, shadow: false };
  return lettering.shadow && measureTitle(policy, ground, build(plain), cache).every((text) => text.score >= 1) ? plain : lettering;
}

export type SettledPick<Source> = AICoverLettering & { source: Source };

/** Lets other requests through, and stops when nobody waits for this one any more. */
async function pause(signal?: AbortSignal): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  signal?.throwIfAborted();
}

/**
 * The first `count` picks that read on the artwork, in their order. The AI's own
 * choices count as soon as their main words do, with the shadow or a band for
 * the rest. Local picks that need such help only fill up what is missing.
 * `own` are the cover's own colours on this artwork. The caller keeps the title
 * short (`measurableCover`); in between picks the server gets on with other work.
 */
export async function settleCoverLettering<Source extends string>(policy: Policy, ground: CoverGround, picks: readonly (AICoverTextPick & { source: Source })[], count: number, box: CoverTextBox, own: CoverTextColours, build: Build, signal?: AbortSignal): Promise<SettledPick<Source>[]> {
  const cache: GroundCache = new Map();
  const chosen: SettledPick<Source>[] = [];
  const spare: (Settled & { source: Source; tone: string })[] = [];
  for (const { source, ...pick } of picks) {
    if (chosen.length === count) break;
    await pause(signal);
    const settled = settleLettering(policy, ground, aiCoverLettering(pick, box, own.behind), own, build, cache);
    const tone = coverBandTone(policy, pick.titleColor);
    if (source === "ai" ? settled.main >= 1 : settled.score >= 1 && !settled.lettering.shadow) chosen.push({ ...withBands(policy, ground, settled, tone, build, cache), source });
    else spare.push({ ...settled, source, tone });
  }
  // First those whose main words stand clear, say on a panel of their own.
  const rank = ({ score, main }: Settled) => (main >= 1 ? 3 : 0) + Math.min(1, score) * 2 + Math.min(2, main);
  spare.sort((a, b) => rank(b) - rank(a));
  for (const { source, tone, ...settled } of spare.slice(0, count - chosen.length)) {
    await pause(signal);
    chosen.push({ ...withBands(policy, ground, settled, tone, build, cache), source });
  }
  return chosen;
}

/** The company name and the detail lines of a generated cover, each in the cover's own colours where it stands. */
function settleSmallText(policy: Policy, composition: CoverComposition, ground: CoverGround, tone: string): CoverComposition {
  const texts = composition.elements.filter((element): element is CoverTextElement => element.type === "text" && !element.role);
  const changes = new Map<string, CoverTextElement>();
  for (const isDetail of [true, false]) {
    const group = texts.filter((element) => (element.groupId === COVER_DETAILS_GROUP_ID) === isDetail);
    if (!group.length) continue;
    const { letters } = titleColoursOnArtwork(policy, ground, composition, union(group));
    for (const element of settleGroup(policy, composition, group, ground, letters, tone)) changes.set(element.id, element);
  }
  return { ...composition, elements: composition.elements.map((element) => changes.get(element.id) ?? element) };
}

/**
 * A generated cover with every text readable on its artwork. The first pick is
 * the wanted lettering; the next ones step in when it cannot be made readable,
 * and otherwise come back as `others`, ready to apply.
 */
export async function settleAICover(policy: Policy, composition: CoverComposition, ground: CoverGround, box: CoverTextBox, picks: readonly (AICoverTextPick & { source: "ai" | "local" })[], count: number, signal?: AbortSignal): Promise<{ composition: CoverComposition; others: SettledPick<"ai" | "local">[] }> {
  const own = titleColoursOnArtwork(policy, ground, composition, box);
  const build = (lettering: AICoverLettering) => applyAICoverLettering(policy, composition, lettering);
  const [first, ...others] = await settleCoverLettering(policy, ground, picks, count, box, own, build, signal);
  await pause(signal);
  const tone = first?.band?.color ?? coverBandTone(policy, picks[0]?.titleColor ?? own.letters);
  return { composition: normalizeCoverComposition(settleSmallText(policy, first ? build(first) : composition, ground, tone))!, others };
}

/** The logo as pixels, no larger than needed to judge it. Undefined when it cannot be read. */
async function readLogo(source: string | undefined): Promise<LogoPixels | undefined> {
  if (!source?.startsWith("data:image/")) return undefined;
  const comma = source.indexOf(",");
  const body = source.slice(comma + 1);
  const content = source.slice(0, comma).endsWith(";base64") ? Buffer.from(body, "base64") : Buffer.from(decodeURIComponent(body), "utf8");
  const { width = 0, height = 0 } = await sharp(content).metadata();
  // A drawing is drawn at the size it is read, so its lines stay sharp.
  const density = /^data:image\/svg/i.test(source) && width && height ? Math.min(2400, Math.max(1, 72 * LOGO_READ_PX / Math.max(width, height))) : undefined;
  const { data, info } = await sharp(content, density ? { density } : {}).rotate().resize({ width: LOGO_READ_PX, height: LOGO_READ_PX, fit: "inside" }).ensureAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

/**
 * Puts a plate behind the logo of a generated cover when a real part of it is
 * hard to see on the artwork, and notes on the cover what a logo or name that
 * changes later needs to know about this place (`withCompanyBrand`). `policy`
 * has the logo as a picture. Without one that can be read there is no plate.
 */
export async function settleCoverLogo(policy: Policy, composition: CoverComposition, ground: CoverGround): Promise<CoverComposition> {
  const plain: CoverComposition = { ...composition, brand: undefined };
  const isLogo = (element: CoverElement): element is CoverLogoElement => element.type === "logo";
  const isName = (element: CoverElement): element is CoverTextElement => element.type === "text" && element.content.kind === "binding" && element.content.binding === "companyName";
  const branded = (companyLogo: string) => withCompanyBrand({ ...policy, company: { ...policy.company, companyLogo } }, plain).elements;
  const logo = branded("logo").find(isLogo);
  const printed = branded("").find(isName);
  if (!logo || !printed) return composition;

  const { x, y, width, height } = logo;
  const box = { x, y, width, height };
  const own = titleColoursOnArtwork(policy, ground, composition, box);
  // A name that is on the cover has its colour already. One that would replace the logo gets it here.
  const alone = { ...composition, elements: [printed] };
  const name = composition.elements.find(isName) ?? settleGroup(policy, alone, [printed], ground, own.letters, coverBandTone(policy, printed.color))[0];
  const points = areaPoints(ground, [], box);
  const note: CoverBrandNote = {
    box, align: printed.align,
    name: { color: name.color, ...(name.shadow ? { shadow: true } : {}), ...(name.highlight ? { band: name.highlight.color } : {}) },
    hidesLight: hides(points, PLATE_WHITE), hidesDark: hides(points, PLATE_BLACK),
    ground: mainColours(points),
  };

  let { elements } = composition;
  try {
    const pixels = elements.includes(logo) ? await readLogo(policy.company.companyLogo) : undefined;
    const mark = pixels && readLogoMark(pixels);
    if (mark) {
      // The browser's own reading is the one this is held against later.
      note.logo = normalizeLogoMark(policy.company.logoPalette?.mark) ?? mark;
      const frame = logoFrame(logo, mark.aspect);
      const lost = mark.solid ? 0 : lostLogoShare(pixels, (column, row) => paintAt(ground, [], frame.x + (column + 0.5) * frame.width / pixels.width, frame.y + (row + 0.5) * frame.height / pixels.height), hasOneColour(mark));
      const plate = plateFor(mark);
      if (lost >= LOST_SHARE && plate.lost < lost) elements = elements.flatMap((element) => element === logo ? logoOnPlate(logo, mark, plate.fill) : [element]);
    }
  } catch (error) {
    console.warn("The logo could not be held against the artwork", error instanceof Error ? error.message : error);
  }
  return normalizeCoverComposition({ ...composition, brand: note, elements })!;
}
