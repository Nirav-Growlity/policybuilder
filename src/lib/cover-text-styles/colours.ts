import { coverContrast, coverPalettes, mixCoverColor, readable } from "../cover-gallery/palettes";
import { coverGradientLine } from "../cover-renderer";
import type { CoverComposition, CoverElement, CoverShapeElement, CoverTextElement, Policy } from "../types";
import { isDark } from "./kit";
import { isTitleLayer } from "./title";
import type { CoverTextBox, CoverTextColours } from "./types";

/**
 * A cover's own colours for its title. Only what a text style never changes is
 * read: the ground, the other layers and the policy's theme. So one style after
 * another starts from the same colours.
 */

const channels = (hex: string) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
const chroma = (hex: string) => Math.max(...channels(hex)) - Math.min(...channels(hex));
const distance = (a: string, b: string) => Math.hypot(...channels(a).map((value, index) => value - channels(b)[index]));

const PICTURE_DARK = "#1B2024";
const PICTURE_LIGHT = "#F4F2EC";

function covers(element: CoverElement, x: number, y: number): boolean {
  if (x < element.x || x > element.x + element.width || y < element.y || y > element.y + element.height) return false;
  if (element.type !== "shape") return true;
  const u = (x - element.x) / element.width;
  const v = (y - element.y) / element.height;
  if (element.shape === "ellipse") return (u - 0.5) ** 2 + (v - 0.5) ** 2 <= 0.25;
  return element.shape === "triangle" ? v >= u : true;
}

const fillOf = (shape: CoverShapeElement) => shape.gradient ? mixCoverColor(shape.gradient.from, shape.gradient.to, 0.5) : shape.fill;

/** Light lettering means the picture is dark where it stands, and the other way round. */
function pictureUnder(texts: readonly CoverTextElement[]): string {
  const light = texts.filter((text) => !isDark(text.color)).length;
  return light * 2 > texts.length ? PICTURE_DARK : PICTURE_LIGHT;
}

/** The other text on the cover's picture that says something about it. Text on a band or a shape does not. */
function cluesOn({ elements }: CoverComposition): CoverTextElement[] {
  const others = elements.filter((element): element is CoverTextElement => element.type === "text" && element.visible && !isTitleLayer(element) && !element.highlight);
  const open = others.filter((text) => !elements.some((element) => element.type === "shape" && element.visible && fillOf(element) && covers(element, text.x + text.width / 2, text.y + text.height / 2)));
  return open.length ? open : others.length ? others : elements.filter((element): element is CoverTextElement => element.type === "text" && isTitleLayer(element) && !element.highlight);
}

/** The page's own colour at a point. For a picture, whose pixels are unknown, an estimate. */
function pageColour({ background }: CoverComposition, x: number, y: number, picture: () => string): string {
  let color = background.color;
  if (background.gradient) {
    const line = coverGradientLine(background.gradient, 210, 297);
    const dx = line.x2 - line.x1;
    const dy = line.y2 - line.y1;
    const along = Math.min(1, Math.max(0, ((x - line.x1) * dx + (y - line.y1) * dy) / (dx * dx + dy * dy || 1)));
    color = mixCoverColor(background.gradient.from, background.gradient.to, along);
  }
  const overlay = background.overlay;
  // A one-sided tint is full at its edge and gone 70% of the way across.
  const share = !overlay ? 0 : overlay.from === "full" ? 1 : Math.max(0, 1 - (overlay.from === "top" ? y : 297 - y) / (297 * 0.7));
  const tint = overlay ? overlay.opacity * share : 0;
  if (background.assetId) {
    color = picture();
    // A strong tint settles it whatever the picture shows.
    if (overlay && tint >= 0.55) color = "#808080";
  }
  return overlay && tint ? mixCoverColor(color, overlay.color, tint) : color.toUpperCase();
}

/** The colour under the middle of the title. */
function behindTitle(composition: CoverComposition, box: CoverTextBox): string {
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const solid = composition.elements.filter((element): element is CoverShapeElement => element.type === "shape" && element.shape !== "line" && element.visible && !isTitleLayer(element) && covers(element, x, y) && element.opacity >= 0.6 && Boolean(fillOf(element))).at(-1);
  return solid ? fillOf(solid)!.toUpperCase() : pageColour(composition, x, y, () => pictureUnder(cluesOn(composition)));
}

/**
 * The colour under the middle of any other text: the highest solid shape or
 * picture under it, else the page. On a picture the text's own tone tells
 * whether it is dark there, unless the text has a band to stand on.
 */
export function behindText(composition: CoverComposition, text: CoverTextElement, box: CoverTextBox): string {
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const picture = () => pictureUnder(text.highlight ? cluesOn(composition) : [text]);
  const below = composition.elements.slice(0, composition.elements.indexOf(text)).findLast((element) => element.visible && element.opacity >= 0.6 && covers(element, x, y)
    && (element.type === "image" || (element.type === "shape" && element.shape !== "line" && Boolean(fillOf(element)))));
  if (below?.type === "shape") return fillOf(below)!.toUpperCase();
  return below ? picture() : pageColour(composition, x, y, picture);
}

export function deriveColours(policy: Policy, composition: CoverComposition, box: CoverTextBox, known?: string): CoverTextColours {
  const behind = (known ?? behindTitle(composition, box)).toUpperCase();
  const palette = coverPalettes(policy)[0];
  const dark = isDark(behind);
  const visible = composition.elements.filter((element) => element.visible && !isTitleLayer(element));

  const own = visible.filter((element): element is CoverTextElement => element.type === "text").map((element) => element.color);
  const ink = dark ? palette.paper : palette.ink;
  const letters = own.find((color) => coverContrast(color, behind) >= 8) ?? readable(ink, behind, 8);

  // The cover's shapes, the largest first, then the theme.
  const shapes = visible.filter((element): element is CoverShapeElement => element.type === "shape")
    .sort((a, b) => b.width * b.height - a.width * a.height)
    .flatMap((shape) => fillOf(shape) ?? shape.stroke ?? []);
  const theme = dark
    ? [palette.accent, mixCoverColor(palette.brand, "#FFFFFF", 0.6), mixCoverColor(palette.accent, "#FFFFFF", 0.45)]
    : [palette.brandText, palette.brand, palette.accent];
  const usable = [...shapes, ...theme].filter((color) => chroma(color) >= 36);
  const accent = usable.find((color) => coverContrast(color, behind) >= 3) ?? readable(theme[0], behind, 3.2);
  const spare = [...shapes, ...theme].find((color) => chroma(color) >= 36 && distance(color, accent) >= 80 && coverContrast(color, behind) >= (dark ? 4 : 1.5));
  const second = readable(spare ?? mixCoverColor(accent, letters, 0.55), behind, 3.2);
  return { letters: letters.toUpperCase(), accent: readable(accent, behind, 3.2), second, behind };
}
