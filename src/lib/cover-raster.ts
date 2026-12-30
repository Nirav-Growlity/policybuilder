import sharp from "sharp";
import { COVER_BACKGROUND_OVERSCAN, COVER_HEIGHT_MM, COVER_WIDTH_MM, coverTextValue } from "./cover-composition";
import { coverElementAreaMm, createCoverCompositionSvg, resolveCoverTextLayout, type CoverArea, type CoverImageLayer } from "./cover-renderer";
import type { CoverComposition, CoverElement, Policy } from "./types";

const SVG_DATA_URL = /^data:image\/svg\+xml(?:;charset=[\w-]+)?(;base64)?,/i;
const MAX_ASSET_PX = 4096;
/** A4 at 300 dpi. */
const PAGE_PX = { width: 2480, height: 3508 };
// Whole pixels end just short of A4, so layers that bleed run a little past it.
const BLEED_PX = 3;
const PX_PER_MM = PAGE_PX.width / COVER_WIDTH_MM;

function decodeSvgDataUrl(source: string): Buffer | null {
  const match = SVG_DATA_URL.exec(source);
  if (!match) return null;
  const body = source.slice(match[0].length);
  try {
    return match[1] ? Buffer.from(body, "base64") : Buffer.from(decodeURIComponent(body), "utf8");
  } catch {
    return null;
  }
}

/**
 * librsvg draws an SVG nested in an <image> at its user-space size (a 112 mm
 * logo box becomes ~112 px) and then scales that bitmap up, and it stretches
 * SVGs without a viewBox to fill the box. Pre-rendering each SVG asset to a PNG
 * large enough for its largest box keeps it sharp and in proportion.
 */
async function rasterizeSvgAssets(policy: Policy, composition: CoverComposition, includeElements: boolean, pxPerMm: number): Promise<Map<string, string>> {
  const boxes = new Map<string, { width: number; height: number }>();
  const need = (source: string | undefined, widthMm: number, heightMm: number) => {
    if (!source || !SVG_DATA_URL.test(source)) return;
    const current = boxes.get(source);
    boxes.set(source, { width: Math.max(current?.width ?? 0, widthMm * pxPerMm), height: Math.max(current?.height ?? 0, heightMm * pxPerMm) });
  };
  need(composition.background.assetId, COVER_WIDTH_MM * COVER_BACKGROUND_OVERSCAN, COVER_HEIGHT_MM * COVER_BACKGROUND_OVERSCAN);
  if (includeElements) {
    for (const element of composition.elements) {
      if (!element.visible || element.type === "text" || element.type === "shape") continue;
      need(element.type === "logo" ? element.assetId || policy.company.companyLogo : element.assetId, element.width, element.height);
    }
  }
  const rasters = new Map<string, string>();
  await Promise.all([...boxes].map(async ([source, box]) => {
    const svg = decodeSvgDataUrl(source);
    if (!svg) return;
    try {
      const { width = 0, height = 0 } = await sharp(svg).metadata();
      if (!width || !height) return;
      // Enough pixels to fill the box on either axis, so "contain" and "cover" both stay sharp.
      const scale = Math.min(Math.max(box.width / width, box.height / height), MAX_ASSET_PX / Math.max(width, height));
      const png = await sharp(svg, { density: 72 * scale }).png().toBuffer();
      rasters.set(source, `data:image/png;base64,${png.toString("base64")}`);
    } catch {
      // An unreadable SVG keeps its original source, as before.
    }
  }));
  return rasters;
}

/** How finely a cover is drawn, and whether its pictures are decoded one after the other to keep memory low. */
type Drawing = { pxPerMm: number; inTurn?: boolean };
const PRINT: Drawing = { pxPerMm: PX_PER_MM };

type ImageBox = { source: string | undefined; width: number; height: number; fit: "contain" | "cover"; focalPoint: { x: number; y: number } };

