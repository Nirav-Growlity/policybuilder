import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NodeCompiler } from "@myriaddreamin/typst-ts-node-compiler";
import type { AuthorApprovalRenderData } from "../../document-render-model";
import type { Policy } from "../../types";
import { compileTypstDocument, type ManualAsset } from "../compile";
import { policyFontFiles } from "../fonts";
import sharp from "sharp";
import { initialPolicy } from "../../initial-policy";
import { preparePolicyTypstRender, type PolicyTypstModel, type TypstCoverRun, type TypstCoverText } from "./model";

const root = process.cwd();
const workspace = join(root, ".typst-workspace");
let template: string | null = null;
let compilesSinceEvict = 0;

// Next bundles instrumentation (which warms the compiler at start-up) apart from
// the route handlers, and dev reloads re-evaluate this module, so the warm
// compiler lives on globalThis to be one per process.
// It only knows the fonts it was made with and draws any other family in
// Typst's own serif without a word, so new font files get a new compiler.
const shared = globalThis as typeof globalThis & { policyTypst?: { fonts: string; compiler: NodeCompiler } };

function getCompiler() {
  const fontPaths = policyFontFiles(root);
  const fonts = fontPaths.join("\n");
  if (shared.policyTypst?.fonts !== fonts) shared.policyTypst = { fonts, compiler: NodeCompiler.create({ workspace, fontArgs: [{ fontPaths }] }) };
  return shared.policyTypst.compiler;
}

function getTemplate() {
  // A running dev server does not notice changes to this file by itself.
  if (process.env.NODE_ENV === "development") template = null;
  template ??= readFileSync(join(root, "lib", "typst", "policy", "policy.typ"), "utf8");
  return template;
}

/**
 * Typst maps the hyphen glyph to U+00AD in its ToUnicode tables and marks
 * real hyphens with /ActualText, which pdf.js (the in-app viewer) ignores, so
 * "2022-23" would copy as "2022 23". Mapping the glyph to "-" makes every
 * hyphen, line-end ones included, copy as Chromium's PDF does.
 *
 * A soft hyphen that doesn't break joins the cluster of the letter before it,
 * and the table has one entry per glyph, so that letter would copy as itself
 * plus U+00AD everywhere in the document (pdf.js then drops both). Those
 * targets lose the U+00AD, and likewise the zero-width space the model puts
 * after a hyphen between digits so lines can break there as in Chromium. The
 * tables are uncompressed and every patch keeps its length (spaces pad a
 * shortened target), so no offset moves.
 */
export function mapHyphenGlyphs(pdf: Buffer): Buffer {
  const text = pdf.toString("latin1");
  const out = Buffer.from(pdf);
  for (const table of text.matchAll(/beginbfchar[\s\S]*?endbfchar/g)) {
    for (const entry of table[0].matchAll(/(<[0-9A-Fa-f]+>\s*)<([0-9A-Fa-f]+)>/g)) {
      const target = entry[2];
      const units = (target.match(/.{4}/g) ?? []).map((unit) => unit.toUpperCase());
      if (!units.some((unit) => unit === "00AD" || unit === "200B")) continue;
      const kept = units.filter((unit) => unit !== "00AD" && unit !== "200B").join("");
      const replacement = kept ? `<${kept}>`.padEnd(target.length + 2, " ") : "<002D>";
      out.write(replacement, table.index! + entry.index! + entry[1].length, "latin1");
    }
  }
  return out;
}

const underCache = new Map<string, Buffer>();
const POINTS_PER_MM = 72 / 25.4;

/** The letters of one text as SVG shapes, without the page they are on. */
function castLetters(typst: NodeCompiler, model: PolicyTypstModel, cast: TypstCoverText, assets: ManualAsset[]): { glyphs: string; letters: string } {
  const cover = { kind: "composition" as const, border: false, runs: [{ image: null, texts: [cast], outline: null }] };
  const svg = typst.plainSvg(compileTypstDocument(typst, getTemplate(), { ...model, cover, outlinePass: true }, assets, workspace));
  // Without the <svg> tag and the white page.
  const glyphs = /<defs[\s\S]*<\/defs>/.exec(svg)?.[0] ?? "";
  return { glyphs, letters: svg.replace(glyphs, "").replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "").replace(/<path class="typst-shape" fill="#ffffff"[^>]*\/>/, "") };
}

