import { getPolicyDocumentTheme } from "../document-themes";
import type { Policy } from "../types";

/** Colour roles every design draws with. Text pairs are corrected to stay readable. */
export type CoverPalette = {
  id: string;
  name: string;
  /** Light page ground. */
  paper: string;
  /** Main text on paper and soft. */
  ink: string;
  /** Secondary text on paper and soft. */
  muted: string;
  /** Strong block colour, and the text that goes on it. */
  brand: string;
  onBrand: string;
  /** The brand colour as text on paper and soft. */
  brandText: string;
  /** Very dark ground, and the text that goes on it. */
  deep: string;
  onDeep: string;
  /** Second shape colour, and the text that goes on it. */
  accent: string;
  onAccent: string;
  /** Pale tint of the page. */
  soft: string;
};

type Seed = Pick<CoverPalette, "id" | "name" | "paper" | "ink" | "brand" | "deep" | "accent" | "soft">;

const CURATED: readonly Seed[] = [
  { id: "forest", name: "Forest", paper: "#F6F3EA", ink: "#17241D", brand: "#1F5140", deep: "#10281F", accent: "#E0A93F", soft: "#E5E9DA" },
  { id: "harbour", name: "Harbour", paper: "#F5F7F9", ink: "#111C2E", brand: "#1B4272", deep: "#0C1C33", accent: "#63BCCE", soft: "#DFE8F0" },
  { id: "clay", name: "Clay", paper: "#F7F1E8", ink: "#2B1E17", brand: "#A24B2A", deep: "#33201A", accent: "#E8AE5C", soft: "#EDE0CF" },
  { id: "vermilion", name: "Vermilion", paper: "#F7F5F0", ink: "#171514", brand: "#BC3820", deep: "#1C1917", accent: "#F0B49C", soft: "#EDE7DD" },
  { id: "plum", name: "Plum", paper: "#F9F5F6", ink: "#251521", brand: "#5E2249", deep: "#2B1023", accent: "#EBA9B5", soft: "#F0E3E9" },
  { id: "graphite", name: "Graphite and lime", paper: "#FAFAF7", ink: "#121416", brand: "#2A2F33", deep: "#141618", accent: "#C3DA55", soft: "#ECEDE7" },
];

const channels = (hex: string) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));

function luminance(hex: string): number {
  const [red, green, blue] = channels(hex).map((value) => {
    const share = value / 255;
    return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function coverContrast(first: string, second: string): number {
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

/** `amount` of `other` mixed into `color`. */
export function mixCoverColor(color: string, other: string, amount: number): string {
  const to = channels(other);
  return `#${channels(color).map((value, index) => Math.round(value + (to[index] - value) * amount).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

const WHITE = "#FFFFFF";
const BLACK = "#000000";
/** A little above 4.5:1, so rounding in Word or Typst cannot take a pair under it. */
const READABLE = 4.8;

/** The colour itself when it reads on the ground, else the nearest darker or lighter shade that does. */
export function readable(color: string, ground: string, minimum = READABLE): string {
  const toward = coverContrast(BLACK, ground) > coverContrast(WHITE, ground) ? BLACK : WHITE;
  for (let step = 0; step <= 20; step += 1) {
    const candidate = mixCoverColor(color, toward, step / 20);
    if (coverContrast(candidate, ground) >= minimum) return candidate;
  }
  return toward;
}

/** Pale enough to carry dark text and logos of any colour. */
function pale(color: string, minimum: number): string {
  let result = color;
  for (let step = 1; step <= 20 && luminance(result) < minimum; step += 1) result = mixCoverColor(color, WHITE, step / 20);
  return result;
}

function complete(seed: Seed): CoverPalette {
  const paper = pale(seed.paper.toUpperCase(), 0.82);
  const soft = pale(seed.soft.toUpperCase(), 0.72);
  const ink = readable(seed.ink.toUpperCase(), soft, 9);
  // A light brand colour keeps its hue and takes dark text; anything in between is darkened for white text.
  const light = coverContrast(seed.brand, ink) >= READABLE && luminance(seed.brand) > 0.35;
  const brand = light ? seed.brand.toUpperCase() : readable(seed.brand.toUpperCase(), WHITE, 5.2);
  const deep = readable(seed.deep.toUpperCase(), WHITE, 11);
  const accent = seed.accent.toUpperCase();
  const onAccent = coverContrast(paper, accent) > coverContrast(ink, accent) ? paper : ink;
  return {
    id: seed.id,
    name: seed.name,
    paper,
    soft,
    ink,
    muted: readable(mixCoverColor(ink, paper, 0.24), soft, 6),
    brand,
    onBrand: light ? ink : readable(paper, brand),
    brandText: readable(brand, soft),
    deep,
    onDeep: readable(paper, deep),
    accent: coverContrast(onAccent, accent) >= READABLE ? accent : readable(accent, onAccent),
    onAccent,
  };
}

/** The policy's own theme colours first, then the curated sets. */
export function coverPalettes(policy: Policy): CoverPalette[] {
  const theme = getPolicyDocumentTheme(policy).colors;
  return [
    complete({
      id: "theme",
      name: "Theme colors",
      paper: theme.paper,
      ink: theme.ink,
      brand: theme.primary,
      deep: mixCoverColor(theme.primaryDark, BLACK, 0.25),
      accent: theme.accent,
      soft: theme.soft,
    }),
    ...CURATED.map(complete),
  ];
}

export function coverPaletteSwatches(palette: CoverPalette): string[] {
  return [palette.paper, palette.brand, palette.accent, palette.deep];
}