/** An image cropped or padded to its box exactly as CSS object-fit and object-position place it. */
async function fitToBox({ source, width, height, fit, focalPoint }: ImageBox, { pxPerMm }: Drawing): Promise<string | undefined> {
  if (!source?.startsWith("data:image/")) return undefined;
  const svg = decodeSvgDataUrl(source);
  const content = svg ?? Buffer.from(source.slice(source.indexOf(",") + 1), "base64");
  try {
    const metadata = await sharp(content).metadata();
    // EXIF orientations 5-8 swap the axes; browsers show the upright image.
    const turned = (metadata.orientation ?? 1) >= 5;
    const natural = { width: (turned ? metadata.height : metadata.width) ?? 0, height: (turned ? metadata.width : metadata.height) ?? 0 };
    if (!natural.width || !natural.height) return undefined;
    const density = Math.min(pxPerMm, MAX_ASSET_PX / Math.max(width, height));
    const box = { width: Math.max(1, Math.round(width * density)), height: Math.max(1, Math.round(height * density)) };
    const scales = [box.width / natural.width, box.height / natural.height];
    const scale = fit === "cover" ? Math.max(...scales) : Math.min(...scales);

    let image = sharp(content);
    let size = natural;
    if (svg) {
      const drawn = await sharp(svg, { density: 72 * Math.min(scale, MAX_ASSET_PX / Math.max(natural.width, natural.height)) }).png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
      image = sharp(drawn.data);
      size = drawn.info;
    } else {
      image = image.rotate();
    }
    const focal = { x: focalPoint.x / 100, y: focalPoint.y / 100 };
    if (fit === "cover") {
      const drawnScale = Math.max(box.width / size.width, box.height / size.height);
      const region = { width: Math.min(size.width, Math.max(1, Math.round(box.width / drawnScale))), height: Math.min(size.height, Math.max(1, Math.round(box.height / drawnScale))) };
      image = image.extract({ left: Math.round((size.width - region.width) * focal.x), top: Math.round((size.height - region.height) * focal.y), ...region })
        .resize(box.width, box.height, { fit: "fill" });
    } else {
      const drawn = { width: Math.min(box.width, Math.max(1, Math.round(natural.width * scale))), height: Math.min(box.height, Math.max(1, Math.round(natural.height * scale))) };
      const left = Math.round((box.width - drawn.width) * focal.x);
      const top = Math.round((box.height - drawn.height) * focal.y);
      image = image.resize(drawn.width, drawn.height, { fit: "fill" }).ensureAlpha()
        .extend({ left, top, right: box.width - drawn.width - left, bottom: box.height - drawn.height - top, background: { r: 0, g: 0, b: 0, alpha: 0 } });
    }
    // JPEG keeps a full-page photo quick to encode; only see-through images need PNG.
    const opaque = fit === "cover" && !metadata.hasAlpha && !svg;
    const encoded = await (opaque ? image.jpeg({ quality: 95, chromaSubsampling: "4:4:4" }) : image.png({ compressionLevel: 3 })).toBuffer();
    return `data:image/${opaque ? "jpeg" : "png"};base64,${encoded.toString("base64")}`;
  } catch {
    return undefined;
  }
}

/** Every image an authored cover draws, cropped to its box. Keyed by the layer itself, because two layers may share an id. */
async function fitCoverImages(policy: Policy, composition: CoverComposition, includeBackground: boolean, elements: readonly CoverElement[], drawing = PRINT): Promise<(layer: CoverImageLayer) => string | undefined> {
  const { background } = composition;
  const boxes: [CoverImageLayer, ImageBox][] = elements.flatMap((element): [CoverImageLayer, ImageBox][] => element.type === "image" || element.type === "logo"
    ? [[element, { source: element.type === "logo" ? element.assetId || policy.company.companyLogo : element.assetId, width: element.width, height: element.height, fit: element.fit, focalPoint: element.focalPoint }]]
    : []);
  const wanted = [
    includeBackground ? { source: background.assetId, width: COVER_WIDTH_MM * COVER_BACKGROUND_OVERSCAN, height: COVER_HEIGHT_MM * COVER_BACKGROUND_OVERSCAN, fit: background.fit, focalPoint: background.focalPoint } : null,
    ...boxes.map(([, box]) => box),
  ];
  const draw = (box: ImageBox | null) => box ? fitToBox(box, drawing) : undefined;
  const drawn: (string | undefined)[] = [];
  if (drawing.inTurn) for (const box of wanted) drawn.push(await draw(box));
  else drawn.push(...await Promise.all(wanted.map(draw)));
  const [backdrop, ...images] = drawn;
  const byLayer = new Map(boxes.map(([element], index) => [element, images[index]]));
  return (layer) => layer === "background" ? backdrop : byLayer.get(layer);
}

