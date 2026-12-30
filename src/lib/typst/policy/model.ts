import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { COVER_HEIGHT_MM, COVER_SOFT_SHADOW, COVER_WIDTH_MM, coverTextValue } from "../../cover-composition";
import { coverElementAreaMm, coverFallbackFont, coverFontRuns, coverHighlightBands, coverLineGradientEm, resolveCoverTextLayout, type CoverArea, type CoverTextLayout } from "../../cover-renderer";
import { renderCoverLayers, renderCoverRaster } from "../../cover-raster";
import { getPolicyProfile } from "../../constants";
import { runningLogoFit, tableLabelAlignment, tableLineColor } from "../../document-themes";
import { buildDocumentRenderModel, getRunningHeaderBrand, type AuthorApprovalRenderData, type DocumentRenderModel, type DocumentRenderSection } from "../../document-render-model";
import { typesetProse } from "../../hyphenation";
import { listMarkerText } from "../../list-formatting";
import { pageBorderContentInsetMm, pageFooterVerticalShiftMm, pageHeaderLogoTopMm, pageHeaderMarginMm, pageMarginMm } from "../../page-geometry";
import { fitRunningLogo, prepareRunningLogo, withTrimmedCoverLogos } from "../../running-logo";
import { formatQuantitativeTargetSentence, groupQuantitativeTargets } from "../../quantitative";
import type { CoverComposition, CoverElement, CoverTextElement, ListMarkerStyle, Policy, RichTextBlock, ThemeBackground } from "../../types";
import type { ManualAsset } from "../compile";
import { cssLineMetrics, typstFontFamily } from "../fonts";
import { TYPST_OPTICAL_SIZES } from "../typst-font-set";
import { decodeDataUrl, toTypstImage, type LoadedImage } from "../images";

// The JSON lib/typst/policy/policy.typ reads from /model.json. Every layout
// decision the HTML preview makes from the policy (which treatment, which
// marker, which sentence) is made here, so the template only lays things out.
// Optional values are null rather than missing: Typst errors on absent keys.
// Lengths are millimetres, type sizes points.

type Marker = ListMarkerStyle;
type Table = { headers: string[]; rows: string[][] };

export type TypstSectionContent =
  | { type: "narrative"; paragraphs: string[]; sites: Table | null }
  | { type: "focus"; items: { marker: string; text: string }[] }
  | { type: "qualitative"; itemMarker: Marker; groups: { marker: string; area: string; items: string[] }[] }
  | { type: "quantitative"; treatment: "table" | "bands" | "journal" | "modern"; itemMarker: Marker; indexHeader: string; groups: { marker: string; area: string; targets: string[] }[] }
  | { type: "sdg"; display: "tiles" | "names"; mosaic: boolean; goals: { number: number; label: string; color: string; icon: string | null }[] }
  | { type: "responsibilities"; treatment: "table" | "list"; entries: { marker: string; role: string; duty: string }[] }
  | { type: "table"; table: Table }
  | { type: "custom"; blocks: ({ type: "p"; paragraphs: string[] } | { type: "ul" | "ol"; items: string[] } | { type: "table"; table: Table })[] };

export type TypstSection = Pick<DocumentRenderSection, "id" | "kind" | "title" | "density" | "recipe"> & { marker: string; content: TypstSectionContent };

