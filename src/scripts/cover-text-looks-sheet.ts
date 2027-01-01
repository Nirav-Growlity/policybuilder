/**
 * Renders the looks for ordinary cover text to contact sheets, with the same
 * React layers the preview uses, in headless Edge with the dev server's fonts.
 *
 *   bun scripts/cover-text-looks-sheet.ts [looks|sets|large]
 *
 * looks: the date, revision and company name in every small look, on light,
 * dark and picture covers; large: the same for a heading the user added;
 * sets: the whole cover in every title style with its look.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright-core";
import { CoverPage } from "../components/policy/cover-layers";
import { CoverSheet } from "../lib/cover-gallery/sheet";
import { applyCoverTextLook, applyCoverTextSet, coverTextLooks, coverTextLooksFor } from "../lib/cover-text-looks";
import { coverTextStyles } from "../lib/cover-text-styles";
import { fontFaceCssFor } from "../lib/document-fonts";
import { makeSamplePolicyForType } from "../lib/sample-policies";
import type { CoverComposition, CoverElement } from "../lib/types";

const PICTURE = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#16323f"/><stop offset=".62" stop-color="#3f6163"/><stop offset="1" stop-color="#26443c"/></linearGradient></defs><rect width="210" height="297" fill="url(#s)"/><circle cx="158" cy="60" r="24" fill="#f4dfae"/><path d="M0 214 52 138l38 46 30-30 90 104v39H0z" fill="#2c4a3e"/><path d="M0 240q52-34 108-6t102-12v75H0z" fill="#1b3128"/></svg>').toString("base64")}`;
const policy = makeSamplePolicyForType("environmental");
const KINDS = ["light", "dark", "picture"] as const;

function cover(kind: (typeof KINDS)[number]): CoverComposition {
  const ground = kind === "light" ? "#F6F3EA" : "#10242B";
  const ink = kind === "light" ? "#17241D" : "#F5F3EC";
  const sheet = new CoverSheet(policy, "custom", ground);
  sheet.owner({ x: 18, y: 22, width: 174, height: 10 }, { font: "Source Sans 3", size: 14, bold: true, color: ink });
  sheet.title({ font: "Source Serif 4", size: 54, color: ink, x: 18, width: 174, top: 84, maxHeight: 60 });
  sheet.details({ font: "Source Sans 3", size: 12, color: ink, x: 18, y: 152, width: 100 });
  const composition = sheet.composition();
  const heading = { ...composition.elements.find((element) => element.id === "cover-effective-date")!, id: "heading", groupId: undefined, name: "Heading", x: 18, y: 205, width: 150, height: 14.5, fontSize: 34, lineHeight: 1.2, bold: true, content: { kind: "literal", text: "Working together, 2026" } } as unknown as CoverElement;
  composition.elements.push(heading);
  if (kind === "picture") composition.background.assetId = PICTURE;
  return composition;
}

type Card = { label: string; composition: CoverComposition };
type Sheet = { file: string; columns: number; width: number; crop?: { y: number; height: number }; cards: Card[] };
const SMALL = ["cover-company-name", "cover-effective-date", "cover-revision"];

function sheets(kind: string): Sheet[] {
  if (kind === "sets") return KINDS.map((ground) => ({ file: `sets-${ground}`, columns: 6, width: 290, cards: coverTextStyles.map(({ id }) => ({ label: id, composition: applyCoverTextSet(policy, cover(ground), id) })) }));
  const ids = kind === "large" ? ["heading"] : SMALL;
  return KINDS.map((ground) => {
    const base = cover(ground);
    const usable = coverTextLooksFor(policy, base, ids);
    return {
      file: `${kind}-${ground}`, columns: 4, width: 480, crop: kind === "large" ? { y: 196, height: 32 } : { y: 146, height: 24 },
      cards: [{ label: "before", composition: base }, ...coverTextLooks.map((look) => ({ label: `${look.id}${usable.includes(look) ? "" : " (left out)"}`, composition: applyCoverTextLook(policy, base, ids, look.id) }))],
    };
  });
}

async function main() {
  const wanted = process.argv.slice(2);
  const output = path.resolve(__dirname, "../../.scratch/cover-editor/text-looks");
  mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    for (const sheet of (wanted.length ? wanted : ["looks", "large", "sets"]).flatMap(sheets)) {
      const families = [...new Set(sheet.cards.flatMap(({ composition }) => composition.elements.flatMap((element) => element.type === "text" ? [element.fontFamily] : [])))];
      const scale = sheet.width / (sheet.crop ? (sheet.file.startsWith("large") ? 196 : 110) : 210);
      const cards = sheet.cards.map(({ label, composition }) => {
        const page = renderToStaticMarkup(createElement(CoverPage, { composition, policy }));
        const show = (y: number, height: number) => `<div style="position:relative;overflow:hidden;width:${sheet.width}px;height:${height * scale}px"><div style="position:absolute;top:${-y * scale}px;left:${-8 * scale}px;width:${210 * scale}px">${page}</div></div>`;
        return `<figure>${sheet.crop ? `${sheet.file.startsWith("looks") ? show(18, 14) : ""}${show(sheet.crop.y, sheet.crop.height)}` : `<div style="width:${sheet.width}px">${page}</div>`}<figcaption>${label}</figcaption></figure>`;
      }).join("");
      const html = `<!doctype html><meta charset="utf-8"><style>${fontFaceCssFor(families)}body{margin:0;padding:16px;background:#8b9096;font:13px sans-serif;width:max-content}main{display:grid;grid-template-columns:repeat(${sheet.columns},${sheet.width}px);gap:14px}figure{margin:0}figcaption{padding-top:3px;color:#fff}*{font-synthesis:none}</style><main>${cards}</main>`;
      const page = await browser.newPage({ viewport: { width: sheet.columns * (sheet.width + 14) + 32, height: 900 } });
      const url = "http://localhost:3000/__cover-text-looks-sheet";
      await page.route(url, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
      await page.goto(url, { waitUntil: "load", timeout: 45_000 });
      await page.evaluate(() => document.fonts.ready);
      const file = path.join(output, `${sheet.file}.png`);
      await page.screenshot({ path: file, fullPage: true });
      await page.close();
      console.log(file);
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
