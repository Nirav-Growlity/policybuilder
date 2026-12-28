import { createHash } from "node:crypto";
import sharp from "sharp";
import type { runningLogoFit } from "./document-themes";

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

const ANALYSIS_EDGE = 1600;
const ALPHA_BLANK = 8;
// Pale grey artwork (#E6E6E6 is 25 from white) must survive; JPEG paper is noisier than PNG's.
const COLOUR_BLANK = 12;
const COLOUR_BLANK_JPEG = 20;
const CORNER_MATCH = 24;
const NEAR_WHITE = 235;
const MIN_SAVING = 0.02;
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

type Pixels = { data: Buffer; width: number; height: number };

/** The artwork's bounding box on a downscaled copy, or null when there is nothing to crop. */
function artworkBounds({ data, width, height }: Pixels, colourBlank: number) {
  const at = (x: number, y: number) => (y * width + x) * 4;
  const corners = [at(0, 0), at(width - 1, 0), at(0, height - 1), at(width - 1, height - 1)];
  const transparent = corners.filter((index) => data[index + 3] <= ALPHA_BLANK).length;
  const differs = (index: number, reference: number) => Math.max(...[0, 1, 2].map((channel) => Math.abs(data[index + channel] - data[reference + channel])));
  let isArtwork: (index: number) => boolean;
  if (transparent >= 3) {
    isArtwork = (index) => data[index + 3] > ALPHA_BLANK;
  } else if (transparent === 0 && corners.every((corner) => differs(corner, corners[0]) <= CORNER_MATCH && [0, 1, 2].every((channel) => data[corner + channel] >= NEAR_WHITE))) {
    // White paper round the artwork is padding; a coloured plate is part of the logo and keeps its edges.
    const reference = corners[0];
    isArtwork = (index) => data[index + 3] > ALPHA_BLANK && differs(index, reference) > colourBlank;
  } else {
    return null;
  }
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!isArtwork(at(x, y))) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  return right < 0 ? null : { left, top, right, bottom };
}

async function trimRaster(source: LogoSource): Promise<Omit<RunningLogo, "scalable"> | null> {
  const metadata = await sharp(source.content).metadata();
  if (!metadata.width || !metadata.height) return null;
  // EXIF orientations 5-8 swap the axes; the crop is taken on the upright image.
  const turned = (metadata.orientation ?? 1) >= 5;
  const fullWidth = turned ? metadata.height : metadata.width;
  const fullHeight = turned ? metadata.width : metadata.height;
  // Padding is found on a bounded copy (exact up to ANALYSIS_EDGE px); scanning a huge upload costs more than it gains.
  const { data, info } = await sharp(source.content).rotate().resize({ width: ANALYSIS_EDGE, height: ANALYSIS_EDGE, fit: "inside", withoutEnlargement: true })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const bounds = artworkBounds({ data, width: info.width, height: info.height }, source.mime === "image/jpeg" ? COLOUR_BLANK_JPEG : COLOUR_BLANK);
  if (!bounds) return null;
  const scaleX = fullWidth / info.width, scaleY = fullHeight / info.height;
  // A downscaled copy can round an edge inward by a pixel, so keep one spare there.
  const spare = info.width < fullWidth ? 1 : 0;
  const left = Math.max(0, Math.floor(bounds.left * scaleX) - spare);
  const top = Math.max(0, Math.floor(bounds.top * scaleY) - spare);
  const right = Math.min(fullWidth, Math.ceil((bounds.right + 1) * scaleX) + spare);
  const bottom = Math.min(fullHeight, Math.ceil((bounds.bottom + 1) * scaleY) + spare);
  const width = right - left, height = bottom - top;
  if (width < 1 || height < 1) return null;
  if (1 - (width * height) / (fullWidth * fullHeight) < MIN_SAVING) return null;
  const crop = sharp(source.content).rotate().extract({ left, top, width, height });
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
