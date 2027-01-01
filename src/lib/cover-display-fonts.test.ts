import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { COVER_FONT_FAMILIES } from "./cover-composition";
import { COVER_DISPLAY_FONT_FACES, COVER_DISPLAY_WORD_SLOTS } from "./cover-display-font-library";
import { measureCoverTextMm } from "./cover-renderer";
import { DOCUMENT_FONT_ALIASES, fontFaceCssFor, SINGLE_WEIGHT_FONT_FAMILIES } from "./document-fonts";
import { embeddedDocumentFonts } from "./docx/document-fonts";
import { typstFontFamily } from "./typst/fonts";
import { FONT_FAMILY_OPTIONS } from "./typography";

const DISPLAY = Object.keys(COVER_DISPLAY_WORD_SLOTS);
const publicFile = (path: string) => join(process.cwd(), "public", path);
const wordFile = (family: string, slot: string) => publicFile(`fonts/word/${family.toLowerCase().replaceAll(" ", "-")}-${slot}.ttf`);

/** Advance width of a string in em, read from a TTF's own cmap (format 4) and hmtx tables. */
function advanceEm(file: string, text: string): number {
  const data = readFileSync(file);
  const table = (tag: string) => {
    for (let index = 0; index < data.readUInt16BE(4); index++) {
      const record = 12 + index * 16;
      if (data.toString("latin1", record, record + 4) === tag) return data.readUInt32BE(record + 8);
    }
    throw new Error(`${file}: no ${tag} table`);
  };
  const cmap = table("cmap");
  const subtable = Array.from({ length: data.readUInt16BE(cmap + 2) }, (_, index) => cmap + data.readUInt32BE(cmap + 8 + index * 8))
    .find((offset) => data.readUInt16BE(offset) === 4)!;
  const segments = data.readUInt16BE(subtable + 6) / 2;
  const glyph = (code: number) => {
    for (let index = 0; index < segments; index++) {
      if (code > data.readUInt16BE(subtable + 14 + index * 2)) continue;
      const start = data.readUInt16BE(subtable + 16 + segments * 2 + index * 2);
      if (code < start) break;
      const delta = data.readUInt16BE(subtable + 16 + segments * 4 + index * 2);
      const rangeAt = subtable + 16 + segments * 6 + index * 2;
      const range = data.readUInt16BE(rangeAt);
      if (!range) return (code + delta) & 0xffff;
      const found = data.readUInt16BE(rangeAt + range + (code - start) * 2);
      return found ? (found + delta) & 0xffff : 0;
    }
    return 0;
  };
  const metrics = data.readUInt16BE(table("hhea") + 34);
  const hmtx = table("hmtx");
  let total = 0;
  for (const character of text) {
    const id = glyph(character.codePointAt(0)!);
    assert.ok(id, `${file}: no glyph for ${character}`);
    total += data.readUInt16BE(hmtx + Math.min(id, metrics - 1) * 4);
  }
  return total / data.readUInt16BE(table("head") + 18);
}

test("every cover font resolves to real files for the browser, Typst and Word", async () => {
  for (const family of COVER_FONT_FAMILIES) {
    const urls = [...fontFaceCssFor([family]).matchAll(/url\("\/([^"]+)"\)/g)].map((match) => match[1]);
    assert.ok(urls.length, `${family}: no browser face`);
    for (const url of urls) assert.ok(existsSync(publicFile(url)), `${family}: ${url}`);
    const expected = DOCUMENT_FONT_ALIASES[family] ?? family;
    assert.equal(typstFontFamily(family, "missing"), expected, `${family}: Typst falls back`);
    // Office families are not embedded: Word has its own.
    assert.equal((await embeddedDocumentFonts([family])).length, DOCUMENT_FONT_ALIASES[family] ? 0 : 1, `${family}: Word embedding`);
  }
});

test("each display family has every face it declares, and single-weight ones have no bold", () => {
  assert.equal(DISPLAY.length, 9);
  for (const family of DISPLAY) {
    assert.ok(COVER_FONT_FAMILIES.includes(family), family);
    assert.equal(typstFontFamily(family, "missing"), family);
    for (const slot of COVER_DISPLAY_WORD_SLOTS[family]) assert.ok(existsSync(wordFile(family, slot)), `${family} ${slot}`);
    const single = !COVER_DISPLAY_WORD_SLOTS[family].includes("bold");
    assert.equal(SINGLE_WEIGHT_FONT_FAMILIES.includes(family), single, family);
    assert.equal(COVER_DISPLAY_FONT_FACES[family].includes("font-weight:700"), !single, family);
  }
});

test("measured widths of the display fonts match their real advance widths", () => {
  const title = "Environmental Policy 0123 é ñ";
  const size = 60;
  for (const family of DISPLAY) {
    for (const bold of SINGLE_WEIGHT_FONT_FAMILIES.includes(family) ? [false] : [false, true]) {
      const real = advanceEm(wordFile(family, bold ? "bold" : "regular"), title) * size * 25.4 / 72;
      const measured = measureCoverTextMm(title, { fontFamily: family, bold, italic: false }, size);
      assert.ok(Math.abs(measured / real - 1) < 0.01, `${family}${bold ? " bold" : ""}: ${measured} against ${real}`);
    }
  }
  // Great Vibes has the widest capitals of all; the metrics table has to be able to say them.
  const wide = "HMWÆŒ";
  const real = advanceEm(wordFile("Great Vibes", "regular"), wide) * size * 25.4 / 72;
  assert.ok(Math.abs(measureCoverTextMm(wide, { fontFamily: "Great Vibes", bold: false, italic: false }, size) / real - 1) < 0.01);
});

test("display fonts are offered for covers only", () => {
  for (const family of DISPLAY) assert.ok(!(FONT_FAMILY_OPTIONS as readonly string[]).includes(family), family);
});
