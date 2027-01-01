/**
 * What a longer title does on an AI cover, before and after it learned to stay
 * near its place: three pictures, two title styles, titles of 2, 4 and 8 words.
 *
 *   node --import tsx scripts/cover-title-room-sheet.ts <folder with pictures> <output file.png> [calm] [dark] [busy]
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { settledComposition } from "../components/builder/cover-editor-state";
import { createCoverEditor, currentComposition } from "../components/builder/cover-editor/editor-store";
import { changeText } from "../components/builder/cover-editor/follow-title";
import { CoverPage } from "../components/policy/cover-layers";
import { createAICoverComposition, fallbackAICoverLayout } from "../lib/ai/cover";
import { readCoverGround, settleAICover } from "../lib/ai/cover-contrast";
import { coverTextGround, coverTextReadability, titleColoursOnArtwork, type CoverGround } from "../lib/ai/cover-ground";
import { readableOn } from "../lib/cover-text-looks";
import { findTitle } from "../lib/cover-text-styles/title";
import { pictureCover, pictureLayouts } from "../lib/cover-gallery/on-picture";
import { fontFaceCssFor } from "../lib/document-fonts";
import { makeSamplePolicy } from "../lib/store";
import type { CoverComposition, CoverTextElement } from "../lib/types";

const [folder, output, calm = "34", dark = "01", busy = "31"] = process.argv.slice(2);
const PICTURES = [{ name: calm, note: "calm", y: 78 }, { name: dark, note: "dark lower half", y: 158 }, { name: busy, note: "busy", y: 112 }];
/** A title style of an AI cover, in two layers, and a layout of the Designs panel, in one. */
const STYLES = ["poster", process.env.LAYOUT ?? "Quiet title"];
/** What stands before the last word. */
const LEADS = ["Environmental", "Water and Biodiversity", "Water, Land and Biodiversity Stewardship at Sites"];
const policy = makeSamplePolicy();

async function made(assetId: string, ground: CoverGround, y: number, style: string): Promise<CoverComposition> {
  const layout = fallbackAICoverLayout();
  const box = { x: 20, y, width: 128, height: 54 };
  const elements = layout.elements.map((element) => element.role === "policyTitle" ? { ...element, ...box } : element);
  const raw = createAICoverComposition(policy, assetId, { ...layout, elements });
  const own = titleColoursOnArtwork(policy, ground, raw, box);
  const pick = { textStyle: "poster", titleColor: own.letters, accentColor: own.accent, secondColor: own.second, source: "local" as const };
  const { composition } = await settleAICover(policy, raw, ground, box, [pick], 1);
  if (style === "poster") return settledComposition(composition);
  const layouts = pictureLayouts(policy, pictureCover(policy, composition)!, ground, composition);
  console.log(layouts.map((layout) => { const cover = layout.build(); return `${layout.name}: ${findTitle(cover).texts.length}${cover.elements.some((element) => element.type === "shape") ? " with shapes" : ""} y ${Math.round(lead(cover).y)}`; }).join(", "));
  return settledComposition(layouts.find((layout) => layout.name === style)!.build());
}

const say = (text: string) => (element: CoverTextElement): CoverTextElement => ({ ...element, content: { kind: "literal", text } });
const lead = (cover: CoverComposition) => { const { texts } = findTitle(cover); return texts.find((text) => text.role === "titleLead") ?? texts[0]; };
const wordsOf = (cover: CoverComposition, words: string) => lead(cover).role === "titleLead" ? words : `${words} Policy`;

/** As it was: it only grows down, and only what is pushed gets other colors. */
function before(cover: CoverComposition, words: string, ground: CoverGround): CoverComposition {
  const grown = changeText(policy, cover, [lead(cover).id], say(wordsOf(cover, words)));
  const reads = (page: CoverComposition, text: CoverTextElement) => { const under = coverTextGround(policy, page, text, ground); return !under || coverTextReadability(policy, page, under) >= 1; };
  const weak = grown.elements.filter((element): element is CoverTextElement => element.type === "text" && !element.role && !reads(grown, element));
  if (!weak.length) return grown;
  const settled = readableOn(policy, grown, weak, ground, titleColoursOnArtwork(policy, ground, grown, weak[0]).letters);
  return { ...grown, elements: grown.elements.map((element) => settled.find(({ id }) => id === element.id) ?? element) };
}

