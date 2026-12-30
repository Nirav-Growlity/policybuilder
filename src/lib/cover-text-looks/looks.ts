import { NEAR_BLACK, WHITE, gradientOf, hardShadowOf, markerOf } from "../cover-text-styles/paint";
import { MM, clamp, onFill, onGround, type Face } from "../cover-text-styles/kit";
import type { CoverTextColours } from "../cover-text-styles/types";
import type { CoverTextElement } from "../types";

/**
 * Ways to set one text layer. Dates and names are 9 to 14 pt, so most looks are
 * made for that; the ones that need larger letters say so with `minPt`.
 */

export type CoverTextLookPaint = Pick<CoverTextElement, "color" | "gradient" | "outline" | "hollow" | "offsetShadow" | "highlight">;

export type CoverTextLook = {
  id: string;
  /** What the user sees. */
  name: string;
  /** One line for an AI model: when this look fits. */
  suits: string;
  /** `lineHeight` is for text of several lines. A single line keeps the row it has. */
  face: Face;
  /** Least line height, in em: closer than this, lines or their bands touch. */
  tight: number;
  /** Least size at which it prints well, pt. */
  minPt?: number;
  /** Not for words in capitals, which joined letters make unreadable. */
  joined?: boolean;
  /** Every colour is one that reads on `colours.behind` at this size, pt. */
  paint(colours: CoverTextColours, size: number): CoverTextLookPaint;
};

/** Word was only seen to print gradients, outlines and hard shadows well from here. */
const EFFECT_PT = 24;

const letters = ({ letters: color, behind }: CoverTextColours, size: number): CoverTextLookPaint => ({ color: onGround(color, behind, size) });
const accent = ({ accent: color, behind }: CoverTextColours, size: number): CoverTextLookPaint => ({ color: onGround(color, behind, size) });
const hundredth = (value: number) => Math.round(value * 100) / 100;

export const TEXT_LOOKS: readonly CoverTextLook[] = [
  {
    id: "clean",
    name: "Clean sans",
    suits: "Plain and factual; reads at any size and never competes with the title.",
    face: { font: "Public Sans", lineHeight: 1.35 },
    tight: 1.05,
    paint: letters,
  },
  {
    id: "strong",
    name: "Strong sans",
    suits: "Short facts that must stand out, such as a company name or a date.",
    face: { font: "Archivo", lineHeight: 1.25, bold: true },
    tight: 1.02,
    paint: accent,
  },
  {
    id: "wide",
    name: "Wide capitals",
    suits: "Airy and premium; short lines on minimal pages and quiet artwork.",
    face: { font: "Lato", lineHeight: 1.4, bold: true, caps: true, track: 0.16 },
    tight: 0.95,
    paint: letters,
  },
  {
    id: "condensed",
    name: "Condensed capitals",
    suits: "A poster voice for safety, environment and action themes; also fits long names.",
    face: { font: "Oswald", lineHeight: 1.3, caps: true, track: 0.06 },
    tight: 1.05,
    paint: letters,
  },
  {
    id: "engraved",
    name: "Engraved capitals",
    suits: "Formal and established; governance, ethics and board-level policies.",
    face: { font: "Cinzel", lineHeight: 1.35, bold: true, caps: true, track: 0.06 },
    tight: 1,
    paint: accent,
  },
  {
    id: "serif",
    name: "Quiet serif",
    suits: "Understated book lettering for formal policies.",
    face: { font: "EB Garamond", lineHeight: 1.25 },
    tight: 1.05,
    paint: letters,
  },
  {
    id: "italic",
    name: "Serif italic",
    suits: "An elegant editorial voice for nature artwork and refined brands.",
    face: { font: "Lora", lineHeight: 1.35, italic: true },
    tight: 1.05,
    paint: accent,
  },
  {
    id: "technical",
    name: "Technical mono",
    suits: "Precise, engineering tone for data, IT and quality themes; dates and numbers.",
    face: { font: "JetBrains Mono", lineHeight: 1.4, track: -0.02 },
    tight: 1.05,
    paint: letters,
  },
  {
    id: "marker",
    name: "Marker highlight",
    suits: "Direct and friendly; one or two short lines that may shout a little.",
    face: { font: "Libre Franklin", lineHeight: 1.5, bold: true },
    tight: 1.3,
    paint(colours, size) {
      const color = markerOf(colours);
      return { color: onFill(color, WHITE, NEAR_BLACK), highlight: { color, padding: hundredth(clamp(size * MM * 0.22, 0.6, 2.5)), radius: 0.5 } };
    },
  },
  {
    id: "label",
    name: "Solid label",
    suits: "A crisp tag for short facts; keeps them readable over photos and restless artwork.",
    face: { font: "Space Grotesk", lineHeight: 1.6, bold: true, caps: true, track: 0.08 },
    tight: 1.25,
    paint(colours, size) {
      const color = onGround(colours.accent, colours.behind, 24);
      return { color: onFill(color, WHITE, NEAR_BLACK), highlight: { color, padding: hundredth(clamp(size * MM * 0.36, 0.8, 4)), radius: 0.8 } };
    },
  },
  {
    id: "handwritten",
    name: "Handwritten",
    suits: "An approachable, human note for wellbeing, inclusion and employee-facing policies.",
    face: { font: "Caveat", lineHeight: 1.05, bold: true },
    tight: 0.9,
    minPt: 13,
    paint: letters,
  },
  {
    id: "script",
    name: "Script",
    suits: "A warm signature for a name or a short line, with room around it.",
    face: { font: "Great Vibes", lineHeight: 1.1 },
    tight: 1,
    minPt: 20,
    joined: true,
    paint: accent,
  },
  {
    id: "outline",
    name: "Outline",
    suits: "Bold and modern; large words on a plain, calm background.",
    face: { font: "Archivo", lineHeight: 1.05, bold: true, caps: true, track: 0.01 },
    tight: 0.92,
    minPt: 26,
    paint(colours, size) {
      const color = onGround(colours.letters, colours.behind, size);
      return { color, outline: { color, width: 1.5 }, hollow: true };
    },
  },
  {
    id: "gradient",
    name: "Gradient",
    suits: "A rich magazine headline on flat or softly shaded backgrounds.",
    face: { font: "Abril Fatface", lineHeight: 1.12 },
    tight: 1,
    minPt: EFFECT_PT,
    paint(colours, size) {
      const gradient = gradientOf(colours, size);
      return { color: gradient.from, gradient };
    },
  },
  {
    id: "retro",
    name: "Hard shadow",
    suits: "A playful vintage poster feel for culture, community and awareness themes.",
    face: { font: "Alfa Slab One", lineHeight: 1.15, track: 0.014 },
    tight: 1.02,
    minPt: EFFECT_PT,
    paint(colours, size) {
      const { color, shade } = hardShadowOf(colours, size);
      const depth = hundredth(clamp(size * MM * 0.075, 0.5, 2.4));
      return { color, offsetShadow: { color: shade, x: depth, y: depth } };
    },
  },
];

/** The look for the other text that goes with each title style: quiet, so the title stays the loudest. All of them work at 9 pt. */
export const LOOK_FOR_STYLE: Readonly<Record<string, string>> = {
  "script-capitals": "wide",
  "outline-solid": "strong",
  "gradient-display": "clean",
  marker: "clean",
  "retro-shadow": "strong",
  engraved: "engraved",
  poster: "condensed",
  "italic-caps": "italic",
  tagged: "strong",
  handwritten: "clean",
  "side-title": "condensed",
  technical: "technical",
  classic: "serif",
  panel: "strong",
  "side-bar": "clean",
  wide: "wide",
};
