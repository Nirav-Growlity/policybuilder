/**
 * Finds the artwork inside an uploaded logo. No Node imports: the browser crops
 * the preview's logo with the same code the exporters use.
 */

import { coverAssetIdFromReference } from "./cover-composition";

/** Padding is found on a copy bounded to this many pixels per side. */
export const LOGO_ANALYSIS_EDGE = 1600;
const ALPHA_BLANK = 8;
// Pale grey artwork (#E6E6E6 is 25 from white) must survive; JPEG paper is noisier than PNG's.
const COLOUR_BLANK = 12;
const COLOUR_BLANK_JPEG = 20;
const CORNER_MATCH = 24;
const NEAR_WHITE = 235;
/** A crop that saves less than this is not worth a new file. */
const MIN_SAVING = 0.02;

type Pixels = { data: Uint8Array | Uint8ClampedArray; width: number; height: number };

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

/**
 * The crop, in full-size pixels, that removes a logo's blank padding. `pixels`
 * is a copy at most LOGO_ANALYSIS_EDGE wide. Null when there is none to remove.
 */
export function logoArtworkArea(pixels: Pixels, fullWidth: number, fullHeight: number, jpeg: boolean): { left: number; top: number; width: number; height: number } | null {
  const bounds = artworkBounds(pixels, jpeg ? COLOUR_BLANK_JPEG : COLOUR_BLANK);
  if (!bounds) return null;
  const scaleX = fullWidth / pixels.width, scaleY = fullHeight / pixels.height;
  // A downscaled copy can round an edge inward by a pixel, so keep one spare there.
  const spare = pixels.width < fullWidth ? 1 : 0;
  const left = Math.max(0, Math.floor(bounds.left * scaleX) - spare);
  const top = Math.max(0, Math.floor(bounds.top * scaleY) - spare);
  const width = Math.min(fullWidth, Math.ceil((bounds.right + 1) * scaleX) + spare) - left;
  const height = Math.min(fullHeight, Math.ceil((bounds.bottom + 1) * scaleY) + spare) - top;
  if (width < 1 || height < 1) return null;
  return 1 - (width * height) / (fullWidth * fullHeight) < MIN_SAVING ? null : { left, top, width, height };
}

const trimmed = new Map<string, string>();
const sizes = new Map<string, { width: number; height: number }>();

/** Notes a logo's size in pixels without its padding, for `knownLogoSize`. */
export function rememberLogoSize(reference: string, size: { width: number; height: number }): void {
  if (!size.width || !size.height) return;
  while (sizes.size >= 16) sizes.delete(sizes.keys().next().value!);
  sizes.set(coverAssetIdFromReference(reference)!, size);
}

/** The size of a logo that has been on screen, for layouts that cannot wait for it to load. */
export function knownLogoSize(reference: string | undefined): { width: number; height: number } | undefined {
  return sizes.get(coverAssetIdFromReference(reference) ?? "");
}

/** The cropped copy of a logo the browser has already prepared, else the logo itself. */
export function trimmedLogoSource(source: string): string {
  return trimmed.get(source) ?? source;
}

async function cropInBrowser(source: string): Promise<string> {
  const blob = await (await fetch(source)).blob();
  if (blob.type === "image/svg+xml") return source;
  const bitmap = await createImageBitmap(blob);
  const draw = (width: number, height: number, paint: (context: CanvasRenderingContext2D) => void) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    paint(context);
    return { canvas, context };
  };
  const scale = Math.min(1, LOGO_ANALYSIS_EDGE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
  const { data } = draw(width, height, (context) => context.drawImage(bitmap, 0, 0, width, height)).context.getImageData(0, 0, width, height);
  const area = logoArtworkArea({ data, width, height }, bitmap.width, bitmap.height, blob.type === "image/jpeg");
  if (!area) return source;
  return draw(area.width, area.height, (context) => context.drawImage(bitmap, -area.left, -area.top)).canvas.toDataURL("image/png");
}

/**
 * Swaps an <img> showing `source` for the cropped copy, as the exports print
 * it. Works on the element, not through state, because the server also renders
 * these components and cannot run hooks there.
 */
export async function trimLogoImage(image: HTMLImageElement | null, source: string | undefined): Promise<void> {
  if (!image || !source) return;
  if (!trimmed.has(source)) {
    // A logo that cannot be read is shown as it is.
    const cropped = await cropInBrowser(source).catch(() => source);
    while (trimmed.size >= 16) trimmed.delete(trimmed.keys().next().value!);
    trimmed.set(source, cropped);
  }
  const cropped = trimmedLogoSource(source);
  if (image.getAttribute("src") === source && cropped !== source) image.src = cropped;
  // A thumbnail has the wrong size, and a logo that does not load has none.
  if (/[?&]thumb=/.test(source)) return;
  await image.decode().then(() => rememberLogoSize(source, { width: image.naturalWidth, height: image.naturalHeight }), () => undefined);
}

/** Reads the size of a logo that has not been on screen, for `knownLogoSize`. One that does not load stays unknown. */
export async function measureLogo(source: string): Promise<void> {
  const image = new Image();
  image.src = source;
  await trimLogoImage(image, source);
}
