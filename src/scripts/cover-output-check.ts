// Renders page one of several covers through every output path and saves one
// strip per case: browser preview | Chromium PDF | Typst PDF | Typst PDF in pdf.js | Word.
// pdf.js is the app's own PDF viewer (and Firefox's). Where it draws the page unlike the
// other reader the line says "viewer differs", with the worst place on the page in mm.
// From src/: node --import tsx scripts/cover-output-check.ts <out-dir> [case-prefix] [--word] [--viewer] [--part=1/3]
// --viewer only draws the Typst PDF in both readers, --part=1/3 takes every third case.
// The ready-made designs (prefix "design") and the text styles (prefix "style") only run when asked for.
// The prefix may also be a .json file with cases of its own: [{ name, policy }].
// Word needs Microsoft Word installed. Fonts come from the dev server on port 3000.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildSync } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { PolicyCoverPreview } from "../components/policy/policy-preview";
import { generateDocx } from "../lib/docx/generate";
import { generatePreviewPdf } from "../lib/pdf/print-document";
import { renderPolicyTypstPdf } from "../lib/typst/policy/render";
import type { Policy } from "../lib/types";
import { coverOutputCases } from "./cover-output-cases";

const base = process.env.POLICYCRAFT_UI_URL || "http://localhost:3000";
const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const out = resolve(args[0] || "../.scratch/cover-editor/outputs");
const withWord = process.argv.includes("--word");
const viewerOnly = process.argv.includes("--viewer");
const [part, parts] = (process.argv.find((arg) => arg.startsWith("--part="))?.slice(7) ?? "1/1").split("/").map(Number);
const PAGE = { width: 595, height: 842 };
mkdirSync(out, { recursive: true });

async function main() {
const all: { name: string; policy: Policy }[] = args[1]?.endsWith(".json")
  ? JSON.parse(readFileSync(args[1], "utf8"))
  : (await coverOutputCases(args[1])).filter((item) => !args[1] || item.name.startsWith(args[1]));
const cases = all.filter((_, index) => index % parts === part - 1);
const browser = await chromium.launch({ channel: "msedge", headless: true });

// The static markup below runs no handlers, so the page is given the preview's own logo cropping.
const logoArtwork = buildSync({ entryPoints: ["lib/logo-artwork.ts"], bundle: true, write: false, format: "iife", globalName: "logoArtwork" }).outputFiles[0].text;

async function preview(policy: Policy): Promise<Buffer> {
  const page = await browser.newPage({ viewport: { width: 794, height: 1123 } });
  await page.route(`${base}/__cover`, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: `<html><body style="margin:0"><div style="width:794px;height:1123px">${renderToStaticMarkup(React.createElement(PolicyCoverPreview, { policy }))}</div></body></html>` }));
  await page.goto(`${base}/__cover`);
  await page.evaluate(`${logoArtwork}; Promise.all([document.fonts.ready, ...[...document.querySelectorAll("img[data-trim-logo]")].map((image) => logoArtwork.trimLogoImage(image, image.getAttribute("src")))]).then(() => undefined)`);
  await page.waitForTimeout(700);
  const png = await page.screenshot();
  await page.close();
  return png;
}

/** First page of a PDF as PNG, through PyMuPDF. */
function firstPage(pdf: string): Buffer {
  const png = pdf.replace(/\.pdf$/, ".png");
  execFileSync("python", ["-W", "ignore", "-c", "import sys,pymupdf; pymupdf.open(sys.argv[1])[0].get_pixmap(dpi=144).save(sys.argv[2])", pdf, png]);
  return readFileSync(png);
}

/** First page of a PDF as PNG, through pdf.js in the browser, as the builder shows it. */
async function viewer(pdf: string): Promise<Buffer> {
  const page = await browser.newPage({ viewport: { width: 1190, height: 1684 } });
  const files: Record<string, { path: string; contentType: string }> = {
    "": { path: "", contentType: "text/html" },
    "pdf.mjs": { path: "node_modules/pdfjs-dist/build/pdf.mjs", contentType: "text/javascript" },
    "pdf.worker.mjs": { path: "node_modules/pdfjs-dist/build/pdf.worker.mjs", contentType: "text/javascript" },
    "file.pdf": { path: pdf, contentType: "application/pdf" },
  };
  await page.route(`${base}/__viewer/**`, (route) => {
    const file = files[new URL(route.request().url()).pathname.replace("/__viewer/", "")];
    return route.fulfill({ contentType: file.contentType, body: file.path ? readFileSync(file.path) : `<body style="margin:0"><canvas style="display:block"></canvas></body>` });
  });
  await page.goto(`${base}/__viewer/`);
  await page.evaluate(`(async () => {
    const pdfjs = await import("/__viewer/pdf.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = "/__viewer/pdf.worker.mjs";
    const page = await (await pdfjs.getDocument("/__viewer/file.pdf").promise).getPage(1);
    const viewport = page.getViewport({ scale: 1190 / page.getViewport({ scale: 1 }).width });
    const canvas = document.querySelector("canvas");
    canvas.width = 1190; canvas.height = 1684;
    await page.render({ canvas, viewport }).promise;
  })()`);
  const png = await page.screenshot();
  await page.close();
  return png;
}

