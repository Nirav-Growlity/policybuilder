/**
 * Renders the layouts for AI covers to a contact sheet per picture, with the
 * same React layers the preview uses, in headless Edge with the dev server's fonts.
 *
 *   node --import tsx scripts/cover-picture-layouts-sheet.ts <folder with pictures> <output folder> [picture ...] [--title=...] [--logo] [--palette=id] [--type=policy type]
 *   --saved: the ready-made designs as saved covers laid over the picture; --blind: as if the picture could not be read
 */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { CoverPage } from "../components/policy/cover-layers";
import { readCoverGround } from "../lib/ai/cover-contrast";
import { coverGallery } from "../lib/cover-gallery";
import { pictureCover, pictureLayouts, savedOnPicture } from "../lib/cover-gallery/on-picture";
import { fontFaceCssFor } from "../lib/document-fonts";
import { makeSamplePolicyForType } from "../lib/sample-policies";
import type { CoverComposition, Policy, PolicyType } from "../lib/types";

const args = process.argv.slice(2);
const option = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const [pictures, output, ...names] = args.filter((arg) => !arg.startsWith("--"));
const LOGO = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 80"><circle cx="40" cy="40" r="32" fill="#1F7A5C"/><path d="M24 44l12 12 22-28" stroke="#fff" stroke-width="8" fill="none"/><text x="88" y="54" font-family="Arial" font-weight="700" font-size="42" fill="#16302A">Verdant</text></svg>').toString("base64")}`;

async function main() {
  const sample = makeSamplePolicyForType((option("type") ?? "environmental") as PolicyType);
  const policy: Policy = { ...sample, company: { ...sample.company, ...(args.includes("--logo") ? { companyLogo: LOGO } : {}) } };
  const title = option("title");
  mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    for (const name of names) {
      const file = await sharp(readFileSync(path.join(pictures, `${name}.jpg`))).resize({ width: 1000 }).jpeg({ quality: 88 }).toBuffer();
      const picture = `data:image/jpeg;base64,${file.toString("base64")}`;
      const cover: CoverComposition = {
        schemaVersion: 1, sourceTemplateId: "ai-generated", authored: true, background: { color: "#FFFFFF", assetId: picture, fit: "cover", focalPoint: { x: 50, y: 50 } },
        elements: title ? [{ id: "cover-policy-title", type: "text", role: "title", x: 20, y: 90, width: 170, height: 40, rotation: 0, opacity: 1, zIndex: 0, visible: true, locked: false, aspectLocked: false, content: { kind: "literal", text: title }, fontFamily: "Inter", fontSize: 40, color: "#FFFFFF", bold: true, italic: false, underline: false, align: "left", lineHeight: 1.1, letterSpacing: 0 }] : [],
      };
      const { ground } = await readCoverGround(policy, cover.background, file);
      const started = performance.now();
      const source = pictureCover(policy, cover)!;
      const pixels = args.includes("--blind") ? null : ground;
      const layouts = args.includes("--saved")
        ? coverGallery(policy).map((design) => ({ name: `${design.name}, saved`, composition: savedOnPicture(policy, source, pixels, cover, design.build(option("palette"))) }))
        : pictureLayouts(policy, source, pixels, cover).map((layout) => ({ name: layout.name, composition: layout.build(option("palette")) }));
      console.log(name, `${Math.round(performance.now() - started)} ms for ${layouts.length} layouts`);
      const families = [...new Set(layouts.flatMap(({ composition }) => composition.elements.flatMap((element) => element.type === "text" ? [element.fontFamily] : [])))];
      const width = 260;
      const cards = layouts.map((card) => `<figure><div style="width:${width}px;overflow:hidden">${renderToStaticMarkup(createElement(CoverPage, { composition: card.composition, policy })).replaceAll(picture, "PICTURE")}</div><figcaption>${card.name}</figcaption></figure>`).join("");
      const html = `<!doctype html><meta charset="utf-8"><style>${fontFaceCssFor(families)}body{margin:0;padding:16px;background:#8b9096;font:13px sans-serif;width:max-content}main{display:grid;grid-template-columns:repeat(7,${width}px);gap:14px}figure{margin:0}figcaption{padding-top:3px;color:#fff}*{font-synthesis:none}</style><main>${cards.replaceAll("PICTURE", picture)}</main>`;
      const page = await browser.newPage({ viewport: { width: 7 * (width + 14) + 32, height: 860 } });
      const url = "http://localhost:3000/__cover-picture-layouts-sheet";
      await page.route(url, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
      await page.goto(url, { waitUntil: "load", timeout: 45_000 });
      await page.evaluate(() => document.fonts.ready);
      const sheet = path.join(output, `${name}${option("name") ?? ""}.png`);
      await page.screenshot({ path: sheet, fullPage: true });
      await page.close();
      console.log(sheet);
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