/**
 * The highlight bands and shadow of one text, as an SVG placed right under its
 * letters. The letters in it come from the template's `outlinePass` as paths,
 * so copying the title from the PDF still gets it once.
 */
function coverUnderPicture(typst: NodeCompiler, model: PolicyTypstModel, layer: TypstCoverText, name: string, assets: ManualAsset[]): string {
  const { area, bands, highlight, shadow } = layer.under!;
  const key = JSON.stringify([layer, model.fonts]);
  let picture = underCache.get(key);
  if (!picture) {
    // CSS fades a text with its shadow as one picture, so the shadow must not show through see-through letters.
    const faded = layer.opacity < 1;
    let letters = "";
    let glyphs = "";
    if (shadow.length || faded) {
      const stroke = layer.lettering?.stroke;
      const cast: TypstCoverText = {
        ...layer, x: 0, y: 0, rotation: 0, opacity: 1, color: "#000000", under: undefined, outline: false,
        lettering: stroke ? { gradient: null, stroke: { ...stroke, color: "#000000" }, hollow: layer.lettering!.hollow } : undefined,
      };
      ({ glyphs, letters } = castLetters(typst, model, cast, assets));
    }
    // Over a band the edge has to come with it: the run's own edges lie under the bands.
    const edge = layer.outline ? castLetters(typst, model, { ...layer, x: 0, y: 0, rotation: 0, under: undefined }, assets) : null;
    const box = `x="${area.x}" y="${area.y}" width="${area.width}" height="${area.height}"`;
    const drawn = (color: string) => `<g transform="scale(${1 / POINTS_PER_MM})">${color === "#000000" ? letters : letters.replaceAll("#000000", color)}</g>`;
    const shadows = shadow.map(({ x, y, blur, color, opacity }, index) => `${blur ? `<filter id="blur-${index}" filterUnits="userSpaceOnUse" ${box}><feGaussianBlur stdDeviation="${blur / 2}"/></filter>` : ""}<g transform="translate(${x} ${y})" opacity="${opacity}"${blur ? ` filter="url(#blur-${index})"` : ""}>${drawn(color)}</g>`).join("");
    const plates = bands.map((band) => `<rect x="${band.x}" y="${band.y}" width="${band.width}" height="${band.height}" rx="${band.radius}" fill="${highlight}"/>`).join("");
    const mask = faded ? `<mask id="letters" maskUnits="userSpaceOnUse" ${box}><rect ${box} fill="#ffffff"/>${drawn("#000000")}</mask>` : "";
    picture = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${area.width * POINTS_PER_MM}" height="${area.height * POINTS_PER_MM}" viewBox="${area.x} ${area.y} ${area.width} ${area.height}">${glyphs}${edge?.glyphs ?? ""}${mask}<g opacity="${layer.opacity}"${faded ? ` mask="url(#letters)"` : ""}>${plates}${shadows}${edge ? `<g transform="scale(${1 / POINTS_PER_MM})">${edge.letters}</g>` : ""}</g></svg>`);
    underCache.set(key, picture);
    while (underCache.size > 40) underCache.delete(underCache.keys().next().value!);
  }
  assets.push({ path: `assets/${name}.svg`, content: picture });
  return `/assets/${name}.svg`;
}

const outlineCache = new Map<string, { svg: Buffer; widthPt: number; heightPt: number }>();

/**
 * The text outlines of one run of cover layers, laid out by the template's
 * `outlinePass` and exported as SVG, where glyphs are paths. Placed under the
 * text they give it its thin edge without adding a second copy of the text to
 * the PDF.
 */
function coverOutline(typst: NodeCompiler, model: PolicyTypstModel, run: TypstCoverRun, index: number, assets: ManualAsset[]): TypstCoverRun["outline"] {
  const outlined = run.texts.filter((layer) => layer.outline && !layer.under);
  if (!outlined.length) return null;
  const key = JSON.stringify([outlined, model.fonts]);
  let outline = outlineCache.get(key);
  if (!outline) {
    const cover = { kind: "composition" as const, border: false, runs: [{ ...run, texts: outlined }] };
    const svg = typst.plainSvg(compileTypstDocument(typst, getTemplate(), { ...model, cover, outlinePass: true }, assets, workspace));
    // The SVG viewBox is the page size in points.
    const [widthPt, heightPt] = (/viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg) ?? []).slice(1).map(Number);
    if (!widthPt || !heightPt) return null;
    outline = { svg: Buffer.from(svg), widthPt, heightPt };
    outlineCache.set(key, outline);
    while (outlineCache.size > 8) outlineCache.delete(outlineCache.keys().next().value!);
  }
  const name = `assets/cover-outline-${index}.svg`;
  assets.push({ path: name, content: outline.svg });
  return { image: `/${name}`, widthPt: outline.widthPt, heightPt: outline.heightPt };
}

