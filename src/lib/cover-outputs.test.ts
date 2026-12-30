import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import JSZip from "jszip";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import sharp from "sharp";
import { savedAICover } from "../scripts/saved-ai-cover";
import { CoverLayers } from "../components/policy/cover-layers";
import { toAuthoredCover } from "./authored-cover";
import { COVER_FONT_FAMILIES, coverTextValue, getCoverTextPresentation, normalizeCoverComposition } from "./cover-composition";
import { COVER_FONT_GAPS } from "./cover-letter-metrics";
import { renderCoverLayers } from "./cover-raster";
import { coverFallbackFont, coverFontFamilies, coverFontRuns, coverHighlightBands, coverLetterMetrics, coverTextLines, createCoverCompositionSvg, measureCoverTextMm, resolveCoverTextLayout } from "./cover-renderer";
import { applyCoverTextStyle, coverTextStyles } from "./cover-text-styles";
import { generateDocx } from "./docx/generate";
import { generatePreviewPdf } from "./pdf/print-document";
import { makeSamplePolicy } from "./store";
import type { CoverComposition, CoverTextElement, Policy } from "./types";
import { preparePolicyTypstRender } from "./typst/policy/model";
import { renderPolicyTypstPdf } from "./typst/policy/render";

const GRADIENT = { from: "#112233", to: "#445566" };
const OUTLINE = { color: "#ABCDEF", width: 1 };
const OFFSET = { color: "#FF0000", x: 1.2, y: 1.2 };
const HIGHLIGHT = { color: "#FFFF00", padding: 2, radius: 1 };
const text = { id: "t", type: "text", x: 20, y: 20, width: 150, height: 30, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, content: { kind: "literal", text: "Safety\nPolicy" }, fontFamily: "Archivo", fontSize: 40, color: "#123456", bold: true, italic: false, underline: false, align: "left", lineHeight: 1.1, letterSpacing: 0 } as const;
const cover = (...elements: object[]): CoverComposition => normalizeCoverComposition({ schemaVersion: 1, authored: true, sourceTemplateId: "custom", background: { color: "#FFFFFF" }, elements: elements.map((element, index) => ({ ...text, id: `t${index}`, zIndex: index + 1, ...element })) })!;
const layer = (element: object) => cover(element).elements[0] as CoverTextElement;
const sample = makeSamplePolicy();
const withCover = (coverComposition: CoverComposition, policy = sample): Policy => ({ ...policy, coverComposition, aiCoverComposition: undefined, activeCoverVariant: "manual" });
const wordXml = async (policy: Policy) => {
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  return { zip, xml: await zip.file("word/document.xml")!.async("string") };
};
/** The text boxes of the cover, one string each. */
const wordBoxes = (xml: string) => [...xml.matchAll(/<w:txbxContent>([\s\S]*?)<\/w:txbxContent>/g)].map(([, box]) => box);
const words = (box: string) => box.replace(/<w:br\/>/g, " ").replace(/<[^>]+>/g, "").replaceAll("&amp;", "&");
const firstPageText = async (pdf: Uint8Array) => {
  const document = await getDocument({ data: new Uint8Array(pdf) }).promise;
  const { items } = await (await document.getPage(1)).getTextContent();
  return (items as { str: string }[]).map((item) => item.str).join(" ").replace(/\s+/g, " ");
};
const count = (value: string, part: string) => value.split(part).length - 1;

test("characters a cover font lacks come from one other font, and are measured in it", () => {
  assert.deepEqual(coverFontRuns("₹ 20 Łódź", "Archivo"), [
    { text: "₹", missing: true }, { text: " 20 ", missing: false }, { text: "Ł", missing: true }, { text: "ód", missing: false }, { text: "ź", missing: true },
  ]);
  assert.deepEqual(coverFontRuns("Plain", "Archivo"), [{ text: "Plain", missing: false }]);
  for (const family of ["Abril Fatface", "DM Serif Display", "Cinzel"]) {
    const font = { fontFamily: family, bold: false, italic: false };
    assert.equal(coverFallbackFont(family), "Noto Serif");
    assert.deepEqual(coverFontRuns("₹", family), [{ text: "₹", missing: true }], family);
    assert.equal(measureCoverTextMm("₹", font, 40), measureCoverTextMm("₹", { ...font, fontFamily: "Noto Serif" }, 40), family);
    assert.notEqual(measureCoverTextMm("A", font, 40), measureCoverTextMm("A", { ...font, fontFamily: "Noto Serif" }, 40), family);
  }
  assert.ok(Object.keys(COVER_FONT_GAPS).every((family) => COVER_FONT_FAMILIES.includes(family)));

  const rupee = { content: { kind: "literal", text: "₹ 20" }, fontFamily: "Cinzel" };
  assert.deepEqual(coverFontFamilies(sample, cover(rupee)), ["Cinzel", "Noto Serif"]);
  assert.deepEqual(coverFontFamilies(sample, cover({ fontFamily: "Cinzel" })), ["Cinzel"]);
  assert.deepEqual(coverFontFamilies(sample, { ...cover(rupee), authored: undefined }), ["Cinzel"], "older covers keep the font their program picks");
});

