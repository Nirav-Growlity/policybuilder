"use client";

import * as React from "react";
import { coverAssetSource } from "@/components/policy/cover-layers";
import { COVER_GROUND_PX, type CoverGround } from "@/lib/ai/cover-ground";
import { COVER_BACKGROUND_OVERSCAN, COVER_HEIGHT_MM, COVER_WIDTH_MM } from "@/lib/cover-composition";
import { coverGradientLine } from "@/lib/cover-renderer";
import { elementBounds } from "@/lib/cover-text-styles/kit";
import type { PolicyCraftWorkspaceScope } from "@/lib/policycraft-access-types";
import type { CoverComposition, CoverElement, CoverGradient, CoverImageElement, CoverLogoElement, Policy } from "@/lib/types";
import type { Box } from "./geometry";

/**
 * The page behind the words of a cover, as pixels, so the editor can choose
 * colours and places the way the server does for a new AI cover.
 */

type Picture = { canvas: HTMLCanvasElement; width: number; height: number };
type PictureLayer = CoverImageElement | CoverLogoElement;
export type CoverGroundOptions = {
  /** Picture and logo layers belong to the ground too: for text that is put on the cover as it is. */
  layers?: boolean;
};

/** Longest side a picture is kept at. The page is measured at 4 px per mm, so more shows nothing new. */
const PICTURE_EDGE_PX = 1600;
const KEPT_PICTURES = 8;
const KEPT_GROUNDS = 6;

const pictures = new Map<string, Promise<Picture | null>>();
const grounds = new Map<string, CoverGround>();

function keep<T>(store: Map<string, T>, key: string, value: T, most: number) {
  store.delete(key);
  store.set(key, value);
  for (const oldest of store.keys()) {
    if (store.size <= most) break;
    store.delete(oldest);
  }
}

