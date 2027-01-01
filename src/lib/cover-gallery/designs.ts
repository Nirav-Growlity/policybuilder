import { mixCoverColor, type CoverPalette } from "./palettes";
import type { CoverSheet } from "./sheet";

/** Twelve compositions on A4 (210 x 297 mm). Each keeps text 18 mm from the edges where it can. */

export type CoverDesignSpec = {
  id: string;
  name: string;
  ground: (palette: CoverPalette) => string;
  compose: (sheet: CoverSheet, palette: CoverPalette) => void;
};

/** Typography alone, with one ribbon of colour hanging from the top edge. */
const quiet: CoverDesignSpec = {
  id: "quiet",
  name: "Quiet title",
  ground: (p) => p.paper,
  compose(sheet, p) {
    const body = "Source Sans 3";
    sheet.rect("Ribbon", 164, 0, 28, 82, p.brand);
    sheet.owner({ x: 20, y: 20, width: 118, height: 26 }, { font: body, size: 16, bold: true, color: p.ink });
    sheet.title({ font: "Cormorant Garamond", size: 90, color: p.brandText, lineHeight: 0.98, x: 19, width: 172, top: 102, maxHeight: 122 });
    sheet.details({ font: body, size: 14, color: p.ink, x: 20, y: 251, width: 96 });
    sheet.extras({ font: body, size: 11, color: p.muted, align: "right", x: 122, y: 252, width: 70 });
  },
};

/** A heavy head rule, a grid of facts and one large square that runs off the page. */
const swiss: CoverDesignSpec = {
  id: "swiss",
  name: "Swiss grid",
  ground: (p) => p.paper,
  compose(sheet, p) {
    const font = "Inter";
    sheet.rect("Head rule", 18, 18, 174, 3.5, p.ink);
    sheet.owner({ x: 18, y: 28, width: 90, height: 24 }, { font, size: 13, bold: true, color: p.ink });
    sheet.details({ font, size: 12.5, color: p.ink, x: 112, y: 28, width: 82 });
    sheet.rect("Square", 72, 62, 138, 138, p.brand);
    sheet.extras({ font, size: 10, color: p.muted, x: 18, y: 188, width: 52 });
    sheet.title({ font, size: 60, bold: true, color: p.ink, lineHeight: 1.02, letterSpacing: -1, x: 17, width: 170, top: 210, maxHeight: 76 });
  },
};

/** The title is the artwork. */
const bigType: CoverDesignSpec = {
  id: "big-type",
  name: "Big type",
  ground: (p) => p.brand,
  compose(sheet, p) {
    const font = "Archivo";
    sheet.title({ font, size: 96, bold: true, color: p.onBrand, lineHeight: 0.98, letterSpacing: -1.5, x: 14, width: 186, top: 22, maxLines: 4, maxHeight: 186 });
    sheet.rect("Foot panel", 0, 224, 210, 73, p.paper);
    sheet.owner({ x: 16, y: 240, width: 96, height: 30 }, { font, size: 14, bold: true, color: p.ink });
    sheet.details({ font, size: 13, color: p.ink, x: 116, y: 240, width: 82 });
    sheet.extras({ font, size: 10, color: p.muted, x: 16, y: 277, width: 80, columns: [16, 116] });
  },
};

/** Two solid blocks and an open corner, like a painting hung off-centre. */
const blocks: CoverDesignSpec = {
  id: "colour-block",
  name: "Color blocks",
  ground: (p) => p.paper,
  compose(sheet, p) {
    const font = "Space Grotesk";
    sheet.rect("Top block", 0, 0, 210, 190, p.brand, { group: "cover-blocks" });
    sheet.rect("Corner block", 0, 190, 98, 107, p.accent, { group: "cover-blocks" });
    sheet.title({ font, size: 72, bold: true, color: p.onBrand, lineHeight: 1.02, letterSpacing: -1, x: 13, width: 186, bottom: 176, maxHeight: 138 });
    sheet.details({ font, size: 13, bold: true, color: p.onAccent, x: 14, y: 204, width: 80 });
    sheet.owner({ x: 110, y: 204, width: 90, height: 36 }, { font, size: 14, bold: true, color: p.ink, maxLines: 3 });
    sheet.extras({ font, size: 10, color: p.muted, x: 112, y: 270, width: 82 });
  },
};

