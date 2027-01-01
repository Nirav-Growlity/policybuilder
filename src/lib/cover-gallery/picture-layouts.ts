import { mixCoverColor, type CoverPalette } from "./palettes";
import type { PictureStack } from "./picture-stack";

/**
 * The twelve designs as layouts for a picture that is a finished page already.
 * Each keeps its type, order, colours and a small sign of its own; the large
 * shapes stay away. The stack is measured first and then set where the picture
 * has room for it.
 */
export type PictureLayoutSpec = {
  id: string;
  align: "left" | "center";
  /** Largest type size of the title, pt, and the widths the text may have, mm. */
  size: number;
  widths: readonly number[];
  /** Where the design has its title, as the middle of the text, mm. The picture may ask for another place. */
  home: { x: number; y: number };
  /** Where the logo or company name goes first. */
  brand: "top" | "bottom" | "below" | "panel";
  brandFont: { font: string; size: number; bold?: boolean };
  /** A plain ground under the text. `caption` runs over the whole width at the top or foot, `side` starts at the page's edge. */
  panel?: { fill: (palette: CoverPalette) => string; kind: "plate" | "caption" | "side"; pad: number; line?: (palette: CoverPalette) => string };
  /** The panel this design gets on a picture that has no quiet place for its text. */
  calm: Pick<NonNullable<PictureLayoutSpec["panel"]>, "kind" | "fill">;
  /** A small ribbon from the top edge of the page. */
  ribbon?: true;
  compose: (stack: PictureStack, size: number) => void;
};

const WIDE = [174, 150, 126, 104, 88] as const;
const paper = (p: CoverPalette) => p.paper;
const deep = (p: CoverPalette) => p.deep;