export type TypstCoverText = {
  x: number; y: number; width: number; height: number; rotation: number; opacity: number;
  lines: string[]; font: string; size: number; color: string; bold: boolean; italic: boolean; underline: boolean;
  align: CoverTextElement["align"]; lineHeight: number; letterSpacing: number;
  /** Space above the first line, from the vertical alignment. */
  offset: number;
  /** Text of covers that are not authored is cut off at its box, as it always was. */
  clip: boolean;
  /** The thin dark edge behind the letters of AI covers from before the editor. */
  outline: boolean;
  /** Font of the characters `font` lacks. Set when the text has such characters. */
  fallback?: string;
  /** How the letters of authored text are painted. `start` and `end` are the gradient's, in em from the top of each line. */
  lettering?: { gradient: { from: string; to: string; start: number; end: number } | null; stroke: { color: string; widthPt: number } | null; hollow: boolean };
  /** Highlight bands and shadow of authored text, in mm from its corner. */
  under?: {
    area: CoverArea;
    bands: (CoverArea & { radius: number })[];
    highlight: string | null;
    shadow: { x: number; y: number; blur: number; color: string; opacity: number }[];
    /** The picture of all this, which render.ts fills in: it needs the outlines of the letters. */
    image?: string;
  };
};

/**
 * Part of a cover in stacking order: a picture of the layers without text, then
 * the text above it. Text stays live, so a picture above text needs its own run.
 */
export type TypstCoverRun = {
  image: (CoverArea & { path: string }) | null;
  texts: TypstCoverText[];
  /** Text outlines drawn as vector shapes under the run's text; render.ts fills this in with a first Typst pass. */
  outline: { image: string; widthPt: number; heightPt: number } | null;
};

/**
 * A logo, or the company name set in the same box (runningLogoFit). A logo is
 * drawn at fitWidthMm x fitHeightMm (its contained size, lib/running-logo.ts)
 * against the edge of that box.
 */
type Brand = { kind: "logo"; image: string; widthMm: number; heightMm: number; fitWidthMm: number; fitHeightMm: number } | { kind: "name"; text: string; widthMm: number };

export type PolicyTypstModel = {
  meta: { title: string; author: string };
  /** Ascent and descent (em) per family, so the template builds CSS-sized line boxes. */
  fonts: Record<string, { ascent: number; descent: number }>;
  /**
   * Chromium sets a variable font's opsz axis to the CSS px size. For those
   * families, CSS weight -> the px sizes with a "<family> Opsz <size>" instance;
   * the template draws each text with the nearest one for its weight.
   */
  opticalSizes: Record<string, Record<string, number[]>>;
  page: {
    widthMm: number; heightMm: number; marginTopMm: number; marginXMm: number; marginBottomMm: number;
    background: ThemeBackground;
    border: { enabled: boolean; widthPt: number; insetMm: number; color: string; scope: "all" | "all-except-cover" | "cover" };
  };
  /** Running header from page 2. It is never drawn on the cover. */
  header: { brand: Brand; position: "left" | "center" | "right"; logoTopMm: number; insetMm: number };
  footer: { documentNumber: string; reviewDate: string; insetMm: number; heightMm: number; shiftMm: number };
  theme: {
    id: string;
    variant: string;
    layout: Pick<DocumentRenderModel["theme"]["layout"], "toc" | "pageFrame" | "sectionOpener" | "dataLayout" | "acknowledgement" | "imageTreatment">;
    colors: DocumentRenderModel["theme"]["colors"];
    /** Every table line: the chosen table border colour, or `colors.line`. */
    tableLine: string;
    densityFactor: number;
    alignment: DocumentRenderModel["theme"]["textAlignment"];
    tableLabelAlignment: DocumentRenderModel["theme"]["textAlignment"];
  };
  typography: { body: string; heading: string; headingSize: number; subheadingSize: number; paragraphSize: number; lineSpacing: number };
  cover:
    | { kind: "standard"; brand: Brand; title: string; details: string[]; feature: { image: string; focal: { x: number; y: number }; treatment: string } | null }
    /** `border`: print the policy's page border over the cover. Covers from before the editor have always hidden it. */
    | { kind: "composition"; runs: TypstCoverRun[]; border: boolean };
  toc: { marker: Marker; entries: { id: string; marker: string; title: string }[] } | null;
  sectionFeature: { image: string; focal: { x: number; y: number } } | null;
  sections: TypstSection[];
  acknowledgement: { title: string; statement: string; fields: { label: string; value: string | null }[]; signature: string | null } | null;
};

