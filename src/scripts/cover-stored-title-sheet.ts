/**
 * The covers that suffered most from a title they were not made for, as they
 * printed before and as they print now. At most two for each title style.
 *
 *   node --require ./scripts/test-css-stub.cjs --import tsx scripts/cover-stored-title-sheet.ts <folder with pictures> <output file.png>
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { inkOf } from "../components/builder/cover-editor/follow-title";
import { CoverPage } from "../components/policy/cover-layers";
import { fontFaceCssFor } from "../lib/document-fonts";
import { storedCoverPairs, type StoredCoverPair } from "./cover-stored-title-cases";

const [folder, output] = process.argv.slice(2);
/** Pictures the fixed ink of the samples can be read on. */
const PICTURES = ["34", "01"];

/** How much text prints over other text, in square mm. */
function damage({ policy, before }: StoredCoverPair): number {
  const inks = before.elements.flatMap((element) => element.type === "text" && element.visible && !element.rotation ? [inkOf(policy, element)] : []);
  return inks.reduce((sum, a, index) => sum + inks.slice(index + 1).reduce((more, b) => more + Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)), 0), 0);
}

async function main() {
  const pictures = await Promise.all(PICTURES.map(async (name) => `data:image/jpeg;base64,${(await sharp(readFileSync(path.join(folder, `${name}.jpg`))).resize({ width: 700 }).jpeg({ quality: 82 }).toBuffer()).toString("base64")}`));
  const taken = new Map<string, number>();
  const worst = storedCoverPairs().map((pair) => ({ pair, score: damage(pair) })).sort((left, right) => right.score - left.score)
    .filter(({ pair }) => { taken.set(pair.style, (taken.get(pair.style) ?? 0) + 1); return taken.get(pair.style)! <= 2; }).slice(0, 20);
  const families = new Set<string>();
  const cards = worst.map(({ pair, score }, index) => {
    const draw = (cover: StoredCoverPair["before"]) => {
      for (const element of cover.elements) if (element.type === "text") families.add(element.fontFamily);
      return renderToStaticMarkup(createElement(CoverPage, { composition: { ...cover, background: { ...cover.background, assetId: "data:image/png;base64,PICTURE" } }, policy: pair.policy })).replaceAll("data:image/png;base64,PICTURE", pictures[index % pictures.length]);
    };
    console.log(`${index + 1}. ${pair.style}: ${pair.from} to ${pair.to}, ${Math.round(score)} mm2`);
    return `<figure><div>${draw(pair.before)}</div><div>${draw(pair.after)}</div><figcaption>${index + 1}. ${pair.style}: ${pair.from} to ${pair.to}. Before, after</figcaption></figure>`;
  });
  const styles = `body{margin:0;padding:14px;background:#5b6167;font:11px sans-serif;width:max-content}main{display:grid;grid-template-columns:repeat(5,auto);gap:16px}figure{margin:0;display:grid;grid-template-columns:190px 190px;gap:4px}figure>div{width:190px;overflow:hidden}figcaption{grid-column:1/3;color:#fff}*{font-synthesis:none}`;
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage({ viewport: { width: 5 * 400 + 28, height: 900 } });
    const url = "http://localhost:3000/__cover-stored-title-sheet";
    await page.route(url, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><meta charset="utf-8"><style>${fontFaceCssFor([...families])}${styles}</style><main>${cards.join("")}</main>` }));
    await page.goto(url, { waitUntil: "load", timeout: 45_000 });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: output, fullPage: true });
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
