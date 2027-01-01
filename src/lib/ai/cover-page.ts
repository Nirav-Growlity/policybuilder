/**
 * Server only: a cover as it prints without its words, for choosing text styles
 * on it. The caller hands over the pictures, so nothing is ever fetched here.
 */
import sharp from "sharp";
import { coverAssetIdFromReference } from "../cover-composition";
import { renderCoverRaster } from "../cover-raster";
import { touches } from "../cover-text-looks/setting";
import type { CoverComposition, CoverElement, CoverImageElement, CoverLogoElement, Policy } from "../types";
import { COVER_GROUND_PX, COVER_GROUND_PX_PER_MM, type CoverGround } from "./cover-ground";

/** A stored picture of the caller's own organisation, or null. */
export type LoadCoverPicture = (id: string) => Promise<Buffer | null>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Longest side a picture is kept at. The page is drawn at 4 px per mm. */
const PICTURE_EDGE_PX = 1200;

type PictureLayer = CoverImageElement | CoverLogoElement;
const isPicture = (element: CoverElement): element is PictureLayer => element.type === "image" || element.type === "logo";

/** Small enough to keep a few in memory. Undefined when it is no picture. */
async function readPicture(content: Buffer): Promise<string | undefined> {
  try {
    const image = sharp(content).rotate().resize({ width: PICTURE_EDGE_PX, height: PICTURE_EDGE_PX, fit: "inside", withoutEnlargement: true });
    const { hasAlpha } = await sharp(content).metadata();
    const small = await (hasAlpha ? image.png({ compressionLevel: 3 }) : image.jpeg({ quality: 88 })).toBuffer();
    return `data:image/${hasAlpha ? "png" : "jpeg"};base64,${small.toString("base64")}`;
  } catch {
    return undefined;
  }
}

async function draw(policy: Policy, composition: CoverComposition, elements: readonly CoverElement[]): Promise<CoverGround> {
  const page = await renderCoverRaster(policy, composition, { includeElements: true, includeText: false, elements, pxPerMm: COVER_GROUND_PX_PER_MM });
  const pixels = await page.resize({ ...COVER_GROUND_PX, fit: "fill" }).flatten({ background: composition.background.color }).toColourspace("srgb").raw().toBuffer();
  return { ...COVER_GROUND_PX, pixels };
}

export type CoverPage = {
  /**
   * What the readability code measures: the background with the pictures and
   * logos on it. Shapes are painted by that code, so a picture on top of a shape
   * is left out. Null when a picture could not be had: the page is not the real one.
   */
  ground: CoverGround | null;
  /** Everything but the words, for the model. */
  jpeg: Buffer;
};

/**
 * Draws a cover from stored pictures only, each loaded once and one after the
 * other. Pictures that are missing or of another kind are left out. `texts` are
 * the ones to style: what is missing elsewhere does not matter to them.
 */
export async function readCoverPage(policy: Policy, composition: CoverComposition, texts: readonly CoverElement[], load: LoadCoverPicture, signal: AbortSignal): Promise<CoverPage> {
  const referenceOf = (element: PictureLayer) => element.type === "logo" ? element.assetId || policy.company.companyLogo : element.assetId;
  const loaded = new Map<string, string | undefined>();
  let complete = true;
  const pictureOf = async (reference: string | undefined): Promise<string | undefined> => {
    if (!reference) return undefined;
    const id = coverAssetIdFromReference(reference)?.toLowerCase() ?? "";
    if (UUID.test(id) && !loaded.has(id)) {
      const content = await load(id);
      signal.throwIfAborted();
      loaded.set(id, content ? await readPicture(content) : undefined);
      signal.throwIfAborted();
    }
    return loaded.get(id);
  };

  const background = { ...composition.background, assetId: await pictureOf(composition.background.assetId) };
  if (composition.background.assetId && !background.assetId) complete = false;
  const layers: CoverElement[] = [];
  for (const element of composition.elements) {
    if (!element.visible || element.type === "text") continue;
    if (!isPicture(element)) layers.push(element);
    else {
      const assetId = await pictureOf(referenceOf(element));
      if (assetId) layers.push({ ...element, assetId } as CoverElement);
      else if (referenceOf(element) && texts.some((text) => touches(text, element))) complete = false;
    }
  }
  const page = { ...composition, background };
  const pictures = layers.filter((element, index) => isPicture(element) && !layers.slice(0, index).some((other) => other.type === "shape" && touches(other, element)));
  const whole = await draw(policy, page, layers);
  const ground = !complete ? null : pictures.length === layers.length ? whole : await draw(policy, page, pictures);
  return { ground, jpeg: await sharp(whole.pixels, { raw: { ...COVER_GROUND_PX, channels: 3 } }).jpeg({ quality: 82 }).toBuffer() };
}