export const PICTURE_LAYOUTS: readonly PictureLayoutSpec[] = [
  {
    id: "quiet", align: "left", size: 78, widths: WIDE, home: { x: 100, y: 130 }, brand: "top", brandFont: { font: "Source Sans 3", size: 15, bold: true }, ribbon: true, calm: { kind: "side", fill: paper },
    compose(stack, size) {
      stack.title({ font: "Cormorant Garamond", lineHeight: 0.98 }, size, ["brandText", "onDeep"]);
      stack.gap(7);
      stack.details({ font: "Source Sans 3", size: 13.5 });
    },
  },
  {
    id: "swiss", align: "left", size: 54, widths: WIDE, home: { x: 104, y: 200 }, brand: "top", brandFont: { font: "Inter", size: 13, bold: true }, calm: { kind: "caption", fill: paper },
    compose(stack, size) {
      stack.bar(2.6, ["ink", "onDeep"]);
      stack.gap(5);
      stack.details({ font: "Inter", size: 12 });
      stack.gap(8);
      stack.title({ font: "Inter", bold: true, lineHeight: 1.02, letterSpacing: -1 }, size, ["ink", "onDeep"]);
    },
  },
  {
    id: "big-type", align: "left", size: 96, widths: WIDE, home: { x: 104, y: 90 }, brand: "bottom", brandFont: { font: "Archivo", size: 14, bold: true }, calm: { kind: "caption", fill: deep },
    compose(stack, size) {
      stack.title({ font: "Archivo", bold: true, lineHeight: 0.96, letterSpacing: -1.5 }, size, ["brandText", "onDeep"]);
      stack.gap(8);
      stack.details({ font: "Archivo", size: 13, bold: true });
    },
  },
  {
    id: "colour-block", align: "left", size: 62, widths: WIDE, home: { x: 104, y: 110 }, brand: "bottom", brandFont: { font: "Space Grotesk", size: 14, bold: true }, calm: { kind: "side", fill: deep },
    compose(stack, size) {
      stack.squares(9);
      stack.gap(7);
      stack.title({ font: "Space Grotesk", bold: true, lineHeight: 1.02, letterSpacing: -1 }, size, ["ink", "onDeep"]);
      stack.gap(7);
      stack.details({ font: "Space Grotesk", size: 12.5, bold: true });
    },
  },
  {
    id: "framed", align: "center", size: 42, widths: [124, 112, 98], home: { x: 105, y: 130 }, brand: "panel", brandFont: { font: "Libre Caslon Text", size: 14 }, calm: { kind: "plate", fill: paper },
    panel: { kind: "plate", pad: 13, fill: paper, line: (p) => p.brandText },
    compose(stack, size) {
      stack.title({ font: "Libre Caslon Text", lineHeight: 1.14 }, size, ["brandText", "onDeep"]);
      stack.gap(7);
      stack.details({ font: "Libre Caslon Text", size: 12 });
    },
  },
  {
    id: "split", align: "left", size: 54, widths: [164, 142, 120, 100, 84], home: { x: 130, y: 150 }, brand: "top", brandFont: { font: "IBM Plex Sans", size: 14, bold: true }, calm: { kind: "side", fill: paper },
    compose(stack, size) {
      stack.column(3, 9);
      stack.title({ font: "Fraunces", lineHeight: 1.08 }, size, ["ink", "onDeep"]);
      stack.gap(8);
      stack.details({ font: "IBM Plex Sans", size: 12.5 });
    },
  },
  {
    id: "diagonal", align: "left", size: 54, widths: WIDE, home: { x: 104, y: 90 }, brand: "top", brandFont: { font: "Montserrat", size: 13.5, bold: true }, calm: { kind: "caption", fill: deep },
    compose(stack, size) {
      stack.slopes(12);
      stack.gap(7);
      stack.title({ font: "Montserrat", bold: true, lineHeight: 1.06, letterSpacing: -1 }, size, ["ink", "onDeep"]);
      stack.gap(7);
      stack.details({ font: "Montserrat", size: 12 });
    },
  },
  {
    id: "arcs", align: "left", size: 54, widths: WIDE, home: { x: 104, y: 190 }, brand: "top", brandFont: { font: "Poppins", size: 13, bold: true }, calm: { kind: "plate", fill: paper },
    compose(stack, size) {
      stack.circles(9);
      stack.gap(7);
      stack.title({ font: "Poppins", bold: true, lineHeight: 1.08, letterSpacing: -1 }, size, ["brandText", "onDeep"]);
      stack.gap(7);
      stack.details({ font: "Poppins", size: 12 });
    },
  },
  {
    id: "horizon", align: "left", size: 58, widths: WIDE, home: { x: 104, y: 84 }, brand: "top", brandFont: { font: "Source Sans 3", size: 15, bold: true }, calm: { kind: "caption", fill: paper },
    compose(stack, size) {
      stack.title({ font: "Source Serif 4", lineHeight: 1.06 }, size, ["brandText", "onDeep"]);
      stack.gap(8);
      stack.bands();
      stack.gap(7);
      stack.details({ font: "Source Sans 3", size: 13.5 });
    },
  },
  {
    id: "editorial", align: "center", size: 58, widths: [150, 132, 114, 98, 84], home: { x: 105, y: 134 }, brand: "below", brandFont: { font: "Lato", size: 15, bold: true }, calm: { kind: "plate", fill: (p) => p.soft },
    compose(stack, size) {
      stack.rule(26, 1);
      stack.gap(7);
      stack.title({ font: "Playfair Display", italic: true, lineHeight: 1.1 }, size, ["brandText", "onDeep"]);
      stack.gap(7);
      stack.rule(26, 1);
      stack.gap(6);
      stack.details({ font: "Lato", size: 13 });
    },
  },
  {
    id: "dark", align: "left", size: 46, widths: [116, 104, 92], home: { x: 80, y: 190 }, brand: "top", brandFont: { font: "Public Sans", size: 14, bold: true }, calm: { kind: "side", fill: deep },
    panel: { kind: "side", pad: 14, fill: deep },
    compose(stack, size) {
      stack.ring(13, 5);
      stack.gap(8);
      stack.title({ font: "IBM Plex Serif", lineHeight: 1.08 }, size, ["ink", "onDeep"]);
      stack.gap(7);
      stack.details({ font: "Public Sans", size: 12.5 });
    },
  },
  {
    id: "photo", align: "left", size: 42, widths: [174], home: { x: 105, y: 250 }, brand: "panel", brandFont: { font: "Public Sans", size: 13, bold: true }, calm: { kind: "caption", fill: paper },
    panel: { kind: "caption", pad: 13, fill: paper },
    compose(stack, size) {
      stack.title({ font: "Lora", bold: true, lineHeight: 1.1 }, size, ["ink", "onDeep"]);
      stack.gap(7);
      stack.details({ font: "Public Sans", size: 12.5 });
    },
  },
];

/** Colours by role. The first name is for a light ground, the second for a dark one. */
export type Tone = readonly [keyof CoverPalette, keyof CoverPalette];
export const toneOf = (palette: CoverPalette, tone: Tone, dark: boolean): string => palette[tone[dark ? 1 : 0]];
export const quieter = (palette: CoverPalette, dark: boolean): string => dark ? mixCoverColor(palette.onDeep, palette.deep, 0.2) : palette.muted;