export type PreparedPolicyRender = { model: PolicyTypstModel; assets: ManualAsset[] };

const publicDir = () => path.resolve(process.cwd(), "public");
const PUBLIC_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".webp": "image/webp" };

/** Data URLs and files under public/ (template art, SDG icons). Anything else is not drawn. */
async function loadImage(reference: string | undefined): Promise<LoadedImage | null> {
  if (!reference) return null;
  if (reference.startsWith("data:")) return decodeDataUrl(reference);
  if (!reference.startsWith("/") || reference.startsWith("//") || reference.startsWith("/api/")) return null;
  const file = path.resolve(publicDir(), decodeURIComponent(reference.slice(1).split("?")[0]));
  if (!file.startsWith(publicDir() + path.sep)) return null;
  const mime = PUBLIC_MIME[path.extname(file).toLowerCase()];
  if (!mime) return null;
  return readFile(file).then((content) => ({ content, mime }), () => null);
}

const sdgIconCache = new Map<number, Promise<Buffer | null>>();
function sdgIcon(goal: number): Promise<Buffer | null> {
  let icon = sdgIconCache.get(goal);
  if (!icon) {
    const file = path.join(publicDir(), "E SDG Icons WEB", `E-WEB-Goal-${String(goal).padStart(2, "0")}.png`);
    icon = readFile(file).then((content) => sharp(content).resize({ width: 400, withoutEnlargement: true }).png().toBuffer(), () => null);
    sdgIconCache.set(goal, icon);
  }
  return icon;
}

// Logos and feature photos rarely change between live-preview edits, but
// re-encoding them costs 10-100 ms each, so the prepared bytes are kept by
// source hash and settings. The author signature never goes through here.
const preparedImages = new Map<string, Promise<unknown>>();
function preparedImage<T>(content: Buffer, settings: unknown, prepare: () => Promise<T>): Promise<T> {
  const key = createHash("sha1").update(content).update(JSON.stringify(settings)).digest("hex");
  let prepared = preparedImages.get(key) as Promise<T> | undefined;
  if (!prepared) {
    prepared = prepare();
    prepared.catch(() => preparedImages.delete(key));
    preparedImages.set(key, prepared);
    while (preparedImages.size > 16) preparedImages.delete(preparedImages.keys().next().value!);
  } else {
    preparedImages.delete(key);
    preparedImages.set(key, prepared);
  }
  return prepared;
}

// The cover pictures depend only on the layers they show and the logo, so
// palette, border, typography and cover wording edits never redraw them.
const coverCache = new Map<string, Promise<CoverPicture | null>>();
type CoverPicture = CoverArea & { content: Buffer };

function coverPicture(key: unknown, draw: () => Promise<CoverPicture | null>): Promise<CoverPicture | null> {
  const hash = createHash("sha1").update(JSON.stringify(key)).digest("hex");
  let picture = coverCache.get(hash);
  if (!picture) {
    picture = draw();
    picture.catch(() => coverCache.delete(hash));
    coverCache.set(hash, picture);
    while (coverCache.size > 12) coverCache.delete(coverCache.keys().next().value!);
  }
  return picture;
}

function coverText(policy: Policy, composition: CoverComposition, element: CoverTextElement, bodyFont: string): TypstCoverText {
  const layout = resolveCoverTextLayout(coverTextValue(policy, element), element, composition);
  const { presentation } = layout;
  return {
    x: element.x, y: element.y, width: element.width, height: composition.authored ? Math.max(element.height, layout.contentHeightMm) : element.height,
    rotation: element.rotation, opacity: element.opacity, offset: layout.offsetMm, clip: !composition.authored,
    lines: layout.lines, font: typstFontFamily(presentation.fontFamily, bodyFont), size: presentation.fontSize,
    color: presentation.color, bold: presentation.bold, italic: element.italic, underline: element.underline,
    align: element.align, lineHeight: element.lineHeight, letterSpacing: presentation.letterSpacing,
    outline: presentation.edge,
    ...(composition.authored ? coverLettering(element, layout) : {}),
  };
}

