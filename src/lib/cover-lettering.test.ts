import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import JSZip from "jszip";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CoverPage } from "../components/policy/cover-layers";
import { toAuthoredCover } from "./authored-cover";
import { COVER_FONT_FAMILIES, COVER_OUTLINE_FONT_FAMILIES, coverTextValue, getCoverTextPresentation, normalizeCoverComposition } from "./cover-composition";
import { COVER_LETTER_METRICS } from "./cover-letter-metrics";
import { coverElementAreaMm, coverHighlightBands, coverLineGradientEm, coverTextLines, resolveCoverTextLayout } from "./cover-renderer";
import { buildDocumentRenderModel } from "./document-render-model";
import { coverWordFont } from "./docx/cover-fonts";
import { generateDocx } from "./docx/generate";
import { makeSamplePolicy } from "./store";
import type { CoverComposition, CoverTextElement, Policy } from "./types";
import { cssLineMetrics, typstFontFamily } from "./typst/fonts";
import { TYPST_FONT_FAMILIES } from "./typst/typst-font-set";

const EFFECTS = {
  gradient: { from: "#112233", to: "#445566" },
  outline: { color: "#ABCDEF", width: 1 },
  offsetShadow: { color: "#FF0000", x: 1, y: -1 },
  highlight: { color: "#FFFF00", padding: 2, radius: 1 },
};
const text = { id: "t", type: "text", x: 20, y: 20, width: 100, height: 30, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, content: { kind: "literal", text: "Safety\nPolicy" }, fontFamily: "Archivo", fontSize: 40, color: "#123456", bold: true, italic: false, underline: false, align: "left", lineHeight: 1.1, letterSpacing: 0 } as const;
const cover = (element: object, extra: object = {}): CoverComposition => normalizeCoverComposition({ schemaVersion: 1, authored: true, sourceTemplateId: "custom", background: { color: "#FFFFFF" }, elements: [{ ...text, ...element }], ...extra })!;
const layer = (element: object) => cover(element).elements[0] as CoverTextElement;
const AUTHORED = { sourceTemplateId: "custom", authored: true } as const;
const presentation = (element: object) => getCoverTextPresentation(layer(element), AUTHORED);

test("effects are cleaned up, keep one key order and exist on authored covers only", () => {
  const messy = layer({ highlight: { radius: 999, padding: -4, color: "#ffff00", extra: 1 }, offsetShadow: { y: 99, x: "a", color: "#ff0000" }, outline: { width: 9, color: "#abcdef" }, gradient: { to: "#445566", angle: 90, from: "#112233" }, hollow: "yes", role: "title" });
  assert.equal(JSON.stringify([messy.gradient, messy.outline, messy.offsetShadow, messy.highlight]), JSON.stringify([
    EFFECTS.gradient, { color: "#ABCDEF", width: 1.5 }, { color: "#FF0000", x: 0.8, y: 5 }, { color: "#FFFF00", padding: 0, radius: 50 },
  ]));
  assert.equal(messy.hollow, undefined);
  assert.equal(messy.role, "title");
  assert.equal(layer({ gradient: { from: "red", to: "#445566" }, outline: { width: 1 }, role: "boss" }).gradient, undefined);
  assert.equal(layer({ outline: { width: 1 } }).outline, undefined);

  const legacy = cover({ ...EFFECTS, hollow: true, role: "title", content: { kind: "binding", binding: "policyTitle", part: "last" } }, { authored: undefined, generated: true });
  assert.deepEqual(legacy, cover({ content: { kind: "binding", binding: "policyTitle" } }, { authored: undefined }));
});

