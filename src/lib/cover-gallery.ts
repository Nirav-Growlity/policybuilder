import { COVER_DESIGNS } from "./cover-gallery/designs";
import { coverPalettes, coverPaletteSwatches } from "./cover-gallery/palettes";
import { CoverSheet } from "./cover-gallery/sheet";
import type { CoverComposition, Policy } from "./types";

export type CoverGalleryDesign = {
  id: string;
  name: string;
  palettes: { id: string; name: string; swatches: string[] }[];
  build(paletteId?: string): CoverComposition;
};

/** Ready-made covers for this policy. The first palette is the policy's theme colours. */
export function coverGallery(policy: Policy): CoverGalleryDesign[] {
  const palettes = coverPalettes(policy);
  return COVER_DESIGNS.map((design) => ({
    id: design.id,
    name: design.name,
    palettes: palettes.map((palette) => ({ id: palette.id, name: palette.name, swatches: coverPaletteSwatches(palette) })),
    build(paletteId) {
      const palette = palettes.find((item) => item.id === paletteId) ?? palettes[0];
      const sheet = new CoverSheet(policy, `design:${design.id}`, design.ground(palette));
      design.compose(sheet, palette);
      return sheet.composition();
    },
  }));
}