async function readPicture(source: string): Promise<Picture | null> {
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    const { naturalWidth, naturalHeight } = image;
    if (!naturalWidth || !naturalHeight) return null;
    const scale = Math.min(1, PICTURE_EDGE_PX / Math.max(naturalWidth, naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { canvas, width: canvas.width, height: canvas.height };
  } catch {
    return null;
  }
}

/** Each picture is fetched once. One that could not be read is tried again next time. */
function loadPicture(source: string): Promise<Picture | null> {
  const known = pictures.get(source);
  const loading = known ?? readPicture(source);
  keep(pictures, source, loading, KEPT_PICTURES);
  if (!known) void loading.then((picture) => { if (!picture && pictures.get(source) === loading) pictures.delete(source); });
  return loading;
}

/** Places a picture in its box as CSS object-fit and object-position do. */
function drawPicture(context: CanvasRenderingContext2D, { canvas, width, height }: Picture, box: Box, fit: "contain" | "cover", focalPoint: { x: number; y: number }) {
  const scale = (fit === "cover" ? Math.max : Math.min)(box.width / width, box.height / height);
  context.save();
  context.beginPath();
  context.rect(box.x, box.y, box.width, box.height);
  context.clip();
  context.drawImage(canvas, box.x + (box.width - width * scale) * focalPoint.x / 100, box.y + (box.height - height * scale) * focalPoint.y / 100, width * scale, height * scale);
  context.restore();
}

function gradientFill(context: CanvasRenderingContext2D, gradient: CoverGradient): CanvasGradient {
  const line = coverGradientLine(gradient, COVER_WIDTH_MM, COVER_HEIGHT_MM);
  const fill = context.createLinearGradient(line.x1, line.y1, line.x2, line.y2);
  fill.addColorStop(0, gradient.from);
  fill.addColorStop(1, gradient.to);
  return fill;
}

const see = (hex: string, opacity: number) => `rgba(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(",")},${opacity})`;

const isPicture = (element: CoverElement): element is PictureLayer => element.type === "image" || element.type === "logo";

/**
 * Pictures and logos that belong to the ground, lowest first. The readability
 * code paints shapes over the ground by itself, so a picture that lies on top
 * of a shape is left out: it would end up under it.
 */
function groundPictures({ elements }: CoverComposition, { layers }: CoverGroundOptions): PictureLayer[] {
  if (!layers) return [];
  const stack = elements.filter((element) => element.visible).sort((a, b) => a.zIndex - b.zIndex);
  return stack.filter((element, index): element is PictureLayer => {
    if (!isPicture(element)) return false;
    const area = elementBounds(element);
    return !stack.slice(0, index).some((other) => {
      if (other.type !== "shape") return false;
      const under = elementBounds(other);
      return under.x < area.x + area.width && area.x < under.x + under.width && under.y < area.y + area.height && area.y < under.y + under.height;
    });
  });
}

const pictureOf = (policy: Policy, element: PictureLayer) => element.type === "logo" ? element.assetId || policy.company.companyLogo : element.assetId;

function draw(background: CoverComposition["background"], backdrop: Picture | null, layers: readonly { element: PictureLayer; picture: Picture }[]): CoverGround | null {
  const { width, height } = COVER_GROUND_PX;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.imageSmoothingQuality = "high";
  context.scale(width / COVER_WIDTH_MM, height / COVER_HEIGHT_MM);
  const fillPage = (fill: string | CanvasGradient) => {
    context.fillStyle = fill;
    context.fillRect(0, 0, COVER_WIDTH_MM, COVER_HEIGHT_MM);
  };
  fillPage(background.color);
  if (background.gradient) fillPage(gradientFill(context, background.gradient));
  if (backdrop) {
    const box = { width: COVER_WIDTH_MM * COVER_BACKGROUND_OVERSCAN, height: COVER_HEIGHT_MM * COVER_BACKGROUND_OVERSCAN };
    drawPicture(context, backdrop, { ...box, x: (COVER_WIDTH_MM - box.width) / 2, y: (COVER_HEIGHT_MM - box.height) / 2 }, background.fit, background.focalPoint);
  }
  if (background.overlay) {
    const { color, opacity, from } = background.overlay;
    if (from === "full") fillPage(see(color, opacity));
    else {
      const fade = context.createLinearGradient(0, from === "top" ? 0 : COVER_HEIGHT_MM, 0, from === "top" ? COVER_HEIGHT_MM : 0);
      fade.addColorStop(0, see(color, opacity));
      fade.addColorStop(0.7, see(color, 0));
      fillPage(fade);
    }
  }
  for (const { element, picture } of layers) {
    context.save();
    context.globalAlpha = element.opacity;
    context.translate(element.x + element.width / 2, element.y + element.height / 2);
    context.rotate(element.rotation * Math.PI / 180);
    const box = { x: -element.width / 2, y: -element.height / 2, width: element.width, height: element.height };
    if (element.type === "image" && element.cornerRadius) {
      context.beginPath();
      context.roundRect(box.x, box.y, box.width, box.height, Math.min(element.cornerRadius, box.width / 2, box.height / 2));
      context.clip();
    }
    drawPicture(context, picture, box, element.fit, element.focalPoint);
    context.restore();
  }
  const { data } = context.getImageData(0, 0, width, height);
  // The page is painted all over, so a see-through point means that the browser does not let its pixels be read.
  if (data[3] !== 255 || data[data.length - 1] !== 255) return null;
  const pixels = new Uint8Array(width * height * 3);
  for (let from = 0, to = 0; from < data.length; from += 4) {
    pixels[to++] = data[from];
    pixels[to++] = data[from + 1];
    pixels[to++] = data[from + 2];
  }
  return { width, height, pixels };
}

/** Everything the ground is made of. Text and shapes may change without a new ground. */
function groundKey(policy: Policy, composition: CoverComposition, scope: PolicyCraftWorkspaceScope | null, options: CoverGroundOptions): string {
  const layers = groundPictures(composition, options).map((element) => {
    const { x, y, width, height, rotation, opacity, fit, focalPoint } = element;
    return { source: coverAssetSource(pictureOf(policy, element), scope), x, y, width, height, rotation, opacity, fit, focalPoint, radius: element.type === "image" ? element.cornerRadius : undefined };
  });
  return JSON.stringify([coverAssetSource(composition.background.assetId, scope), composition.background, layers]);
}

/**
 * The background of a cover as it prints: colour, gradient, picture and tint.
 * Null when its picture cannot be read. Shapes are painted by the readability code.
 */
export async function loadCoverGround(policy: Policy, composition: CoverComposition, scope: PolicyCraftWorkspaceScope | null, options: CoverGroundOptions = {}): Promise<CoverGround | null> {
  const key = groundKey(policy, composition, scope, options);
  const known = grounds.get(key);
  if (known) return known;
  const { background } = composition;
  const wanted = groundPictures(composition, options).flatMap((element) => {
    const source = coverAssetSource(pictureOf(policy, element), scope);
    return source ? [{ element, source }] : [];
  });
  const backdropSource = coverAssetSource(background.assetId, scope);
  const [backdrop, ...loaded] = await Promise.all([backdropSource ? loadPicture(backdropSource) : null, ...wanted.map(({ source }) => loadPicture(source))]);
  if ((backdropSource && !backdrop) || loaded.some((picture) => !picture)) return null;
  try {
    const ground = draw(background, backdrop, wanted.map(({ element }, index) => ({ element, picture: loaded[index]! })));
    if (ground) keep(grounds, key, ground, KEPT_GROUNDS);
    return ground;
  } catch {
    // A picture from another site may be shown, but not read.
    return null;
  }
}

/** `loading` until the picture has been read or has turned out unreadable. */
export type CoverGroundState = { ground: CoverGround | null; loading: boolean };
const NO_GROUND: CoverGroundState = { ground: null, loading: false };
const LOADING: CoverGroundState = { ground: null, loading: true };

/** The same for a component. Pass the cover from the undo history, not one being dragged. */
export function useCoverGround(policy: Policy, composition: CoverComposition | null, scope: PolicyCraftWorkspaceScope | null, { layers }: CoverGroundOptions = {}): CoverGroundState {
  const key = React.useMemo(() => composition && groundKey(policy, composition, scope, { layers }), [policy, composition, scope, layers]);
  const [read, setRead] = React.useState<{ key: string; state: CoverGroundState } | null>(null);
  const latest = React.useRef({ policy, composition, scope });
  React.useEffect(() => { latest.current = { policy, composition, scope }; });
  React.useEffect(() => {
    if (!key) return;
    let active = true;
    const { policy, composition, scope } = latest.current;
    if (composition) void loadCoverGround(policy, composition, scope, { layers }).then((ground) => { if (active) setRead({ key, state: { ground, loading: false } }); });
    return () => { active = false; };
  }, [key, layers]);
  return !key ? NO_GROUND : read?.key === key ? read.state : LOADING;
}
