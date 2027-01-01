// Which cover fonts show seams inside their letters when outlined, in the web,
// Typst and Word files. Decides COVER_OUTLINE_FONT_FAMILIES in lib/cover-composition.ts:
// a seam in a rare letter such as Ø is fine, one in A or R is not. Rows for a weight
// or slant the font has no file for show the browser's fake one.
// From src/: node --import tsx scripts/check-cover-font-contours.ts
import { readFileSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import { chromium } from "playwright-core";
import { COVER_FONT_FAMILIES } from "../lib/cover-composition";
import { DOCUMENT_FONT_ALIASES, fontFaceCssFor } from "../lib/document-fonts";

const GLYPHS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789&ÁÅÇÉÑÖØÜßáåçéñöøüŁłŞşŻżČčŐő"];
const slug = (family: string) => family.toLowerCase().replaceAll(" ", "-");
type Face = { family: string; set: string; css: string; font: string };
const faces: Face[] = [];

async function main() {
for (const family of COVER_FONT_FAMILIES) {
  const real = DOCUMENT_FONT_ALIASES[family] ?? family;
  for (const [weight, style] of [[400, "normal"], [700, "normal"], [400, "italic"], [700, "italic"]] as const) faces.push({ family, set: `web ${weight} ${style}`, css: "", font: `${style} ${weight} 100px "${real}"` });
  for (const dir of ["word", "typst"]) for (const file of readdirSync(`public/fonts/${dir}`)) {
    if (!new RegExp(`^${slug(real)}-(regular|bold|italic|bold-italic|opsz-(48|60|96)-(400|700)|(400|700)i?)\\.ttf$`).test(file)) continue;
    const name = `${dir}-${basename(file, ".ttf")}`.replaceAll(".", "_");
    faces.push({ family, set: `${dir} ${file}`, css: `@font-face{font-family:'${name}';src:url("/fonts/${dir}/${file}")}`, font: `100px "${name}"` });
  }
}
const browser = await chromium.launch({ channel: "msedge", headless: true });
const parts = 6;
const css = fontFaceCssFor(COVER_FONT_FAMILIES.map((family) => DOCUMENT_FONT_ALIASES[family] ?? family)) + faces.map((face) => face.css).join("");
const results = (await Promise.all(Array.from({ length: parts }, async (_, part) => {
  const page = await browser.newPage();
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: `<style>${css}</style>` });
    try { return route.fulfill({ body: readFileSync(`public${decodeURIComponent(path)}`) }); } catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto("http://fonts.invalid/");
  // tsx adds __name to functions it sends along.
  await page.evaluate("window.__name = (value) => value");
  return page.evaluate(async ({ mine, glyphs }) => {
    const size = 200;
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const out: { family: string; set: string; bad: string }[] = [];
    for (const face of mine) {
      const loaded = await document.fonts.load(face.font, "Aé");
      if (!loaded.length) { out.push({ family: face.family, set: face.set, bad: "NOT LOADED" }); continue; }
      let bad = "";
      for (const glyph of glyphs) {
        ctx.font = face.font; ctx.lineJoin = "miter"; ctx.lineWidth = 2;
        ctx.clearRect(0, 0, size, size); ctx.fillText(glyph, 40, 140);
        const fill = ctx.getImageData(0, 0, size, size).data;
        ctx.clearRect(0, 0, size, size); ctx.strokeText(glyph, 40, 140);
        const stroke = ctx.getImageData(0, 0, size, size).data;
        let inside = 0;
        for (let y = 6; y < size - 6; y += 1) for (let x = 6; x < size - 6; x += 1) {
          const at = (y * size + x) * 4 + 3;
          if (stroke[at] < 160) continue;
          let deep = true;
          for (let ring = 0; ring < 16 && deep; ring += 1) {
            const angle = ring * Math.PI / 8;
            if (fill[((y + Math.round(Math.sin(angle) * 3.5)) * size + x + Math.round(Math.cos(angle) * 3.5)) * 4 + 3] < 250) deep = false;
          }
          if (deep) inside += 1;
        }
        if (inside > 6) bad += glyph;
      }
      out.push({ family: face.family, set: face.set, bad });
    }
    return out;
  }, { mine: faces.filter((_, index) => index % parts === part), glyphs: GLYPHS });
}))).flat();
await browser.close();
for (const family of COVER_FONT_FAMILIES) {
  const rows = results.filter((row) => row.family === family);
  const bad = rows.filter((row) => row.bad);
  console.log(family.padEnd(24), rows.length, "faces", bad.length ? bad.map((row) => `${row.set}: ${row.bad.slice(0, 24)}`).join(" | ") : "CLEAN");
}
}

void main();
