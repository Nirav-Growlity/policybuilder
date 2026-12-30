/**
 * Renders every text style to contact sheets with the same React layers the
 * preview uses, in headless Edge, with fonts from the running dev server.
 *
 *   bun scripts/cover-text-styles-sheet.ts
 *   bun scripts/cover-text-styles-sheet.ts --only marker --cover dark --align center
 *
 * Writes one sheet per cover (light, dark, picture) and title (longest,
 * shortest), and one sheet of thumbnails 180 px wide.
 * Options: --only <style id> (full size) --cover light|dark|picture
 *          --align left|center|right --title "<any title>" (a typed title) --name <file name>
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright-core";
import { CoverPage } from "../components/policy/cover-layers";
import { getPolicyProfile } from "../lib/constants";
import { CoverSheet } from "../lib/cover-gallery/sheet";
import { applyCoverTextStyle, coverTextStyles } from "../lib/cover-text-styles";
import { fontFaceCssFor } from "../lib/document-fonts";
import { makeSamplePolicyForType } from "../lib/sample-policies";
import type { CoverComposition, CoverTextElement, Policy, PolicyType } from "../lib/types";

const argument = (name: string, fallback = "") => {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1] ?? fallback;
};

// Stands in for a photo or AI artwork: busy, with light and dark parts.
const PICTURE = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#24485a"/><stop offset=".62" stop-color="#8aa6a3"/><stop offset="1" stop-color="#d8c9a3"/></linearGradient></defs><rect width="210" height="297" fill="url(#s)"/><circle cx="158" cy="78" r="24" fill="#f4dfae"/><path d="M0 214 52 138l38 46 30-30 90 104v39H0z" fill="#2c4a3e"/><path d="M0 240q52-34 108-6t102-12v75H0z" fill="#1b3128"/></svg>').toString("base64")}`;

type Kind = "light" | "dark" | "picture";
type Align = CoverTextElement["align"];

const ALIGN: Record<Kind, Align> = { light: "left", dark: "center", picture: "left" };
const TITLES: Record<string, PolicyType> = { longest: "sustainable-procurement", shortest: "ethics" };

/** A plain cover with a title, the company name and the two detail lines. */
function cover(policy: Policy, kind: Kind, align: Align): CoverComposition {
  const ground = kind === "light" ? "#F6F3EA" : "#10242B";
  const ink = kind === "light" ? "#17241D" : "#F5F3EC";
  const sheet = new CoverSheet(policy, "custom", ground);
  const x = 18;
  sheet.owner({ x, y: 22, width: 174, height: 16 }, { font: "Source Sans 3", size: 15, bold: true, color: ink, align });
  sheet.title({ font: "Source Serif 4", size: 60, color: ink, align, x, width: 174, top: 84, maxHeight: 100 });
  sheet.details({ font: "Source Sans 3", size: 13, color: ink, align, x, y: 258, width: 174 });
  const composition = sheet.composition();
  // Every style gets the same room.
  composition.elements = composition.elements.map((element) => element.id === "cover-policy-title" ? { ...element, height: 100 } : element);
  if (kind === "picture") {
    composition.background.assetId = PICTURE;
    composition.background.overlay = { color: "#06141A", opacity: 0.5, from: "full" };
  }
  return composition;
}

async function main() {
  const only = argument("only");
  const typed = argument("title");
  const kinds = (argument("cover") ? [argument("cover")] : ["light", "dark", "picture"]) as Kind[];
  const styles = coverTextStyles.filter((style) => !only || only.split(",").includes(style.id));
  const output = path.resolve(__dirname, "../../.scratch/cover-editor/text-styles");
  mkdirSync(output, { recursive: true });

  const sheets: { file: string; columns: number; width: number; cards: { label: string; composition: CoverComposition; policy: Policy }[] }[] = [];
  const thumbnails: (typeof sheets)[number]["cards"] = [];
  for (const kind of kinds) {
    for (const [length, type] of Object.entries(typed ? { typed: "ethics" as PolicyType } : TITLES)) {
      const profile = getPolicyProfile(type);
      const policy = makeSamplePolicyForType(type);
      const align = (argument("align") || ALIGN[kind]) as Align;
      const cards = styles.map((style) => {
        let base = cover(policy, kind, align);
        if (typed) base = { ...base, elements: base.elements.map((element) => element.id === "cover-policy-title" && element.type === "text" ? { ...element, content: { kind: "literal", text: typed } } : element) };
        return { label: `${style.id} · ${profile.label}`, composition: applyCoverTextStyle(policy, base, style.id), policy };
      });
      sheets.push({ file: `${argument("name") || (only ? only.replaceAll(",", "-") : "sheet")}-${kind}-${length}`, columns: only ? Math.min(cards.length, 3) : 4, width: only ? 640 : 397, cards });
      thumbnails.push(...cards);
    }
  }
  if (!only) sheets.push({ file: `${argument("name") || "sheet"}-thumbnails`, columns: styles.length / 2, width: 180, cards: thumbnails });

  const browser = await chromium.launch({ channel: "msedge" });
  try {
    for (const sheet of sheets) {
      const families = new Set<string>();
      const cards = sheet.cards.map(({ label, composition, policy }) => {
        for (const element of composition.elements) if (element.type === "text") families.add(element.fontFamily);
        return `<figure><div style="width:${sheet.width}px">${renderToStaticMarkup(createElement(CoverPage, { composition, policy }))}</div><figcaption>${label}</figcaption></figure>`;
      }).join("");
      const html = `<!doctype html><meta charset="utf-8"><style>${fontFaceCssFor([...families])}
        body{margin:0;padding:16px;background:#8b9096;font:12px sans-serif;width:max-content}
        main{display:grid;grid-template-columns:repeat(${sheet.columns},${sheet.width}px);gap:16px}
        figure{margin:0}figcaption{padding-top:4px;color:#fff;white-space:nowrap;overflow:hidden}
        *{font-synthesis:none;-webkit-font-smoothing:antialiased}</style><main>${cards}</main>`;
      const page = await browser.newPage({ viewport: { width: sheet.columns * (sheet.width + 16) + 16, height: 900 } });
      // Served as if by the dev server, so the font URLs resolve against it.
      const url = "http://localhost:3000/__cover-text-styles-sheet";
      await page.route(url, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
      await page.goto(url, { waitUntil: "load", timeout: 45_000 });
      const missing = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].filter((font) => font.status === "error").map((font) => `${font.family} ${font.weight}`);
      });
      if (missing.length) console.warn("Fonts that did not load:", missing.join(", "));
      const file = path.join(output, `${sheet.file}.png`);
      await page.screenshot({ path: file, fullPage: true });
      await page.close();
      console.log(file);
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