/**
 * The cover composition as a print-resolution sharp pipeline (A4 at 300 dpi).
 * `elements` replaces the layers drawn over the background. With `pxPerMm` the
 * page is only that fine, and its pictures are read one by one.
 */
export async function renderCoverRaster(policy: Policy, composition: CoverComposition, options: { includeElements: boolean; includeText: boolean; elements?: readonly CoverElement[]; pxPerMm?: number }) {
  const drawn = options.elements ? { ...composition, elements: [...options.elements] } : composition;
  const resolveImage = composition.authored
    ? await fitCoverImages(policy, drawn, true, options.includeElements ? drawn.elements.filter((element) => element.visible) : [], options.pxPerMm ? { pxPerMm: options.pxPerMm, inTurn: true } : PRINT)
    : undefined;
  const rasters = composition.authored ? new Map<string, string>() : await rasterizeSvgAssets(policy, drawn, options.includeElements, PX_PER_MM);
  const svg = createCoverCompositionSvg(policy, drawn, {
    includeElements: options.includeElements,
    includeText: options.includeText,
    ...(options.pxPerMm ? { width: Math.round(COVER_WIDTH_MM * options.pxPerMm), height: Math.round(COVER_HEIGHT_MM * options.pxPerMm) } : PAGE_PX),
    resolveImage,
    resolveAsset: (source) => source?.startsWith("data:image/") ? rasters.get(source) ?? source : undefined,
  });
  // A photo page is past the 10 MB libxml allows one attribute by default.
  return sharp(Buffer.from(svg), { unlimited: true });
}

export type CoverLayerImage = CoverArea & { png: Buffer };

/**
 * Image, logo and shape layers of an authored cover, and the highlight bands
 * of its texts, on a transparent ground, at
 * 300 dpi and cropped to the part of the page they cover. Turning, opacity and
 * bleed are drawn in, so an exporter only has to place the picture.
 * Null when nothing of them is on the page.
 */
export async function renderCoverLayers(policy: Policy, composition: CoverComposition, elements: readonly CoverElement[]): Promise<CoverLayerImage | null> {
  const areas = elements.map((element) => coverElementAreaMm(element, element.type === "text" ? resolveCoverTextLayout(coverTextValue(policy, element), element, composition).contentHeightMm : 0));
  const edge = (value: number, max: number, round: (value: number) => number) => Math.min(max, Math.max(0, round(value * PX_PER_MM)));
  const left = edge(Math.min(...areas.map((area) => area.x)), PAGE_PX.width, Math.floor);
  const top = edge(Math.min(...areas.map((area) => area.y)), PAGE_PX.height, Math.floor);
  const right = edge(Math.max(...areas.map((area) => area.x + area.width)), PAGE_PX.width + BLEED_PX, Math.ceil);
  const bottom = edge(Math.max(...areas.map((area) => area.y + area.height)), PAGE_PX.height + BLEED_PX, Math.ceil);
  if (right <= left || bottom <= top) return null;
  const area = { x: left / PX_PER_MM, y: top / PX_PER_MM, width: (right - left) / PX_PER_MM, height: (bottom - top) / PX_PER_MM };
  const resolveImage = await fitCoverImages(policy, composition, false, elements);
  if (elements.every((element) => element.type !== "shape" && element.type !== "text" && !resolveImage(element))) return null;
  const svg = createCoverCompositionSvg(policy, { ...composition, elements: [...elements] }, {
    includeText: false,
    only: new Set(elements.map((element) => element.id)),
    area,
    width: right - left,
    height: bottom - top,
    resolveImage,
    resolveAsset: () => undefined,
  });
  return { ...area, png: await sharp(Buffer.from(svg), { unlimited: true }).png({ compressionLevel: 6 }).toBuffer() };
}