/** A centred classic inside a mounted frame. */
const framed: CoverDesignSpec = {
  id: "framed",
  name: "Framed classic",
  ground: (p) => p.brand,
  compose(sheet, p) {
    const font = "Libre Caslon Text";
    sheet.rect("Mount", 11, 11, 188, 275, p.paper, { group: "cover-frame" });
    sheet.rect("Frame line", 16, 16, 178, 265, null, { group: "cover-frame", stroke: p.brandText, strokeWidth: 0.75 });
    sheet.owner({ x: 34, y: 34, width: 142, height: 30 }, { font, size: 16, color: p.ink, align: "center" });
    sheet.title({ font, size: 60, color: p.brandText, align: "center", lineHeight: 1.14, x: 26, width: 158, middle: 138, maxHeight: 116 });
    sheet.details({ font, size: 13.5, color: p.ink, align: "center", x: 40, y: 227, width: 130 });
    sheet.extras({ font, size: 10.5, color: p.muted, align: "center", x: 40, y: 254, width: 130 });
  },
};

/** A column of colour beside an open page. */
const split: CoverDesignSpec = {
  id: "split",
  name: "Split page",
  ground: (p) => p.paper,
  compose(sheet, p) {
    const body = "IBM Plex Sans";
    sheet.rect("Column", 0, 0, 82, 297, p.brand, { group: "cover-column" });
    sheet.rect("Column head", 0, 0, 82, 98, p.accent, { group: "cover-column" });
    sheet.details({ font: body, size: 12, color: p.onBrand, x: 11, y: 260, width: 68 });
    sheet.owner({ x: 96, y: 20, width: 96, height: 32 }, { font: body, size: 15, bold: true, color: p.ink });
    sheet.title({ font: "Fraunces", size: 60, color: p.ink, lineHeight: 1.08, x: 94, width: 106, top: 98, maxLines: 4, maxHeight: 140 });
    sheet.extras({ font: body, size: 10.5, color: p.muted, x: 96, y: 262, width: 96 });
  },
};

/** Two sloping planes rise from the foot of the page. */
const diagonal: CoverDesignSpec = {
  id: "diagonal",
  name: "Diagonal",
  ground: (p) => p.paper,
  compose(sheet, p) {
    const font = "Montserrat";
    sheet.shape("Upper slope", "triangle", { x: 0, y: 132, width: 215, height: 165 }, p.accent, { group: "cover-slopes" });
    sheet.shape("Lower slope", "triangle", { x: 0, y: 158, width: 181.1, height: 139 }, p.brand, { group: "cover-slopes" });
    sheet.owner({ x: 18, y: 18, width: 108, height: 28 }, { font, size: 14, bold: true, color: p.ink });
    sheet.title({ font, size: 64, bold: true, color: p.ink, lineHeight: 1.06, letterSpacing: -1, x: 17, width: 178, top: 58, maxHeight: 82 });
    sheet.details({ font, size: 13, color: p.onBrand, x: 16, y: 261, width: 90 });
    sheet.extras({ font, size: 10, color: p.muted, align: "right", x: 134, y: 20, width: 60 });
  },
};

/** Concentric quarter circles from the top corner. */
const arcs: CoverDesignSpec = {
  id: "arcs",
  name: "Arcs",
  ground: (p) => p.paper,
  compose(sheet, p) {
    const font = "Poppins";
    sheet.circle("Outer arc", 210, 0, 141, p.brand, { group: "cover-arcs" });
    sheet.circle("Middle arc", 210, 0, 96, p.accent, { group: "cover-arcs" });
    sheet.circle("Inner arc", 210, 0, 51, p.deep, { group: "cover-arcs" });
    sheet.owner({ x: 18, y: 18, width: 48, height: 40 }, { font, size: 12, bold: true, color: p.ink, maxLines: 4 });
    sheet.title({ font, size: 62, bold: true, color: p.ink, lineHeight: 1.08, letterSpacing: -1, x: 17, width: 180, bottom: 238, maxHeight: 80 });
    sheet.details({ font, size: 12.5, color: p.ink, x: 18, y: 258, width: 96 });
    sheet.extras({ font, size: 10, color: p.muted, align: "right", x: 130, y: 260, width: 64 });
  },
};

/** A low sun over four bands of land, for environmental themes. */
const horizon: CoverDesignSpec = {
  id: "horizon",
  name: "Horizon",
  ground: (p) => p.paper,
  compose(sheet, p) {
    const body = "Source Sans 3";
    // Each band runs under the next, so no seam of paper shows between them.
    sheet.circle("Sun", 144, 160, 40, p.accent, { group: "cover-land" });
    sheet.rect("Far band", 0, 163, 210, 20, mixCoverColor(p.brand, p.paper, 0.68), { group: "cover-land" });
    sheet.rect("Middle band", 0, 181, 210, 28, mixCoverColor(p.brand, p.paper, 0.36), { group: "cover-land" });
    sheet.rect("Near band", 0, 207, 210, 36, p.brand, { group: "cover-land" });
    sheet.rect("Ground", 0, 241, 210, 56, p.deep, { group: "cover-land" });
    sheet.owner({ x: 18, y: 18, width: 120, height: 24 }, { font: body, size: 15, bold: true, color: p.ink });
    sheet.title({ font: "Source Serif 4", size: 66, color: p.brandText, lineHeight: 1.06, x: 16, width: 178, top: 48, maxHeight: 70 });
    sheet.details({ font: body, size: 13.5, color: p.onDeep, x: 18, y: 259, width: 96 });
    sheet.extras({ font: body, size: 11, color: p.onDeep, align: "right", x: 124, y: 260, width: 68 });
  },
};