/** The largest difference between two pictures of one page, over squares of 3.5 mm: 0 is the same, 255 is black against white. */
async function difference(left: Buffer, right: Buffer) {
  const [one, other] = await Promise.all([left, right].map((image) => sharp(image).flatten({ background: "#ffffff" }).resize({ width: 60, height: 85, fit: "fill" }).removeAlpha().raw().toBuffer()));
  let worst = { by: 0, x: 0, y: 0 };
  for (let index = 0; index < one.length; index += 1) {
    const by = Math.abs(one[index] - other[index]);
    if (by > worst.by) worst = { by, x: Math.round((Math.floor(index / 3) % 60) * 3.5), y: Math.round(Math.floor(index / 180) * 3.5) };
  }
  return worst;
}

const wordJobs: string[] = [];
const rows: { name: string; images: Record<string, Buffer | string> }[] = [];
for (const item of cases) {
  // Declared up front so the panels keep this order whichever finishes first.
  const images: Record<string, Buffer | string> = { ...(viewerOnly ? {} : { preview: "", chromium: "" }), typst: "", viewer: "", ...(withWord ? { word: "" } : {}) };
  const attempt = async (label: string, run: () => Promise<Buffer>) => { try { images[label] = await run(); } catch (error) { images[label] = error instanceof Error ? error.message : String(error); } };
  const save = (label: string, content: Uint8Array) => { const file = join(out, `${item.name}-${label}.pdf`); writeFileSync(file, content); return file; };
  await Promise.all([
    ...(viewerOnly ? [] : [
      attempt("preview", () => preview(item.policy)),
      attempt("chromium", async () => firstPage(save("chromium", await generatePreviewPdf(item.policy)))),
    ]),
    attempt("typst", async () => {
      const file = save("typst", await renderPolicyTypstPdf(item.policy));
      await attempt("viewer", () => viewer(file));
      return firstPage(file);
    }),
    ...(withWord ? [attempt("word", async () => { const file = join(out, `${item.name}.docx`); writeFileSync(file, await generateDocx(item.policy)); wordJobs.push(file); return Buffer.alloc(0); })] : []),
  ]);
  rows.push({ name: item.name, images });
}
await browser.close();

if (wordJobs.length) {
  const script = join(out, "word-to-pdf.ps1");
  // A new Word for each document: one Word that opens several mixes up their embedded fonts and prints some in Arial.
  const quoted = (file: string) => `'${file.replaceAll("'", "''")}'`;
  writeFileSync(script, wordJobs.map((file) => `$word = New-Object -ComObject Word.Application\n$word.Visible = $false\ntry {\n$doc = $word.Documents.Open(${quoted(file)}, $false, $true)\n$doc.SaveAs([ref]${quoted(file.replace(/\.docx$/, "-word.pdf"))}, [ref]17)\n} finally { $word.Quit([ref]0) }\n`).join(""));
  execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], { timeout: 60_000 * wordJobs.length });
  for (const row of rows) if (Buffer.isBuffer(row.images.word)) row.images.word = firstPage(join(out, `${row.name}-word.pdf`));
}

for (const row of rows) {
  const entries = Object.entries(row.images);
  const cells = await Promise.all(entries.map(async ([label, image], index) => ({
    left: index * (PAGE.width + 12), top: 0,
    input: Buffer.isBuffer(image)
      ? await sharp(image).resize({ ...PAGE, fit: "fill" }).png().toBuffer()
      : await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE.width}" height="${PAGE.height}"><rect width="100%" height="100%" fill="#fee2e2"/><text x="16" y="40" font-size="16">${label}: ${String(image).slice(0, 60).replace(/[<&]/g, "")}</text></svg>`)).png().toBuffer(),
  })));
  await sharp({ create: { width: entries.length * (PAGE.width + 12) - 12, height: PAGE.height, channels: 3, background: "#64748b" } }).composite(cells).png().toFile(join(out, `${row.name}.png`));
  const { typst, viewer: shown } = row.images;
  const apart = Buffer.isBuffer(typst) && Buffer.isBuffer(shown) ? await difference(typst, shown) : null;
  console.log(apart && apart.by > 25 ? `viewer differs by ${apart.by} at ${apart.x}, ${apart.y} mm:` : apart ? `(viewer ${apart.by})` : "", row.name, entries.map(([label, image]) => `${label}:${Buffer.isBuffer(image) ? "ok" : image}`).join(" | "));
}
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