/**
 * The policy PDF laid out by Typst with a warm compiler, shared across
 * requests. `lib/pdf/generate.tsx` picks the engine and caches finished PDFs.
 */
export function renderPolicyTypstPdf(policy: Policy, authorApproval?: AuthorApprovalRenderData): Promise<Buffer> {
  return withLaidOutPolicy(policy, authorApproval, (typst, document) => mapHyphenGlyphs(Buffer.from(typst.pdf(document))));
}

/** A policy's laid-out pages: the page each contents target (section id, "acknowledgement") is on. */
export type PolicyTypstPages = { anchors: Record<string, number> };

/**
 * Where Typst puts each section, for the Word contents page: the policy PDF
 * has no outline to parse, so the template publishes <policy-anchor-pages>.
 */
export function queryPolicyTypstPages(policy: Policy, authorApproval?: AuthorApprovalRenderData): Promise<PolicyTypstPages> {
  return withLaidOutPolicy(policy, authorApproval, (typst, document) => {
    const anchors = typst.query(document, { selector: "<policy-anchor-pages>", field: "value" }) as Array<Array<[string, number]>> | undefined;
    if (!anchors?.[0]) throw new Error("The policy layout reported no page numbers.");
    return { anchors: Object.fromEntries(anchors[0]) };
  });
}

type LaidOutDocument = ReturnType<typeof compileTypstDocument>;

async function withLaidOutPolicy<T>(policy: Policy, authorApproval: AuthorApprovalRenderData | undefined, read: (typst: NodeCompiler, document: LaidOutDocument) => T): Promise<T> {
  const { model, assets } = await preparePolicyTypstRender(policy, authorApproval);
  const typst = getCompiler();
  try {
    if (model.cover.kind === "composition") model.cover.runs.forEach((run, index) => {
      run.outline = coverOutline(typst, model, run, index, assets);
      run.texts.forEach((layer, order) => { if (layer.under) layer.under.image = coverUnderPicture(typst, model, layer, `cover-under-${index}-${order}`, assets); });
    });
    return read(typst, compileTypstDocument(typst, getTemplate(), model, assets, workspace));
  } finally {
    // The author's signature only lives for this render.
    typst.resetShadow();
    if (++compilesSinceEvict >= 20) {
      typst.evictCache(30);
      compilesSinceEvict = 0;
    }
  }
}

/**
 * Pays the one-off costs before the first preview asks: creating the compiler
 * and loading its fonts, the first layout of the template, and loading sharp.
 * Together they take a cold first render past a second.
 */
export async function warmPolicyTypst(): Promise<void> {
  await sharp({ create: { width: 1, height: 1, channels: 3, background: "#ffffff" } }).png().toBuffer();
  await renderPolicyTypstPdf({ ...initialPolicy(), showTableOfContents: true });
}