const MM_PER_CSS_PX = 25.4 / 96;

function coverLettering(element: CoverTextElement, layout: CoverTextLayout): Pick<TypstCoverText, "fallback" | "lettering" | "under"> {
  const { gradient, outline, hollow, offsetShadow, highlight, textShadow, fontFamily } = layout.presentation;
  const bands = coverHighlightBands(element, layout);
  const shadow = offsetShadow ? [{ x: offsetShadow.x, y: offsetShadow.y, blur: 0, color: offsetShadow.color, opacity: 1 }]
    : textShadow ? COVER_SOFT_SHADOW.map(({ y, blur, opacity }) => ({ x: 0, y: y * MM_PER_CSS_PX, blur: blur * MM_PER_CSS_PX, color: "#000000", opacity }))
    : [];
  return {
    ...(layout.lines.some((line) => coverFontRuns(line, fontFamily).some((run) => run.missing)) ? { fallback: coverFallbackFont(fontFamily) } : {}),
    ...(gradient || outline ? { lettering: { gradient: gradient ? { ...gradient, ...coverLineGradientEm(element) } : null, stroke: outline ? { color: outline.color, widthPt: outline.width } : null, hollow: Boolean(hollow) } } : {}),
    ...(bands.length || shadow.length ? { under: { area: coverElementAreaMm({ ...element, x: 0, y: 0, rotation: 0 }, layout.contentHeightMm), bands, highlight: highlight?.color ?? null, shadow } } : {}),
  };
}

const overlaps = (a: CoverArea, b: CoverArea) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Splits the layers into as few runs as keep the stacking order: within a run
 * the pictures lie under the text, so a layer only moves up a run when it
 * overlaps something it has to cover.
 */
export function coverLayerRuns(policy: Policy, composition: CoverComposition): { pictures: CoverElement[]; texts: CoverTextElement[] }[] {
  const layers = composition.elements.filter((element) => element.visible).sort((left, right) => left.zIndex - right.zIndex);
  const runs: { pictures: CoverElement[]; texts: CoverTextElement[] }[] = [{ pictures: [], texts: [] }];
  const placed: { run: number; text: boolean; area: CoverArea }[] = [];
  for (const element of layers) {
    const layout = element.type === "text" ? resolveCoverTextLayout(coverTextValue(policy, element), element, composition) : null;
    const area = coverElementAreaMm(element, composition.authored ? layout?.contentHeightMm : undefined);
    let run = 0;
    // Older covers have always printed every picture under the text.
    if (composition.authored) {
      for (const below of placed) {
        if (below.run + 1 <= run || !overlaps(below.area, area)) continue;
        run = Math.max(run, below.text && !layout ? below.run + 1 : below.run);
      }
    }
    while (runs.length <= run) runs.push({ pictures: [], texts: [] });
    if (element.type === "text") runs[run].texts.push(element);
    else runs[run].pictures.push(element);
    placed.push({ run, text: element.type === "text", area });
  }
  return runs;
}