test("effects that do not go together are settled in one place", () => {
  const all = presentation({ ...EFFECTS, shadow: true });
  assert.deepEqual([all.gradient, all.offsetShadow, all.textShadow, all.hollow], [EFFECTS.gradient, undefined, undefined, false]);
  const hollow = presentation({ ...EFFECTS, hollow: true, shadow: true });
  assert.deepEqual([hollow.hollow, hollow.gradient, hollow.offsetShadow, hollow.textShadow], [true, undefined, undefined, undefined]);
  const shadows = presentation({ offsetShadow: EFFECTS.offsetShadow, shadow: true });
  assert.deepEqual([shadows.offsetShadow, shadows.textShadow], [EFFECTS.offsetShadow, undefined]);
  assert.ok(presentation({ shadow: true }).textShadow);
  assert.equal(presentation({ hollow: true }).hollow, false, "hollow needs an outline");
  // Overlapping strokes would show inside these letters, so they stay solid.
  const montserrat = presentation({ fontFamily: "Montserrat", outline: EFFECTS.outline, hollow: true, gradient: EFFECTS.gradient });
  assert.deepEqual([montserrat.outline, montserrat.hollow, montserrat.gradient], [undefined, false, EFFECTS.gradient]);
  assert.equal(presentation({ fontSize: 12, outline: EFFECTS.outline }).outline?.width, 0.5, "a thick outline would close small letters");
  assert.equal(presentation({ fontFamily: "Bebas Neue" }).bold, false);
  assert.equal(presentation({ fontFamily: "Oswald" }).bold, true);
  assert.ok(COVER_OUTLINE_FONT_FAMILIES.every((family) => COVER_FONT_FAMILIES.includes(family)));
});

test("the two halves of the title follow the policy", () => {
  const policy = makeSamplePolicy();
  const half = (part: string, uppercase = false) => coverTextValue(policy, layer({ uppercase, content: { kind: "binding", binding: "policyTitle", part } }));
  const whole = coverTextValue(policy, layer({ content: { kind: "binding", binding: "policyTitle" } }));
  assert.equal(`${half("lead")} ${half("last")}`, whole);
  assert.equal(half("last", true), "POLICY");
  assert.equal((layer({ content: { kind: "binding", binding: "companyName", part: "last" } }).content as { part?: string }).part, undefined);
});

test("every cover font has letter metrics that match its files", () => {
  for (const family of COVER_FONT_FAMILIES) {
    const metrics = COVER_LETTER_METRICS[family];
    assert.ok(metrics, `${family}: run scripts/build-cover-letter-metrics.py`);
    const real = cssLineMetrics(typstFontFamily(family, "Arimo"));
    assert.ok(Math.abs(metrics[0] / 1000 - real.ascent) < 0.001 && Math.abs(metrics[1] / 1000 - real.descent) < 0.001, `${family}: run scripts/build-cover-letter-metrics.py`);
  }
});

test("bands and gradients follow the printed lines, and the painted area includes the effects", () => {
  const bands = (element: object) => { const item = layer(element); return coverHighlightBands(item, resolveCoverTextLayout(coverTextValue(makeSamplePolicy(), item), item, AUTHORED)); };
  const [first, second, ...rest] = bands({ highlight: EFFECTS.highlight });
  assert.equal(rest.length, 0);
  assert.equal(first.x, -2);
  assert.ok(Math.abs(second.y - first.y - 40 * 25.4 / 72 * 1.1) < 1e-9);
  const right = bands({ highlight: EFFECTS.highlight, align: "right" })[1];
  assert.ok(Math.abs(right.x + right.width - 102) < 1e-9);
  const spaced = bands({ highlight: EFFECTS.highlight, align: "right", letterSpacing: 10 })[1];
  assert.ok(Math.abs(spaced.x + spaced.width - (102 - 10 * 25.4 / 72)) < 1e-9, "nothing is drawn in the space after the last letter");
  assert.ok(bands({ highlight: EFFECTS.highlight, uppercase: true })[0].height < first.height, "capitals have no tails");
  assert.deepEqual(bands({ highlight: EFFECTS.highlight, content: { kind: "literal", text: "" } }), []);

  const { start, end } = coverLineGradientEm(layer({}));
  assert.ok(start > 0 && end < 1.1 && Math.abs(end - start - 0.686) < 1e-9);

  const plain = coverElementAreaMm(layer({ fontSize: 10 }));
  for (const effect of [{ outline: EFFECTS.outline }, { offsetShadow: EFFECTS.offsetShadow }, { highlight: { ...EFFECTS.highlight, padding: 6 } }, { shadow: true }]) {
    const area = coverElementAreaMm(layer({ fontSize: 10, ...effect }));
    assert.ok(area.width > plain.width && area.height > plain.height, JSON.stringify(effect));
  }
  assert.equal(coverTextLines(layer({}), resolveCoverTextLayout("Safety\nPolicy", layer({}), AUTHORED)).length, 2);
});

