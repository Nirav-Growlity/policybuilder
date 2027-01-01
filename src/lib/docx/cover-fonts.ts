import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { coverLetterMetrics } from "../cover-renderer";
import { entryOf } from "../plain-text";
import type { CoverTextElement } from "../types";
import { TYPST_FONT_FAMILIES, TYPST_OPTICAL_SIZES } from "../typst/typst-font-set";
import { obfuscateFont } from "./document-fonts";

const FONT_RELATIONSHIP = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/font";

/** `name` is what the run asks for, `family` the font it is a cut of. */
export type CoverWordFont = { name: string; family: string; regular: string; bold: string };

/**
 * The faces that draw this cover text in Word as the browser and Typst do: at
 * the same weight, and at the optical size of the title. Undefined when the
 * family's normal Word faces already match.
 */
export function coverWordFont(family: string, bold: boolean, italic: boolean, fontSizePt: number): CoverWordFont | undefined {
  if (italic) return undefined;
  const slug = family.toLowerCase().replaceAll(" ", "-");
  const sizes = entryOf(TYPST_OPTICAL_SIZES, family)?.["700"];
  if (sizes) {
    const pixels = fontSizePt * 4 / 3;
    const size = sizes.reduce((best, candidate) => Math.abs(candidate - pixels) < Math.abs(best - pixels) ? candidate : best);
    return { name: `${family} Opsz ${size}`, family, regular: `${slug}-opsz-${size}-400.ttf`, bold: `${slug}-opsz-${size}-700.ttf` };
  }
  // These families draw bold at 700 in the PDF. The Word faces of the body draw it at 600 (scripts/build-cover-word-fonts.py).
  if (!bold || !TYPST_FONT_FAMILIES.includes(family)) return undefined;
  return { name: `${family} Cover`, family, regular: `cover-word/${slug}-regular.ttf`, bold: `cover-word/${slug}-bold.ttf` };
}

/** These two come from the user's Office, where they are taller or shorter than the faces the browser draws. */
const OFFICE_LINES: Readonly<Record<string, readonly [ascent: number, descent: number]>> = { Cambria: [0.9502, 0.2222], Georgia: [0.917, 0.2192] };

/** `alpha` is how see-through a colour is, in thousandths of a percent. */
const w14Color = (hex: string, alpha: number) => alpha ? `<w14:srgbClr w14:val="${hex}"><w14:alpha w14:val="${alpha}"/></w14:srgbClr>` : `<w14:srgbClr w14:val="${hex}"/>`;
const EMU_PER_POINT = 12_700;
const EMU_PER_MM = 36_000;
const GRADIENT_STEPS = 8;

/**
 * The gradient of one printed line. Word runs it from the font's ascent to its
 * descent, where the other outputs run it over the capitals, so the stops are
 * moved. Word also mixes colours differently, which steps in between hide.
 */
function wordGradient({ from, to }: { from: string; to: string }, fontFamily: string, alpha: number): string {
  const { ascent: cssAscent, descent: cssDescent, capital } = coverLetterMetrics(fontFamily);
  const [ascent, descent] = entryOf(OFFICE_LINES, fontFamily) ?? [cssAscent, cssDescent];
  const start = Math.max(0, ascent - capital) / (ascent + descent);
  const end = ascent / (ascent + descent);
  const channel = (hex: string, index: number) => parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16);
  const stops = Array.from({ length: GRADIENT_STEPS + 1 }, (_, step) => {
    const share = step / GRADIENT_STEPS;
    const mixed = [0, 1, 2].map((index) => Math.round(channel(from, index) + (channel(to, index) - channel(from, index)) * share).toString(16).padStart(2, "0")).join("").toUpperCase();
    return `<w14:gs w14:pos="${Math.round((start + (end - start) * share) * 100_000)}">${w14Color(mixed, alpha)}</w14:gs>`;
  });
  return `<w14:textFill><w14:gradFill><w14:gsLst>${stops.join("")}</w14:gsLst><w14:lin w14:ang="5400000" w14:scaled="0"/></w14:gradFill></w14:textFill>`;
}

type Lettering = ReturnType<typeof import("../cover-composition").getCoverTextPresentation>;

// Chosen by eye in Word against the preview: its blur is denser than the one of a browser.
const SOFT_SHADOW = { blur: 39_000, opacity: 0.8 };
const SOFT_GLOW = { radius: 49_000, opacity: 0.1 };

/**
 * Word draws the sizes of a text effect larger as the letters get larger: at 12
 * points a shadow lands at 28% of the distance it was given, at 96 points at
 * 122%. Measured in Word from 6 to 96 points, the same in every font.
 */
const wordEffectScale = (fontSizePt: number) => 0.05 * fontSizePt ** 0.7;

