import { coverContrast } from "../cover-gallery/palettes";
import { isDark, mix, onGround, vivid } from "./kit";
import type { CoverTextColours } from "./types";

/** Colours of the lettering effects, shared by the title styles and the looks for other text. */

export const WHITE = "#FFFFFF";
export const NEAR_BLACK = "#14181B";

/** One hue from light to deep: two hues run together turn muddy. */
export function gradientOf({ accent, second, behind }: CoverTextColours, size: number): { from: string; to: string } {
  const dark = isDark(behind);
  let from = onGround(accent, behind, size);
  for (let step = 1; step <= 10; step += 1) {
    const paler = mix(from, WHITE, 0.08);
    if (!dark && coverContrast(paler, behind) < 3.3) break;
    if (dark && step > 8) break;
    from = paler;
  }
  return { from, to: onGround(dark ? mix(accent, second, 0.15) : mix(accent, "#000000", 0.62), behind, size) };
}

/** A highlighter in the cover's second hue, light enough for dark text. */
export function markerOf({ accent, second, behind }: CoverTextColours): string {
  let color = vivid(isDark(behind) ? accent : second, 0.68);
  for (let step = 1; step <= 10 && coverContrast(color, NEAR_BLACK) < 8; step += 1) color = mix(color, WHITE, 0.12);
  return color;
}

/** Between letters and their hard shadow, so the two do not run together. */
const SHADOW_CONTRAST = 2.5;

/** The letters and a shadow in this hue, moved away from each other as little as it takes. */
function apart(letters: string, hue: string, dark: boolean): { color: string; shade: string } {
  let color = letters;
  let shade = "";
  for (let step = 0; step <= 16; step += 1) {
    color = mix(letters, dark ? WHITE : "#000000", step * 0.05);
    shade = mix(vivid(hue, dark ? 0.5 : 0.64), dark ? "#000000" : WHITE, step * 0.04);
    if (coverContrast(color, shade) >= SHADOW_CONTRAST) break;
  }
  return { color, shade };
}

/** Cream letters over a hot shadow on a dark ground, coloured letters over a sunny one on a light ground. */
export function hardShadowOf({ letters, accent, second, behind }: CoverTextColours, size: number): { color: string; shade: string } {
  const dark = isDark(behind);
  let [ink, hue] = dark ? [letters, accent] : [accent, second];
  // On a light ground the deeper of the two makes the letters when they are too close to have it the other way round.
  if (!dark && coverContrast(onGround(ink, behind, size), vivid(hue, 0.64)) < SHADOW_CONTRAST && coverContrast(hue, behind) > coverContrast(ink, behind)) [ink, hue] = [hue, ink];
  return apart(onGround(ink, behind, size), hue, dark);
}