// The simplified cover's feature figure: full content width, 52 mm tall, the
// photo cropped around its focal point, desaturated and faded into the paper
// colour from the left, as the HTML cover draws it with CSS filters.
const COVER_FEATURE_MM = { width: 210 - 2 * 22 - 2 * 12.7, height: 52 };
const FEATURE_OPACITY: Record<string, number> = { "full-bleed-cover": 0.42, "section-led": 0.17 };
async function coverFeatureImage(image: LoadedImage, focal: { x: number; y: number }, paper: string, treatment: string): Promise<Buffer> {
  const width = Math.round(COVER_FEATURE_MM.width / 25.4 * 300);
  const height = Math.round(COVER_FEATURE_MM.height / 25.4 * 300);
  const source = sharp(image.content);
  const { width: sourceWidth = 1, height: sourceHeight = 1 } = await source.metadata();
  const scale = Math.max(width / sourceWidth, height / sourceHeight);
  const scaledWidth = Math.max(width, Math.round(sourceWidth * scale));
  const scaledHeight = Math.max(height, Math.round(sourceHeight * scale));
  const left = Math.round((scaledWidth - width) * Math.min(100, Math.max(0, focal.x)) / 100);
  const top = Math.round((scaledHeight - height) * Math.min(100, Math.max(0, focal.y)) / 100);
  const rgba = await sharp(image.content).resize(scaledWidth, scaledHeight, { fit: "fill", kernel: "cubic" }).extract({ left, top, width, height })
    .modulate({ saturation: 0.72 }).toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const opacity = FEATURE_OPACITY[treatment] ?? 0.22;
  for (let index = 3; index < rgba.data.length; index += 4) rgba.data[index] = Math.round(rgba.data[index] * opacity);
  const photo = await sharp(rgba.data, { raw: rgba.info }).png().toBuffer();
  const fade = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="f" x1="0" x2="1" y1="0" y2="0"><stop offset=".1" stop-color="${paper}"/><stop offset=".54" stop-color="${paper}" stop-opacity=".58"/><stop offset="1" stop-color="${paper}" stop-opacity="0"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#f)"/></svg>`);
  return sharp({ create: { width, height, channels: 3, background: paper } })
    .composite([{ input: photo }, { input: fade }])
    .png()
    .toBuffer();
}

const paragraphs = (text: string) => text.split(/\r?\n+/).map((line) => line.trim()).filter(Boolean);
const table = (headers: string[], rows: string[][]): Table => ({ headers, rows: rows.map((row) => headers.map((_, index) => row[index] || "")) });

function sectionContent(section: DocumentRenderSection, model: DocumentRenderModel, policy: Policy, icons: Map<number, string>): TypstSectionContent {
  const { content } = section;
  const lists = model.listFormatting;
  const modern = model.dataTreatment === "clean-bullets";
  switch (content.type) {
    case "narrative":
      return {
        type: "narrative",
        paragraphs: paragraphs(content.text),
        sites: content.sites?.length
          ? table(["Location / Unit", "Address", "Primary Function"], content.sites.map((site, index) => [site.location || `Site ${index + 1}`, site.address, site.primaryFunction || "Operating Site"]))
          : null,
      };
    case "focus":
      // The HTML preview prints an area's extra lines inline, as one run of text.
      return { type: "focus", items: content.areas.map((area, index) => ({ marker: listMarkerText(lists.focusAreas, index + 1), text: area.replace(/\s*\n+\s*/g, " ") })) };
    case "qualitative":
      return { type: "qualitative", itemMarker: lists.qualitativeItems, groups: content.groups.map((group, index) => ({ marker: listMarkerText(lists.qualitativeGroups, index + 1), area: group.area, items: group.items })) };
    case "quantitative": {
      const layout = model.theme.layout.dataLayout;
      const treatment = !modern ? "table"
        : layout === "target-bands" && section.density !== "dense" ? "bands"
        : layout === "quiet-rules" && section.density !== "dense" ? "journal"
        : "modern";
      return {
        type: "quantitative",
        treatment,
        itemMarker: lists.quantitativeItems,
        indexHeader: lists.quantitativeGroups === "bullet" ? "•" : "Sr No.",
        groups: groupQuantitativeTargets(content.areas).map((group, index) => ({
          marker: listMarkerText(lists.quantitativeGroups, index + 1),
          area: group.area,
          targets: group.targets.map((target) => typesetProse(formatQuantitativeTargetSentence(target), model.theme.textAlignment)),
        })),
      };
    }
    case "sdg":
      return {
        type: "sdg",
        display: policy.sdgDisplay === "tiles" ? "tiles" : "names",
        mosaic: model.theme.layout.dataLayout === "target-bands",
        goals: content.goals.map((goal) => ({ ...goal, icon: icons.get(goal.number) ?? null })),
      };
    case "responsibilities":
      return {
        type: "responsibilities",
        treatment: model.dataTreatment === "formal-tables" ? "table" : "list",
        entries: content.entries.map((entry, index) => ({ marker: listMarkerText(lists.responsibilities, index + 1), role: entry.role, duty: entry.duty })),
      };
    case "revision":
      return { type: "table", table: table(["Revision No.", "Date", "Description of Change"], content.entries.map((entry) => [entry.revisionNo, entry.date, entry.description])) };
    case "custom":
      return { type: "custom", blocks: content.blocks.map(customBlock) };
  }
}

