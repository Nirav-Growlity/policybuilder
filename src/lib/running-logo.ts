import { createHash } from "node:crypto";
import sharp from "sharp";
import type { runningLogoFit } from "./document-themes";
import { LOGO_ANALYSIS_EDGE, logoArtworkArea } from "./logo-artwork";
import type { CoverComposition, Policy } from "./types";

/**
 * The logo as the Typst, Chromium and Word renderers draw it in the running
 * header and on the standard cover (AI and custom covers place the uploaded file).
 * Uploaded logos often carry blank or transparent padding, which pushes a left
 * logo away from the margin and shrinks the artwork inside its box, so raster
 * logos are cropped to their artwork once, here, and every renderer fits that.
 */
export type RunningLogo = {
  content: Buffer;
  mime: string;
  /** Natural pixel size of `content`; 0 when an SVG reports none. */
  widthPx: number;
  heightPx: number;
  /** Vector artwork may be drawn larger than its natural size. */
  scalable: boolean;
};

export type LogoSource = { content: Buffer; mime: string };

const CACHE_SIZE = 16;

const cache = new Map<string, Promise<RunningLogo>>();

export function decodeLogoDataUrl(value: string | undefined): LogoSource | null {
  const match = /^data:(image\/(?:png|jpe?g|webp|svg\+xml));base64,([\s\S]+)$/i.exec(value ?? "");
  return match ? { mime: match[1].toLowerCase().replace("image/jpg", "image/jpeg"), content: Buffer.from(match[2], "base64") } : null;
}

/** Crops blank margins from a raster logo and reads its size. Never throws: any failure keeps the original. */
export function prepareRunningLogo(source: LogoSource): Promise<RunningLogo> {
  const key = createHash("sha1").update(source.mime).update(source.content).digest("hex");
  let prepared = cache.get(key);
  if (prepared) {
    cache.delete(key);
  } else {
    prepared = prepare(source);
    while (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value!);
  }
  cache.set(key, prepared);
  return prepared;
}

async function prepare(source: LogoSource): Promise<RunningLogo> {
  const svg = source.mime === "image/svg+xml";
  const original = async (): Promise<RunningLogo> => {
    const { width = 0, height = 0, orientation = 1 } = await sharp(source.content).metadata().catch(() => ({} as { width?: number; height?: number; orientation?: number }));
    // The renderers disagree about EXIF orientation, so a turned photo is stored upright.
    const upright = !svg && orientation > 1 ? await sharp(source.content).rotate().toBuffer({ resolveWithObject: true }).catch(() => null) : null;
    if (upright) return { mime: source.mime, content: upright.data, widthPx: upright.info.width, heightPx: upright.info.height, scalable: false };
    return { ...source, widthPx: width, heightPx: height, scalable: svg };
  };
  if (svg) return original();
  try {
    const trimmed = await trimRaster(source);
    return trimmed ? { ...trimmed, scalable: false } : await original();
  } catch {
    return original();
  }
}

async function trimRaster(source: LogoSource): Promise<Omit<RunningLogo, "scalable"> | null> {
  const metadata = await sharp(source.content).metadata();
  if (!metadata.width || !metadata.height) return null;
  // EXIF orientations 5-8 swap the axes; the crop is taken on the upright image.
  const turned = (metadata.orientation ?? 1) >= 5;
  const fullWidth = turned ? metadata.height : metadata.width;
  const fullHeight = turned ? metadata.width : metadata.height;
  // Padding is found on a bounded copy (exact up to ANALYSIS_EDGE px); scanning a huge upload costs more than it gains.
  const { data, info } = await sharp(source.content).rotate().resize({ width: LOGO_ANALYSIS_EDGE, height: LOGO_ANALYSIS_EDGE, fit: "inside", withoutEnlargement: true })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const area = logoArtworkArea({ data, width: info.width, height: info.height }, fullWidth, fullHeight, source.mime === "image/jpeg");
  if (!area) return null;
  const { width, height } = area;
  const crop = sharp(source.content).rotate().extract(area);
  const jpeg = source.mime === "image/jpeg";
  return { content: await (jpeg ? crop.jpeg({ quality: 92 }) : crop.png()).toBuffer(), mime: jpeg ? "image/jpeg" : "image/png", widthPx: width, heightPx: height };
}

/**
 * The drawn size of a logo inside the running-header box: contained, aspect
 * ratio kept, and never enlarged past its natural 96 dpi size unless it is
 * vector artwork. Typst, Chromium and Word all place exactly this rectangle.
 */
export function fitRunningLogo(logo: Pick<RunningLogo, "widthPx" | "heightPx" | "scalable">, box: Pick<ReturnType<typeof runningLogoFit>, "widthMm" | "heightMm">) {
  if (!logo.widthPx || !logo.heightPx) return { widthMm: box.widthMm, heightMm: box.heightMm };
  const naturalWidth = (logo.widthPx * 25.4) / 96, naturalHeight = (logo.heightPx * 25.4) / 96;
  const scale = Math.min(box.widthMm / naturalWidth, box.heightMm / naturalHeight, logo.scalable ? Infinity : 1);
  return { widthMm: naturalWidth * scale, heightMm: naturalHeight * scale };
}

/** `trim` logo layers with the cropped file in place, for exporters. The browser crops its own (lib/logo-artwork.ts). */
async function trimmedCoverLogos(composition: CoverComposition | undefined, companyLogo: string | undefined): Promise<CoverComposition | undefined> {
  if (!composition?.authored || !composition.elements.some((element) => element.type === "logo" && element.trim)) return composition;
  const elements = await Promise.all(composition.elements.map(async (element) => {
    if (element.type !== "logo" || !element.trim) return element;
    const source = decodeLogoDataUrl(element.assetId || companyLogo);
    if (!source) return element;
    const { mime, content } = await prepareRunningLogo(source);
    return { ...element, assetId: `data:${mime};base64,${content.toString("base64")}` };
  }));
  return { ...composition, elements };
}

/** The policy with the logos its covers want cropped already cropped. Every exporter calls this before it lays out the cover. */
export async function withTrimmedCoverLogos(policy: Policy): Promise<Policy> {
  return { ...policy, coverComposition: await trimmedCoverLogos(policy.coverComposition, policy.company.companyLogo) };
}