test("the preview draws the effects as text, and plain text as before", () => {
  const policy = makeSamplePolicy();
  const html = (element: object) => renderToStaticMarkup(React.createElement(CoverPage, { composition: cover(element), policy }));
  assert.match(html({}), />Safety\nPolicy<\/div>/);
  assert.match(html({ gradient: EFFECTS.gradient }), /background-clip:text/);
  assert.equal(html({ gradient: EFFECTS.gradient }).match(/>Safety</g)?.length, 1);
  assert.match(html({ outline: EFFECTS.outline, hollow: true }), /-webkit-text-fill-color:transparent/);
  assert.match(html({ offsetShadow: EFFECTS.offsetShadow }), /text-shadow:[^;"]+ 0 #FF0000/);
  assert.match(html({ outline: EFFECTS.outline, offsetShadow: EFFECTS.offsetShadow }), /aria-hidden="true"[^>]*color:#FF0000/, "an outline would cast its shadow over the letters");
  assert.equal(html({ highlight: EFFECTS.highlight }).match(/background-color:#FFFF00/g)?.length, 2);
});

test("an AI cover nobody edited follows the company's brand; an edited one prints as saved", () => {
  const withoutLogo = makeSamplePolicy();
  withoutLogo.company = { ...withoutLogo.company, companyLogo: undefined };
  const withLogo = { ...withoutLogo, company: { ...withoutLogo.company, companyLogo: "data:image/png;base64,AAAA" } };
  const name = { ...text, id: "brand", height: 8, content: { kind: "binding", binding: "companyName" } };
  const logo = { id: "brand", type: "logo", x: 20, y: 20, width: 40, height: 20, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, fit: "contain", focalPoint: { x: 50, y: 50 }, altText: "Company logo" };
  const kinds = (policy: Policy, element: object, generated?: true) => {
    const composition = cover({}, { elements: [element], generated });
    const printed = buildDocumentRenderModel({ ...policy, coverComposition: undefined, aiCoverComposition: composition, activeCoverVariant: "ai" }).cover.composition!.elements;
    assert.deepEqual(toAuthoredCover(policy, composition).elements, printed);
    return printed.map((item) => item.type === "text" ? coverTextValue(policy, item) : item.type);
  };
  assert.deepEqual(kinds(withLogo, name, true), ["logo"]);
  assert.deepEqual(kinds(withoutLogo, logo, true), [withoutLogo.company.name]);
  assert.deepEqual(kinds(withLogo, logo, true), ["logo"]);
  assert.deepEqual(kinds(withLogo, name), [withLogo.company.name]);
  assert.deepEqual(kinds(withoutLogo, logo), ["logo"]);
  assert.deepEqual(kinds(withoutLogo, { ...logo, assetId: "own" }, true), ["logo"], "a logo of its own stays");
});

test("Word draws authored cover text with the PDF's weight and optical size", async () => {
  for (const family of TYPST_FONT_FAMILIES) {
    const font = coverWordFont(family, true, false, 40)!;
    for (const file of [font.regular, font.bold]) assert.ok(existsSync(`public/fonts/typst/${file}`), `${file}: run scripts/build-cover-word-fonts.py`);
  }
  assert.equal(coverWordFont("Fraunces", false, false, 45)?.name, "Fraunces Opsz 60");
  assert.equal(coverWordFont("Archivo", false, false, 45), undefined);
  assert.equal(coverWordFont("Lato", true, false, 45), undefined);

  const policy = { ...makeSamplePolicy(), aiCoverComposition: undefined, activeCoverVariant: "manual" as const, coverComposition: cover({ fontFamily: "Archivo" }) };
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const table = await zip.file("word/fontTable.xml")!.async("string");
  const entry = /<w:font w:name="Archivo Cover">.*?<\/w:font>/.exec(table)![0];
  assert.match(entry, /<w:altName w:val="Archivo"\/><w:embedRegular [^>]+\/><w:embedBold /);
  const rels = await zip.file("word/_rels/fontTable.xml.rels")!.async("string");
  for (const [, id] of entry.matchAll(/r:id="([^"]+)"/g)) assert.ok(zip.file(`word/${new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`).exec(rels)![1]}`));
  assert.match(await zip.file("word/document.xml")!.async("string"), /w:ascii="Archivo Cover"/);
});