function customBlock(block: RichTextBlock): Extract<TypstSectionContent, { type: "custom" }>["blocks"][number] {
  if (block.type === "paragraph") return { type: "p", paragraphs: paragraphs(block.text) };
  if (block.type === "table") return { type: "table", table: table(block.columns || [], block.rows || []) };
  return { type: block.type === "bullets" ? "ul" : "ol", items: paragraphs(block.text) };
}

/** Running header and footer furniture print in Arial, which Typst draws with its stand-in. */
export const FURNITURE_FONT = "Arimo";

/**
 * Chromium breaks a line after a hyphen between digits ("FY 2030-" / "31"),
 * where Typst follows UAX #14 and keeps "2030-31" whole, which rewraps narrow
 * justified columns. A zero-width space after the hyphen allows that break in
 * every font (most have no U+2010 HYPHEN); render.ts keeps it out of the text layer.
 */
function breakableNumberHyphens<T>(value: T): T {
  if (typeof value === "string") return value.replace(/(?<=\d)-(?=\d)/g, "-\u200b") as T;
  if (Array.isArray(value)) return value.map(breakableNumberHyphens) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, breakableNumberHyphens(item)])) as T;
  return value;
}

/**
 * Builds the Typst model and the workspace files it references (logo, cover,
 * feature image, SDG icons, signature). Expects the export payload, where
 * private cover assets are already data URLs (see resolveCoverAssets).
 * The signature is never cached: it only lives in the returned assets.
 */