function after(cover: CoverComposition, words: string, ground: CoverGround): { composition: CoverComposition; perKey: number } {
  const editor = createCoverEditor({ doc: { slot: "ai", standard: false, composition: cover }, policy });
  editor.setGround(ground);
  const { id } = lead(cover);
  const text = wordsOf(cover, words);
  editor.startEditing(id);
  const started = performance.now();
  for (let end = 1; end <= text.length; end += 1) editor.typeText(id, text.slice(0, end));
  const perKey = (performance.now() - started) / text.length;
  editor.finishEditing(true);
  return { composition: currentComposition(editor.get()), perKey };
}

function readings(cover: CoverComposition, ground: CoverGround): string {
  const scores = cover.elements.flatMap((element) => {
    if (element.type !== "text" || !element.visible || (!element.role && !/effective|revision/.test(element.id) && element.id !== "ai-cover-policyTitle")) return [];
    const under = coverTextGround(policy, cover, element, ground);
    return under ? [`${element.fontSize}pt ${coverTextReadability(policy, cover, under).toFixed(1)}${element.highlight ? " band" : ""}`] : [];
  });
  return scores.join(" · ");
}

async function main() {
  const rows: string[] = [];
  const families = new Set<string>();
  const pictures = new Map<string, string>();
  const card = (label: string, cover: CoverComposition, ground: CoverGround, asset: string) => {
    for (const element of cover.elements) if (element.type === "text") families.add(element.fontFamily);
    return `<figure><div style="width:230px;overflow:hidden">${renderToStaticMarkup(createElement(CoverPage, { composition: cover, policy })).replaceAll(asset, `PICTURE-${[...pictures.values()].indexOf(asset)}-`)}</div><figcaption>${label}<br>${readings(cover, ground)}</figcaption></figure>`;
  };
  for (const { name, note, y } of PICTURES) {
    const file = await sharp(readFileSync(path.join(folder, `${name}.jpg`))).resize({ width: 1000 }).jpeg({ quality: 88 }).toBuffer();
    const asset = `data:image/jpeg;base64,${file.toString("base64")}`;
    pictures.set(name, asset);
    for (const style of STYLES) {
      const { ground } = await readCoverGround(policy, { color: "#FFFFFF", assetId: asset, fit: "cover", focalPoint: { x: 50, y: 50 } }, file);
      const cover = await made(asset, ground, y, style);
      rows.push(LEADS.map((words) => {
        const now = after(cover, words, ground);
        console.log(note, style, `${words.split(/\s+/).length + 1} words`, `${now.perKey.toFixed(1)} ms per key`);
        return card(`before · ${note}`, before(cover, words, ground), ground, asset) + card(`after · ${style}`, now.composition, ground, asset);
      }).join(""));
    }
  }
  const styles = `body{margin:0;padding:14px;background:#5b6167;font:10px sans-serif;width:max-content}main{display:grid;grid-template-columns:repeat(6,230px);gap:12px}figure{margin:0}figure:nth-child(2n+3){margin-left:0}figcaption{padding-top:3px;color:#fff;min-height:26px}*{font-synthesis:none}`;
  const body = rows.join("").replace(/PICTURE-(\d+)-/g, (_, index) => [...pictures.values()][Number(index)]);
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage({ viewport: { width: 6 * 242 + 28, height: 900 } });
    // Served as if by the dev server, so the font URLs resolve against it.
    const url = "http://localhost:3000/__cover-title-room-sheet";
    await page.route(url, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><meta charset="utf-8"><style>${fontFaceCssFor([...families])}${styles}</style><main>${body}</main>` }));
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