/** An arched window that holds an italic title. */
const editorial: CoverDesignSpec = {
  id: "editorial",
  name: "Editorial arch",
  ground: (p) => p.soft,
  compose(sheet, p) {
    const body = "Lato";
    sheet.circle("Arch top", 105, 96, 78, p.brand, { group: "cover-arch" });
    sheet.rect("Arch", 27, 96, 156, 120, p.brand, { group: "cover-arch" });
    sheet.title({ font: "Playfair Display", size: 66, italic: true, color: p.onBrand, align: "center", lineHeight: 1.08, x: 33, width: 144, middle: 134, maxHeight: 130 });
    sheet.owner({ x: 30, y: 225, width: 150, height: 26 }, { font: body, size: 16, bold: true, color: p.ink, align: "center", anchor: "middle" });
    sheet.details({ font: body, size: 13, color: p.ink, align: "center", x: 27, y: 261, width: 76, columns: [27, 107] });
    sheet.extras({ font: body, size: 10, color: p.muted, align: "center", x: 27, y: 275, width: 76, columns: [27, 107] });
  },
};

/** A dark page with one very large ring running off the corner. */
const dark: CoverDesignSpec = {
  id: "dark",
  name: "Night ring",
  ground: (p) => p.deep,
  compose(sheet, p) {
    const body = "Public Sans";
    sheet.circle("Ring", 178, 62, 82, null, { stroke: p.accent, strokeWidth: 72 });
    if (sheet.policy.company.companyLogo) {
      // Logos can be any colour, so they get a light plate on the dark page.
      sheet.rect("Logo plate", 16, 16, 66, 32, p.paper, { radius: 2 });
      sheet.owner({ x: 21, y: 20, width: 56, height: 24 }, { font: body, size: 12, color: p.ink, align: "center", anchor: "middle" });
    } else {
      sheet.owner({ x: 18, y: 20, width: 76, height: 36 }, { font: body, size: 14, bold: true, color: p.onDeep, maxLines: 3 });
    }
    sheet.title({ font: "IBM Plex Serif", size: 72, color: p.onDeep, lineHeight: 1.06, x: 16, width: 182, bottom: 236, maxHeight: 88 });
    sheet.details({ font: body, size: 13, color: p.onDeep, x: 18, y: 257, width: 96 });
    sheet.extras({ font: body, size: 10, color: mixCoverColor(p.onDeep, p.deep, 0.25), align: "right", x: 128, y: 258, width: 64 });
  },
};

/**
 * The upper two thirds show the policy's feature image. Without one, a frieze of
 * four square shapes stands on the caption, so the page is composed until the
 * user adds a photo. The shapes are one group, to hide or delete.
 */
const photo: CoverDesignSpec = {
  id: "photo",
  name: "Photo cover",
  ground: (p) => p.soft,
  compose(sheet, p) {
    const body = "Public Sans";
    const foot = 188;
    const tile = 52.5;
    const group = { group: "cover-frieze" };
    const image = sheet.policy.featureImage;
    if (image) {
      sheet.photo(image.dataUrl, image.focalPosition);
    } else {
      sheet.circle("Left quarter", 0, foot, tile, p.brand, group);
      sheet.rect("Square", tile, foot - tile, tile + 0.3, tile + 0.3, p.accent, group);
      sheet.shape("Slope", "triangle", { x: tile * 2, y: foot - tile, width: tile, height: tile + 0.3 }, p.deep, group);
      sheet.circle("Right quarter", 210, foot, tile, p.brand, group);
    }
    sheet.rect("Caption panel", 0, foot, 210, 297 - foot, p.paper);
    sheet.title({ font: "Lora", size: 46, bold: true, color: p.ink, lineHeight: 1.1, x: 17, width: 160, top: 201, maxHeight: 50 });
    sheet.owner({ x: 18, y: 257, width: 90, height: 27 }, { font: body, size: 14, bold: true, color: p.brandText, anchor: "bottom" });
    sheet.details({ font: body, size: 12.5, color: p.ink, align: "right", x: 114, y: 271.5, width: 80 });
  },
};

export const COVER_DESIGNS: readonly CoverDesignSpec[] = [quiet, swiss, bigType, blocks, framed, split, diagonal, arcs, horizon, editorial, dark, photo];