export async function preparePolicyTypstRender(savedPolicy: Policy, authorApproval?: AuthorApprovalRenderData): Promise<PreparedPolicyRender> {
  const policy = await withTrimmedCoverLogos(savedPolicy);
  const model = buildDocumentRenderModel(policy, authorApproval);
  const { theme, typography } = model;
  const assets: ManualAsset[] = [];
  const addImage = async (name: string, image: LoadedImage | null, maxWidth: number) => {
    if (!image) return null;
    const convert = () => toTypstImage(image, maxWidth);
    const converted = await (name === "signature" ? convert() : preparedImage(image.content, [image.mime, maxWidth], convert)).catch(() => null);
    if (!converted) return null;
    assets.push({ path: `assets/${name}.${converted.ext}`, content: converted.content });
    return `/assets/${name}.${converted.ext}`;
  };
  const addBuffer = (name: string, content: Buffer) => {
    assets.push({ path: `assets/${name}`, content });
    return `/assets/${name}`;
  };

  const bodyFont = typstFontFamily(typography.fontFamily, typstFontFamily(theme.defaults.typography.fontFamily, "Source Sans 3"));
  const headingFont = typstFontFamily(typography.headingFontFamily || typography.fontFamily, bodyFont);

  // Page geometry mirrors lib/pdf/print-document.tsx.
  const logoFit = runningLogoFit(theme.logoScale);
  const brandSource = getRunningHeaderBrand(policy.company);
  const logoSource = brandSource.kind === "logo" ? await loadImage(brandSource.source) : null;
  // The running header and the standard cover both draw the logo cropped to its artwork.
  const prepared = logoSource ? await prepareRunningLogo(logoSource) : null;
  const logo = await addImage("logo", prepared, 800);
  const name: Brand = { kind: "name", text: brandSource.kind === "name" ? brandSource.text : policy.company.name || "[Company Name]", widthMm: logoFit.widthMm };
  const logoDrawn = prepared ? fitRunningLogo(prepared, logoFit) : null;
  const brand: Brand = logo && logoDrawn
    ? { kind: "logo", image: logo, widthMm: logoFit.widthMm, heightMm: logoFit.heightMm, fitWidthMm: logoDrawn.widthMm, fitHeightMm: logoDrawn.heightMm }
    : name;
  const marginXMm = pageMarginMm(theme.pageBorder);
  const marginTopMm = logo ? pageHeaderMarginMm(theme.pageBorder, logoFit.heightMm) : marginXMm;
  const insetMm = pageBorderContentInsetMm(theme.pageBorder);

  let cover: PolicyTypstModel["cover"];
  const composition = model.cover.composition;
  if (composition) {
    const page = { x: 0, y: 0, width: COVER_WIDTH_MM, height: COVER_HEIGHT_MM };
    const logo = policy.company.companyLogo || "";
    const runs = await Promise.all(coverLayerRuns(policy, composition).map(async ({ pictures, texts }, index): Promise<TypstCoverRun> => {
      const picture = index === 0
        // The page is opaque, so JPEG keeps a photo cover small without visible loss at print size.
        ? await coverPicture([composition.background, composition.authored, pictures, logo], async () => ({
          ...page, content: await (await renderCoverRaster(policy, composition, { includeElements: true, includeText: false, elements: pictures })).jpeg({ quality: 90 }).toBuffer(),
        }))
        : pictures.length ? await coverPicture([pictures, logo], async () => {
          const layers = await renderCoverLayers(policy, composition, pictures);
          return layers && { x: layers.x, y: layers.y, width: layers.width, height: layers.height, content: layers.png };
        }) : null;
      return {
        image: picture && { x: picture.x, y: picture.y, width: picture.width, height: picture.height, path: addBuffer(index === 0 ? "cover.jpg" : `cover-${index}.png`, picture.content) },
        texts: texts.map((element) => coverText(policy, composition, element, bodyFont)),
        outline: null,
      };
    }));
    cover = { kind: "composition", runs, border: Boolean(composition.authored) && composition.pageBorder !== false };
  } else {
    const featureSource = model.featureImage?.placement === "cover" ? await loadImage(model.featureImage.dataUrl) : null;
    const feature = featureSource && model.featureImage
      ? addBuffer("cover-feature.png", await preparedImage(featureSource.content, [model.featureImage.focalPosition, theme.colors.paper, theme.layout.imageTreatment],
        () => coverFeatureImage(featureSource, model.featureImage!.focalPosition, theme.colors.paper, theme.layout.imageTreatment)))
      : null;
    cover = {
      kind: "standard",
      brand,
      title: model.cover.policyLabel,
      details: model.cover.details.map(({ text }) => text),
      feature: feature && model.featureImage ? { image: feature, focal: model.featureImage.focalPosition, treatment: theme.layout.imageTreatment } : null,
    };
  }

  const sectionFeatureImage = model.featureImage?.placement === "section" ? await addImage("section-feature", await loadImage(model.featureImage.dataUrl), 2000) : null;

  const icons = new Map<number, string>();
  if (policy.sdgDisplay === "tiles") {
    for (const section of model.sections) {
      if (section.content.type !== "sdg") continue;
      for (const goal of section.content.goals) {
        if (icons.has(goal.number)) continue;
        const icon = await sdgIcon(goal.number);
        if (icon) icons.set(goal.number, addBuffer(`sdg-${String(goal.number).padStart(2, "0")}.png`, icon));
      }
    }
  }

  const acknowledgement = model.acknowledgement;
  const signature = acknowledgement?.authorApproval ? await addImage("signature", decodeDataUrl(acknowledgement.authorApproval.signatureDataUrl), 600) : null;
  const tocEntries = acknowledgement
    ? [...model.tocEntries, { id: "acknowledgement", index: model.tocEntries.length + 1, title: acknowledgement.title }]
    : model.tocEntries;

  const families = new Set([bodyFont, headingFont, FURNITURE_FONT, ...(cover.kind === "composition" ? cover.runs.flatMap((run) => run.texts.flatMap((text) => text.fallback ? [text.font, text.fallback] : [text.font])) : [])]);

  return {
    assets,
    // Prose keeps typesetProse's soft hyphens: the template breaks words only
    // there, as Chromium does (render.ts keeps them out of the text layer).
    model: {
      meta: { title: getPolicyProfile(policy.policyType).label, author: policy.company.name || "" },
      fonts: Object.fromEntries([...families].map((family) => [family, cssLineMetrics(family)])),
      opticalSizes: Object.fromEntries([...families].flatMap((family) => Object.hasOwn(TYPST_OPTICAL_SIZES, family) ? [[family, TYPST_OPTICAL_SIZES[family]]] : [])),
      page: {
        widthMm: 210, heightMm: 297, marginTopMm, marginXMm, marginBottomMm: marginXMm,
        background: theme.background,
        border: { enabled: theme.pageBorder.enabled, widthPt: theme.pageBorder.widthPt, insetMm: theme.pageBorder.insetMm, color: theme.pageBorder.color || theme.colors.primary, scope: theme.pageBorder.scope },
      },
      // The header lines up with the text margin; the footer sits inside the page border.
      header: { brand, position: policy.logoPosition || theme.defaults.logoPosition, logoTopMm: pageHeaderLogoTopMm(theme.pageBorder), insetMm: marginXMm },
      footer: {
        documentNumber: model.footer.documentNumber,
        reviewDate: model.footer.reviewDate,
        insetMm,
        heightMm: theme.pageBorder.enabled ? Math.max(10, insetMm - 2) : 10,
        shiftMm: pageFooterVerticalShiftMm(theme.pageBorder),
      },
      theme: {
        id: theme.id,
        variant: theme.layout.professionalVariant || "corporate",
        layout: {
          toc: theme.layout.toc, pageFrame: theme.layout.pageFrame, sectionOpener: theme.layout.sectionOpener,
          dataLayout: theme.layout.dataLayout, acknowledgement: theme.layout.acknowledgement, imageTreatment: theme.layout.imageTreatment,
        },
        colors: theme.colors,
        tableLine: tableLineColor(theme),
        densityFactor: theme.density === "compact" ? 0.82 : theme.density === "spacious" ? 1.18 : 1,
        alignment: theme.textAlignment,
        tableLabelAlignment: tableLabelAlignment(theme.textAlignment),
      },
      typography: {
        body: bodyFont, heading: headingFont,
        headingSize: typography.headingSize, subheadingSize: typography.subheadingSize, paragraphSize: typography.paragraphSize, lineSpacing: typography.lineSpacing,
      },
      cover,
      toc: policy.showTableOfContents
        ? { marker: model.listFormatting.outline, entries: tocEntries.map((entry) => ({ id: entry.id, marker: listMarkerText(model.listFormatting.outline, entry.index), title: entry.title })) }
        : null,
      sectionFeature: sectionFeatureImage && model.featureImage ? { image: sectionFeatureImage, focal: model.featureImage.focalPosition } : null,
      sections: model.sections.map((section) => ({
        id: section.id, kind: section.kind, title: breakableNumberHyphens(section.title), density: section.density, recipe: section.recipe,
        marker: listMarkerText(model.listFormatting.outline, section.index),
        content: breakableNumberHyphens(sectionContent(section, model, policy, icons)),
      })),
      acknowledgement: acknowledgement
        ? { title: acknowledgement.title, statement: acknowledgement.statement, fields: acknowledgement.fields.map((field) => ({ label: field.label, value: field.value ?? null })), signature }
        : null,
    },
  };
}
