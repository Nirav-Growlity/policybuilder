/**
 * Renders every ready-made cover to a contact sheet with the same React layers
 * the preview uses, in headless Edge, with fonts from the running dev server.
 *
 *   bun scripts/cover-gallery-sheet.ts --type ethics --palette forest --logo wide --name long
 *
 * Options: --type <policy type> --palette <id> --logo none|wide|square --name short|sample|long
 *          --empty (no document number) --no-date --no-revision --title "<any title>"
 *          --photo (with a stand-in photo as the background) --only <design id> (full-size page)
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright-core";
import { CoverPage } from "../components/policy/cover-layers";
import { getPolicyProfile } from "../lib/constants";
import { coverGallery } from "../lib/cover-gallery";
import { fontFaceCssFor } from "../lib/document-fonts";
import { makeSamplePolicyForType, isPreviewPolicyType } from "../lib/sample-policies";

const argument = (name: string, fallback: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1] ?? fallback;
};

const svg = (width: number, height: number, body: string) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${body}</svg>`).toString("base64")}`;

const LOGOS: Record<string, string | undefined> = {
  none: undefined,
  wide: svg(360, 80, '<path d="M8 68 40 12l32 56z" fill="#e11d48"/><text x="88" y="54" font-family="Arial" font-size="40" font-weight="700" fill="#1d4ed8">ACME CHEM</text>'),
  square: svg(100, 100, '<rect x="6" y="6" width="88" height="88" rx="18" fill="#f59e0b"/><path d="M50 22 76 76H24z" fill="#111827"/>'),
};

// Stands in for a user's photo: busy enough to show what stays readable over it.
const PHOTO = svg(210, 297, '<rect width="210" height="297" fill="#9db7c9"/><circle cx="60" cy="60" r="26" fill="#fdf2cf"/><path d="M0 170 70 80l50 62 34-34 56 62v127H0z" fill="#4d6a58"/><path d="M0 210q60-40 120-8t90-6v101H0z" fill="#2f4634"/>');

const NAMES: Record<string, string> = {
  short: "Vertex",
  sample: "Acme Specialty Chemicals Pvt. Ltd.",
  long: "Northern Coastal Speciality Chemicals Limited",
};

async function main() {
  const type = argument("type", "sustainable-procurement");
  const paletteId = argument("palette", "theme");
  const logo = argument("logo", "none");
  const name = argument("name", "sample");
  const only = argument("only", "");
  const empty = process.argv.includes("--empty");
  const policy = makeSamplePolicyForType(isPreviewPolicyType(type) ? type : "environmental");
  policy.company = { ...policy.company, name: NAMES[name] ?? name, companyLogo: LOGOS[logo], docNum: empty ? "" : "ASC-POL-014" };

  if (process.argv.includes("--no-date")) policy.company.effectiveDate = "";
  if (process.argv.includes("--no-revision")) policy.company.revNum = "";
  // The linked title is the policy type's name, so a test title stands in for it.
  const title = argument("title", "");
  if (title) getPolicyProfile(policy.policyType).label = title;

  const designs = coverGallery(policy).filter((design) => !only || design.id === only);
  const width = only ? 794 : 397;
  const families = new Set<string>();
  const cards = designs.map((design) => {
    const composition = design.build(paletteId);
    if (process.argv.includes("--photo")) composition.background.assetId = PHOTO;
    for (const element of composition.elements) if (element.type === "text") families.add(element.fontFamily);
    return `<figure><div style="width:${width}px">${renderToStaticMarkup(createElement(CoverPage, { composition, policy }))}</div><figcaption>${design.id}</figcaption></figure>`;
  }).join("");

  const columns = only ? 1 : 4;
  const html = `<!doctype html><meta charset="utf-8"><style>${fontFaceCssFor([...families])}
    body{margin:0;padding:16px;background:#8b9096;font:13px sans-serif;width:max-content}
    main{display:grid;grid-template-columns:repeat(${columns},${width}px);gap:16px}
    figure{margin:0}figcaption{padding-top:4px;color:#fff}
    *{font-synthesis:none;-webkit-font-smoothing:antialiased}</style><main>${cards}</main>`;

  const output = path.resolve(__dirname, "../../.scratch/cover-editor/gallery");
  mkdirSync(output, { recursive: true });
  const flags = [empty && "empty", process.argv.includes("--no-date") && "nodate", process.argv.includes("--no-revision") && "norev", process.argv.includes("--photo") && "photo", title && `title${title.length}`].filter(Boolean);
  const file = path.join(output, `${[only || "sheet", type, paletteId, logo, name, ...flags].join("-")}.png`);

  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage({ viewport: { width: columns * (width + 16) + 16, height: 900 } });
    // Served as if by the dev server, so the font URLs resolve against it.
    const url = "http://localhost:3000/__cover-gallery-sheet";
    await page.route(url, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
    await page.goto(url, { waitUntil: "load", timeout: 45_000 });
    const missing = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].filter((font) => font.status === "error").map((font) => `${font.family} ${font.weight}`);
    });
    if (missing.length) console.warn("Fonts that did not load:", missing.join(", "));
    await page.screenshot({ path: file, fullPage: true });
    // What the browser really drew: glyphs past their box, past the safe margin, or over each other.
    const problems = await page.evaluate(() => [...document.querySelectorAll("figure")].flatMap((figure) => {
      const name = figure.querySelector("figcaption")!.textContent;
      const sheet = figure.firstElementChild!.firstElementChild!.getBoundingClientRect();
      const safe = sheet.width * 8 / 210;
      const boxes = [...figure.querySelectorAll<HTMLElement>(".policy-custom-cover-text, .policy-custom-cover-image")].flatMap((layer) => {
        const image = layer.querySelector("img");
        const range = document.createRange();
        range.selectNodeContents(layer.firstElementChild!);
        const rects = image ? [layer.getBoundingClientRect()] : [...range.getClientRects()].filter((rect) => rect.width > 1);
        const label = image ? "logo" : (layer.textContent ?? "").slice(0, 24);
        return rects.map((rect) => ({ layer, label, rect, box: layer.getBoundingClientRect() }));
      });
      const found: string[] = [];
      boxes.forEach(({ layer, label, rect, box }, index) => {
        if (rect.left < box.left - 1.5 || rect.right > box.right + 1.5) found.push(`${name}: "${label}" is wider than its box by ${Math.round(Math.max(box.left - rect.left, rect.right - box.right))}px`);
        if (rect.left < sheet.left + safe - 1 || rect.right > sheet.right - safe + 1) found.push(`${name}: "${label}" is inside the side margin`);
        for (const other of boxes.slice(index + 1)) {
          // Line boxes of tight leading include empty space, so only the middle of each line counts.
          const trim = (value: DOMRect) => ({ top: value.top + value.height * 0.15, bottom: value.bottom - value.height * 0.15 });
          const [a, b] = [trim(rect), trim(other.rect)];
          if (other.layer !== layer && rect.left < other.rect.right && other.rect.left < rect.right && a.top < b.bottom && b.top < a.bottom) found.push(`${name}: "${label}" overlaps "${other.label}"`);
        }
      });
      return found;
    }));
    console.log(problems.length ? [...new Set(problems)].join("\n") : "No overflow or overlap.");
  } finally {
    await browser.close();
  }
  console.log(file);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