/** The effects of an authored text as Word run properties, in the order Word wants them. `fontFamily` is the font of the run. */
export function coverWordEffects(presentation: Lettering, element: Pick<CoverTextElement, "opacity">, fontFamily: string): string {
  const { color, gradient, outline, hollow, offsetShadow, textShadow } = presentation;
  const seen = (opacity: number) => Math.round((1 - opacity * element.opacity) * 100_000);
  const alpha = seen(1);
  const hex = (value: string) => value.slice(1).toUpperCase();
  const drawn = (emu: number) => Math.round(emu / wordEffectScale(presentation.fontSize));
  const shadow = (x: number, y: number, blur: number, paint: string) => `<w14:shadow w14:blurRad="${drawn(blur)}" w14:dist="${drawn(Math.hypot(x, y) * EMU_PER_MM)}" w14:dir="${Math.round(((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360 * 60_000)}" w14:sx="100000" w14:sy="100000" w14:kx="0" w14:ky="0" w14:algn="tl">${paint}</w14:shadow>`;
  return [
    offsetShadow ? shadow(offsetShadow.x, offsetShadow.y, 0, w14Color(hex(offsetShadow.color), alpha)) : "",
    // Close to the two soft shadows of the preview: a wide faint one and a tight dark one.
    textShadow ? `<w14:glow w14:rad="${drawn(SOFT_GLOW.radius)}">${w14Color("000000", seen(SOFT_GLOW.opacity))}</w14:glow>${shadow(0, 25.4 / 96, SOFT_SHADOW.blur, w14Color("000000", seen(SOFT_SHADOW.opacity)))}` : "",
    outline ? `<w14:textOutline w14:w="${Math.round(outline.width * EMU_PER_POINT)}" w14:cap="flat" w14:cmpd="sng" w14:algn="ctr"><w14:solidFill>${w14Color(hex(outline.color), alpha)}</w14:solidFill><w14:prstDash w14:val="solid"/><w14:miter w14:lim="400000"/></w14:textOutline>` : "",
    hollow ? "<w14:textFill><w14:noFill/></w14:textFill>"
      : gradient ? wordGradient(gradient, fontFamily, alpha)
      // Word ignores the opacity of a text box, so the letters themselves are made see-through.
      : alpha ? `<w14:textFill><w14:solidFill>${w14Color(hex(color), alpha)}</w14:solidFill></w14:textFill>` : "",
    // Joined letters such as "fi" and the shapes a script font picks by their neighbours. CSS also drops them when the letters are spaced.
    presentation.letterSpacing ? "" : '<w14:ligatures w14:val="standard"/><w14:cntxtAlts/>',
  ].join("");
}

/** Embeds the faces cover text was given by `coverWordFont`, both weights so Word's bold button works. */
export async function embedCoverFonts(docx: Buffer, fonts: CoverWordFont[]): Promise<Buffer> {
  const wanted = [...new Map(fonts.map((font) => [font.name, font])).values()];
  if (!wanted.length) return docx;
  const zip = await JSZip.loadAsync(docx);
  const read = (file: string) => zip.file(file)!.async("string");
  let table = await read("word/fontTable.xml");
  let rels = await read("word/_rels/fontTable.xml.rels");
  const entries: string[] = [];
  const relationships: string[] = [];
  for (const [index, font] of wanted.entries()) {
    const embeds = await Promise.all((["regular", "bold"] as const).map(async (slot) => {
      const key = randomUUID().toUpperCase();
      const id = `rIdCover${index}${slot}`;
      const target = `fonts/cover${index}-${slot}.odttf`;
      zip.file(`word/${target}`, obfuscateFont(await readFile(path.join(process.cwd(), "public/fonts/typst", font[slot])), key));
      relationships.push(`<Relationship Id="${id}" Type="${FONT_RELATIONSHIP}" Target="${target}"/>`);
      return `<w:embed${slot === "bold" ? "Bold" : "Regular"} r:id="${id}" w:fontKey="{${key}}"/>`;
    }));
    // A program that ignores embedded fonts looks for the alternative name.
    entries.push(`<w:font w:name="${font.name}"><w:altName w:val="${font.family}"/>${embeds.join("")}</w:font>`);
  }
  // Both files are a single empty tag when the body embeds nothing.
  const append = (xml: string, tag: string, content: string) => xml.includes(`</${tag}>`) ? xml.replace(`</${tag}>`, `${content}</${tag}>`) : xml.replace(new RegExp(`(<${tag}\\b[^>]*?)/>`), `$1>${content}</${tag}>`);
  table = append(table, "w:fonts", entries.join(""));
  rels = append(rels, "Relationships", relationships.join(""));
  zip.file("word/fontTable.xml", table);
  zip.file("word/_rels/fontTable.xml.rels", rels);
  const types = await read("[Content_Types].xml");
  if (!/Extension="odttf"/i.test(types)) zip.file("[Content_Types].xml", types.replace(/(<Types[^>]*>)/, '$1<Default Extension="odttf" ContentType="application/vnd.openxmlformats-officedocument.obfuscatedFont"/>'));
  // Without this flag Word drops the embedded faces the first time the user saves.
  const settings = await read("word/settings.xml");
  if (!settings.includes("<w:embedTrueTypeFonts")) {
    zip.file("word/settings.xml", settings.includes("<w:displayBackgroundShape/>")
      ? settings.replace("<w:displayBackgroundShape/>", "<w:displayBackgroundShape/><w:embedTrueTypeFonts/>")
      : settings.replace(/(<w:settings[^>]*>)/, "$1<w:embedTrueTypeFonts/>"));
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
