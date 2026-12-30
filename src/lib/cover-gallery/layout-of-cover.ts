import { COVER_HEIGHT_MM, COVER_WIDTH_MM, coverTextValue } from "../cover-composition";
import { elementBounds, isDark } from "../cover-text-styles/kit";
import { findTitle } from "../cover-text-styles/title";
import type { CoverComposition, CoverElement, CoverShapeElement, CoverTextElement, Policy } from "../types";
import { coverPalettes, type CoverPalette } from "./palettes";
import type { PictureLayoutSpec } from "./picture-layouts";

/** A shape or picture up to this share of the page is an accent. A larger one would fight with the AI picture. */
const ACCENT_SHARE = 0.04;
/** Taller ones are part of a composition that stays behind, mm. */
const ACCENT_HEIGHT = 26;
const PAGE = COVER_WIDTH_MM * COVER_HEIGHT_MM;

const isText = (element: CoverElement): element is CoverTextElement => element.type === "text";
export const isBrand = (element: CoverElement) => (element.type === "logo" && !element.assetId) || (isText(element) && element.content.kind === "binding" && element.content.binding === "companyName");

/** The plain colour the title stands on. */
function groundOf(cover: CoverComposition, title: CoverElement): string {
  const x = title.x + title.width / 2, y = title.y + title.height / 2;
  const under = cover.elements.filter((element): element is CoverShapeElement => element.type === "shape" && element.visible && element.opacity > 0.8 && Boolean(element.fill) && element.width * element.height > PAGE * ACCENT_SHARE)
    .filter((shape) => { const at = elementBounds(shape); return x > at.x && y > at.y && x < at.x + at.width && y < at.y + at.height; });
  return under.sort((a, b) => a.zIndex - b.zIndex).at(-1)?.fill ?? cover.background.color;
}

/**
 * A cover as a layout for a picture: its type, colours, texts and small
 * accents in their order from top to bottom. Its large shapes and pictures
 * stay out. For the template's own cover and for the covers people saved.
 */
export function layoutOfCover(policy: Policy, id: string, cover: CoverComposition, title: CoverTextElement): { spec: PictureLayoutSpec; palette: CoverPalette } {
  const [theme] = coverPalettes(policy);
  const visible = cover.elements.filter((element) => element.visible);
  const titles = new Set<CoverElement>(findTitle(cover).texts);
  const brand = visible.find(isBrand);
  const accents = visible.filter((element) => (element.type === "shape" || element.type === "image" || element.type === "logo") && !isBrand(element) && element.width * element.height <= PAGE * ACCENT_SHARE && elementBounds(element).height <= ACCENT_HEIGHT
    // A small shape belongs to the title or is a sign of its own; what lies under the logo is its plate.
    && !(brand && element.type === "shape" && brand.x >= element.x - 1 && brand.y >= element.y - 1 && brand.x + brand.width <= element.x + element.width + 1 && brand.y + brand.height <= element.y + element.height + 1));
  const small = visible.filter((element) => isText(element) && !titles.has(element) && !isBrand(element));
  // Lines of one group follow each other, also when they stood in two columns.
  const order = (element: CoverElement) => element.groupId && element.type === "text" ? Math.min(...small.filter((other) => other.groupId === element.groupId).map((other) => other.y)) : element.y;
  const rows: CoverElement[][] = [];
  for (const element of [title, ...accents, ...small].sort((a, b) => order(a) - order(b) || (a.groupId ?? "").localeCompare(b.groupId ?? "") || a.y - b.y)) {
    const row = rows.at(-1);
    // Accents that stand next to each other are one sign.
    if (element.type !== "text" && row?.every((other) => other.type !== "text") && element.y < Math.max(...row.map((other) => other.y + other.height))) row.push(element);
    else rows.push([element]);
  }
  const paper = groundOf(cover, title);
  const body = visible.find((element): element is CoverTextElement => isText(element) && !titles.has(element));
  const name = brand && isText(brand) ? brand : body ?? title;
  return {
    palette: {
      ...theme,
      ...(isDark(paper) ? { deep: paper } : { paper }),
      ...(isDark(title.color) ? { brandText: title.color } : { onDeep: title.color }),
    },
    spec: {
      id, calm: { kind: title.align === "center" ? "plate" : "side", fill: () => paper }, align: title.align === "center" ? "center" : "left", size: title.fontSize, widths: [174, 150, 126, 104, 88],
      home: { x: title.align === "center" ? 105 : 104, y: title.y + title.height / 2 }, brand: brand && brand.y > COVER_HEIGHT_MM / 2 ? "bottom" : "top",
      brandFont: { font: name.fontFamily, size: Math.min(18, Math.max(13, name.fontSize)), bold: true },
      compose(stack, size) {
        let last: CoverElement | undefined;
        for (const row of rows) {
          const [first] = row;
          if (last) {
            const together = isText(first) && isText(last) && first !== title && last !== title && first.fontSize === last.fontSize;
            const gap = first.y - last.y - last.height;
            stack.gap(together ? Math.min(6, Math.max(0, gap)) : first === title || last === title ? 7 : Math.min(8, Math.max(3, gap)));
          }
          if (first === title) stack.title({ font: title.fontFamily, bold: title.bold, italic: title.italic, uppercase: title.uppercase, lineHeight: title.lineHeight, letterSpacing: title.letterSpacing }, size, ["brandText", "onDeep"]);
          else if (isText(first)) stack.text(first);
          else stack.sign(row);
          if (!isText(first) || coverTextValue(policy, first)) last = first;
        }
      },
    },
  };
}