test("a highlight band has the capitals in its middle and the tails inside", () => {
  for (const fontFamily of ["Archivo", "Poppins", "Great Vibes"]) {
    for (const padding of [0, 2, 6]) {
      const element = layer({ fontFamily, highlight: { ...HIGHLIGHT, padding } });
      const layout = resolveCoverTextLayout(coverTextValue(sample, element), element, { sourceTemplateId: "", authored: true });
      const [line] = coverTextLines(element, layout);
      const [band] = coverHighlightBands(element, layout);
      const em = layout.presentation.fontSize * 25.4 / 72;
      const { capital, bottom } = coverLetterMetrics(fontFamily);
      const above = line.baseline - capital * em - band.y;
      const below = band.y + band.height - line.baseline;
      assert.ok(Math.abs(above - below) < 1e-9, `${fontFamily} ${padding}`);
      assert.ok(below >= Math.min(bottom, 0.28) * em - 1e-9 && below >= 0.14 * em + padding - 1e-9, `${fontFamily} ${padding}`);
    }
  }
});

test("the SVG draws every effect, and only the bands when the text comes from elsewhere", async () => {
  const svg = (element: object, options = {}) => createCoverCompositionSvg(sample, cover(element), options);
  assert.equal(svg({ gradient: GRADIENT }).match(/<linearGradient id="cover-text-gradient-/g)?.length, 2, "one gradient for each line");
  assert.match(svg({ outline: OUTLINE }), /fill="#123456" stroke="#ABCDEF"/);
  assert.match(svg({ outline: OUTLINE, hollow: true }), /fill="none" stroke="#ABCDEF"/);
  assert.match(svg({ offsetShadow: OFFSET }), /translate\(1\.2 1\.2\)"><text[^>]+fill="#FF0000"/);
  assert.equal(svg({ shadow: true, color: "#FFFFFF" }).match(/<feGaussianBlur/g)?.length, 2);
  assert.match(svg({ content: { kind: "literal", text: "₹" }, fontFamily: "Cinzel" }), /font-family:'Cinzel','Noto Serif'/);
  const bands = svg({ highlight: HIGHLIGHT }, { includeText: false });
  assert.equal(count(bands, 'fill="#FFFF00"'), 2);
  assert.doesNotMatch(bands, /<text/);

  const turned = cover({ highlight: HIGHLIGHT, rotation: -90 });
  const picture = (await renderCoverLayers(sample, turned, turned.elements))!;
  assert.ok(picture.height > picture.width, "the bands turn with the text");
  const { dominant } = await sharp(await sharp(picture.png).flatten({ background: "#FFFFFF" }).png().toBuffer()).stats();
  assert.ok(dominant.r > 200 && dominant.g > 200, "yellow or white, nothing else");
});

test("the Typst PDF holds styled text once, with its effects under or in the letters", async () => {
  const styled = cover(
    { content: { kind: "literal", text: "Gradient" }, gradient: GRADIENT, outline: OUTLINE },
    { content: { kind: "literal", text: "Offset" }, y: 60, offsetShadow: OFFSET, outline: OUTLINE },
    { content: { kind: "literal", text: "Softly" }, y: 100, shadow: true, color: "#FFFFFF", highlight: HIGHLIGHT, rotation: 10 },
    { content: { kind: "literal", text: "Hollow" }, y: 140, hollow: true, outline: OUTLINE },
    { content: { kind: "literal", text: "₹ faded" }, y: 180, fontFamily: "Cinzel", opacity: 0.5, highlight: HIGHLIGHT, underline: true },
  );
  const { model } = await preparePolicyTypstRender(withCover(styled));
  assert.ok(model.cover.kind === "composition");
  const [gradient, offset, soft, hollow, faded] = model.cover.runs.flatMap((run) => run.texts);
  assert.deepEqual([gradient.lettering?.gradient?.from, gradient.lettering?.stroke, gradient.under], ["#112233", { color: "#ABCDEF", widthPt: 1 }, undefined]);
  assert.deepEqual(offset.under?.shadow, [{ x: 1.2, y: 1.2, blur: 0, color: "#FF0000", opacity: 1 }]);
  assert.deepEqual([soft.under?.shadow.length, soft.under?.bands.length, soft.under?.highlight, soft.outline], [2, 1, "#FFFF00", false]);
  assert.equal(hollow.lettering?.hollow, true);
  assert.deepEqual([faded.fallback, model.fonts["Noto Serif"] !== undefined], ["Noto Serif", true]);

  const printed = await firstPageText(await renderPolicyTypstPdf(withCover(styled)));
  for (const word of ["Gradient", "Offset", "Softly", "Hollow", "faded"]) assert.equal(count(printed, word), 1, `${word} in: ${printed}`);
});

test("the Typst PDF holds outlined letters as shapes, for the builder's own PDF viewer", async () => {
  // As outlined text (rendering mode 1 or 2) pdf.js drew nothing for hollow letters, and no outline round a gradient.
  const styled = cover(
    { content: { kind: "literal", text: "Hollow" }, hollow: true, outline: OUTLINE },
    { content: { kind: "literal", text: "Gradient" }, y: 60, gradient: GRADIENT, outline: OUTLINE },
    { content: { kind: "literal", text: "Filled" }, y: 100, outline: OUTLINE },
    { content: { kind: "literal", text: "Faded" }, y: 140, hollow: true, outline: OUTLINE, opacity: 0.5 },
  );
  const document = await getDocument({ data: new Uint8Array(await renderPolicyTypstPdf(withCover(styled))) }).promise;
  const { fnArray, argsArray } = await (await document.getPage(1)).getOperatorList();
  const modes = fnArray.flatMap((operation, index) => operation === OPS.setTextRenderingMode ? [Number(argsArray[index][0])] : []);
  assert.ok(modes.length >= 4 && modes.every((mode) => mode === 0 || mode === 3), `text rendering modes ${modes}`);
});

test("the Chromium PDF holds the words of an authored cover once, under its picture", async () => {
  const styled = cover(
    { content: { kind: "literal", text: "Gradient" }, gradient: GRADIENT },
    { content: { kind: "literal", text: "Offset" }, y: 60, offsetShadow: OFFSET, outline: OUTLINE },
    { content: { kind: "literal", text: "Unseen" }, y: 100, visible: false },
  );
  const printed = await firstPageText(await generatePreviewPdf(withCover(styled)));
  assert.deepEqual([count(printed, "Gradient"), count(printed, "Offset"), count(printed, "Unseen")], [1, 1, 0], printed);
});

test("Word draws the effects on real text, with the bands in a picture right behind it", async () => {
  const box = async (element: object) => wordBoxes((await wordXml(withCover(cover(element)))).xml)[0];
  const [gradient, hollow, offset, small, soft, plain] = await Promise.all([
    box({ gradient: GRADIENT, underline: true }), box({ outline: OUTLINE, hollow: true }), box({ offsetShadow: OFFSET }), box({ offsetShadow: OFFSET, fontSize: 12 }),
    box({ shadow: true, color: "#FFFFFF", opacity: 0.5 }), box({ letterSpacing: 2 }),
  ]);
  const stops = [...gradient.matchAll(/<w14:gs w14:pos="(\d+)"><w14:srgbClr w14:val="(\w+)"/g)].map(([, position, color]) => [Number(position), color] as const);
  assert.deepEqual([stops[0][1], stops.at(-1)![1], stops.length], ["112233", "445566", 9]);
  // Archivo: the capitals start 0.192 em under the ascent, and the baseline is 0.878 em under it.
  assert.ok(Math.abs(stops[0][0] - 17_650) < 200 && Math.abs(stops.at(-1)![0] - 80_700) < 200, JSON.stringify(stops));
  assert.match(gradient, /<w:u w:val="single" w:color="445566"\/>/);
  assert.match(hollow, /<w14:textOutline w14:w="12700"[\s\S]*ABCDEF[\s\S]*<w14:textFill><w14:noFill\/><\/w14:textFill>/);
  const distance = (xml: string) => Number(/w14:dist="(\d+)" w14:dir="2700000"/.exec(xml)![1]);
  assert.ok(distance(small) > distance(offset) * 2, "Word shortens the shadow of small letters");
  assert.match(soft, /<w14:glow [\s\S]*<w14:shadow [\s\S]*<w14:textFill><w14:solidFill><w14:srgbClr w14:val="FFFFFF"><w14:alpha w14:val="50000"/);
  assert.doesNotMatch(soft, /<w:shadow/);
  assert.doesNotMatch(plain, /w14:/, "spaced letters are not joined");
  for (const xml of [gradient, hollow, offset, soft]) assert.equal(words(xml), "Safety Policy");

  const rupee = await wordXml(withCover(cover({ content: { kind: "literal", text: "₹ 20" }, fontFamily: "Cinzel", bold: false })));
  assert.match(wordBoxes(rupee.xml)[0], /w:ascii="Noto Serif"[\s\S]*₹[\s\S]*w:ascii="Cinzel"[\s\S]* 20/);
  assert.match(await rupee.zip.file("word/fontTable.xml")!.async("string"), /w:name="Noto Serif"/);

  const layers = (await wordXml(withCover(cover({}, { highlight: HIGHLIGHT, rotation: 12, y: 80 })))).xml;
  const order = [...layers.matchAll(/relativeHeight="(\d+)"/g)].map(([, height]) => Number(height));
  assert.deepEqual([/z-index:102/.test(layers), order.includes(103), order.includes(104)], [true, true, true], "text, then the bands, then the text on them");
});

test("Word has the title of every text style as real text", async () => {
  const plain = cover({ role: "title", y: 84, width: 160, height: 60, content: { kind: "binding", binding: "policyTitle" } });
  const title = coverTextValue(sample, plain.elements[0] as CoverTextElement).toUpperCase();
  for (const { id } of coverTextStyles) {
    const printed = wordBoxes((await wordXml(withCover(applyCoverTextStyle(sample, plain, id)))).xml).map(words).join(" ").toUpperCase().replace(/\s+/g, " ");
    assert.equal(count(printed, title), 1, `${id}: ${printed}`);
  }
});

test("covers that are not authored come out exactly as before", async () => {
  // The output from before the lettering effects existed. A new value here changes covers that people have saved.
  const sha = (value: string) => createHash("sha1").update(value).digest("hex").slice(0, 12);
  const policy: Policy = { ...sample, company: { ...sample.company, companyLogo: undefined, name: "Acme", effectiveDate: "2026-04-01", revNum: "03" }, coverComposition: undefined, aiCoverComposition: savedAICover("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL3zgAAAABJRU5ErkJggg=="), activeCoverVariant: "ai" };
  const svg = createCoverCompositionSvg(policy, policy.aiCoverComposition!);
  const { model } = await preparePolicyTypstRender(policy);
  assert.ok(model.cover.kind === "composition");
  const typst = JSON.stringify(model.cover.runs.map((run) => run.texts));
  const word = wordBoxes((await wordXml(policy)).xml).join("");
  assert.deepEqual({ svg: sha(svg), typst: sha(typst), word: sha(word) }, { svg: "331833099d38", typst: "6622fc618bf0", word: "94f0b49347bd" });
  assert.doesNotMatch(typst, /lettering|under"|fallback/);
  assert.doesNotMatch(word, /w14:(?:glow|shadow|ligatures)|<w:kern/);
});

test("an opened AI cover draws the thin edge it printed before, in every output", async () => {
  const saved: Policy = { ...sample, coverComposition: undefined, activeCoverVariant: "ai", aiCoverComposition: savedAICover("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL3zgAAAABJRU5ErkJggg==") };
  const opened: Policy = { ...saved, aiCoverComposition: toAuthoredCover(saved, saved.aiCoverComposition) };
  const texts = async (policy: Policy) => {
    const { model } = await preparePolicyTypstRender(policy);
    assert.ok(model.cover.kind === "composition");
    return model.cover.runs.flatMap((run) => run.texts);
  };
  for (const policy of [saved, opened]) {
    const layers = await texts(policy);
    assert.ok(layers.length >= 4 && layers.every((text) => text.outline && !text.under?.shadow.length));
    const boxes = wordBoxes((await wordXml(policy)).xml);
    assert.ok(boxes.length >= 4 && boxes.every((box) => box.includes('<w:shadow w:val="true"/>') && !box.includes("w14:glow")));
  }
  const svg = createCoverCompositionSvg(opened, opened.aiCoverComposition!);
  assert.match(svg, /stroke:rgba\(0,0,0,\.45\);stroke-width:0\.35;paint-order:stroke fill/);
  assert.doesNotMatch(svg, /feGaussianBlur/);
  const canvas = renderToStaticMarkup(createElement(CoverLayers, { composition: opened.aiCoverComposition!, policy: opened, assetScope: null }));
  assert.match(canvas, /-webkit-text-stroke:[^;"]+rgba\(0,0,0,\.45\);paint-order:stroke fill/);
  assert.doesNotMatch(canvas, /text-shadow/);
});

test("the thin edge gives way to an outline, an offset shadow and letters that are not solid", () => {
  const edge = (element: object) => getCoverTextPresentation(layer({ shadow: "edge", ...element }), { sourceTemplateId: "custom", authored: true });
  assert.deepEqual([edge({}).edge, edge({}).textShadow], [true, undefined]);
  assert.equal(edge({ highlight: HIGHLIGHT }).edge, true);
  for (const effect of [{ outline: OUTLINE }, { offsetShadow: OFFSET }, { gradient: GRADIENT }, { outline: OUTLINE, hollow: true }]) assert.equal(edge(effect).edge, false, JSON.stringify(effect));
  const soft = getCoverTextPresentation(layer({ shadow: true }), { sourceTemplateId: "custom", authored: true });
  assert.ok(!soft.edge && soft.textShadow, "the soft shadow is as it was");
});
