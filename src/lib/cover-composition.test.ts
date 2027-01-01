import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import JSZip from "jszip";
import { existsSync } from "node:fs";
import { COVER_BACKGROUND_OVERSCAN, COVER_FONT_FAMILIES, COVER_MAX_ELEMENTS, coverAssetIdFromReference, coverDetailLines, coverTextValue, formatCoverDate, getActiveCoverComposition, getActiveCoverVariant, getCoverBindingValue, getCoverTextPresentation, hasExternalCoverAssets, normalizeCoverComposition, normalizePolicyCovers, stripExternalActiveCoverAssets } from "./cover-composition";
import { initialPolicy, makeSamplePolicy } from "./store";
import { savedAICover } from "../scripts/saved-ai-cover";
import { buildDocumentRenderModel } from "./document-render-model";
import { coverElementAreaMm, coverGradientLine, coverShapeGeometry, createCoverCompositionSvg, drawnCoverTextRows, measureCoverTextMm, resolveCoverTextLayout } from "./cover-renderer";
import { COVER_FONT_METRICS } from "./cover-font-metrics";
import { renderCoverLayers, renderCoverRaster } from "./cover-raster";
import { withTrimmedCoverLogos } from "./running-logo";
import { rememberLogoSize } from "./logo-artwork";
import { AI_COVER_BRAND_GROUP_ID, AI_COVER_LOGO_PLATE_ID } from "./ai/cover";
import { toAuthoredCover } from "./authored-cover";
import { generateDocx } from "./docx/generate";
import { DOCUMENT_FONT_ALIASES, DOCUMENT_FONT_FAMILIES } from "./document-fonts";
import { typstFontFamily } from "./typst/fonts";
import type { CoverComposition, CoverElement, CoverShapeElement, CoverTextElement } from "./types";

test("cover SVG crops narrow white edges while preserving intentional contain letterboxing", async () => {
  const backgroundSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="210" height="297"><rect width="210" height="297" fill="#176B45"/><rect width="0.6" height="297" fill="#fff"/><rect x="209.4" width="0.6" height="297" fill="#fff"/></svg>';
  const baseComposition = {
    schemaVersion: 1,
    sourceTemplateId: "custom",
    background: { color: "#176B45", assetId: `data:image/svg+xml;base64,${Buffer.from(backgroundSvg).toString("base64")}`, fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [{ id: "fixed-title", type: "text", x: 12, y: 34, width: 80, height: 20, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, content: { kind: "literal", text: "Title" }, fontFamily: "Arial", fontSize: 20, color: "#FFFFFF", bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2, letterSpacing: 0 }],
  } as const;
  const policy = initialPolicy("environmental");
  const backgroundPng = await sharp(Buffer.from(backgroundSvg)).resize(2100, 2970).png().toBuffer();
  const cover = normalizeCoverComposition({ ...baseComposition, background: { ...baseComposition.background, assetId: `data:image/png;base64,${backgroundPng.toString("base64")}` } })!;
  const coverSvg = createCoverCompositionSvg(policy, cover, { width: 2100, height: 2970 });
  const rendered = await sharp(Buffer.from(coverSvg)).resize(2100, 2970).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const sample = (x: number) => [...rendered.data.subarray((Math.floor(rendered.info.height / 2) * rendered.info.width + x) * rendered.info.channels, (Math.floor(rendered.info.height / 2) * rendered.info.width + x) * rendered.info.channels + 3)];
  assert.deepEqual(sample(0), [23, 107, 69]);
  assert.deepEqual(sample(rendered.info.width - 1), [23, 107, 69]);
  assert.match(coverSvg, /translate\(12 34\)/, "overscan must not move editable cover layers");

  const narrowPng = await sharp({ create: { width: 160, height: 297, channels: 3, background: { r: 23, g: 107, b: 69 } } }).png().toBuffer();
  const containComposition = normalizeCoverComposition({ ...baseComposition, background: { ...baseComposition.background, color: "#FFFFFF", assetId: `data:image/png;base64,${narrowPng.toString("base64")}`, fit: "contain" } })!;
  const containSvg = createCoverCompositionSvg(policy, containComposition, { width: 2100, height: 2970 });
  const contained = await sharp(Buffer.from(containSvg)).resize(2100, 2970).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const left = [...contained.data.subarray(Math.floor(contained.info.height / 2) * contained.info.width * contained.info.channels, Math.floor(contained.info.height / 2) * contained.info.width * contained.info.channels + 3)];
  assert.deepEqual(left, [255, 255, 255], "small overscan retains intentional contain letterboxing for a narrow source");
  assert.equal(COVER_BACKGROUND_OVERSCAN, 1.02);
});

test("normalizes a cover scene and clamps geometry", () => {
  const result = normalizeCoverComposition({ schemaVersion: 1, sourceTemplateId: "standard-pack", background: { color: "#fff" }, elements: [{ id: "a", type: "text", x: -10, y: 999, width: 999, height: 0, rotation: 900, opacity: 2, zIndex: 4, content: { kind: "literal", text: "hello" } }] });
  assert.equal(result?.elements.length, 1);
  assert.equal(result?.elements[0].x, 0);
  assert.equal(result?.elements[0].y, 297 - 1);
  assert.equal(result?.elements[0].rotation, 180);
  assert.equal(result?.background.color, "#FFFFFF");
});

test("normalizes old compositions with media aspect locking defaults", () => {
  const result = normalizeCoverComposition({ schemaVersion: 1, elements: [
    { id: "old-text", type: "text", content: { kind: "literal", text: "Text" } },
    { id: "old-logo", type: "logo", focalPoint: { x: 50, y: 50 }, altText: "Logo" },
  ] });
  assert.equal(result?.elements.find((element) => element.id === "old-text")?.aspectLocked, false);
  assert.equal(result?.elements.find((element) => element.id === "old-logo")?.aspectLocked, true);
});

test("removes the retired AI cover readability panel while preserving editable layers", () => {
  const result = normalizeCoverComposition({ schemaVersion: 1, sourceTemplateId: "ai-generated", background: { color: "#FFFFFF", assetId: "art" }, elements: [
    { id: "ai-cover-metadata-backdrop", type: "image", assetId: "white-panel" },
    { id: "ai-cover-policyTitle", type: "text", content: { kind: "literal", text: "Policy" } },
  ] });
  assert.equal(result?.elements.some((element) => element.id === "ai-cover-metadata-backdrop"), false);
  assert.equal(result?.elements.some((element) => element.id === "ai-cover-policyTitle"), true);
});

test("saved template covers drop the retired motif artwork and keep everything else", () => {
  const result = normalizeCoverComposition({ schemaVersion: 1, sourceTemplateId: "standard-pack", background: { color: "#FFFFFF" }, elements: [
    { id: "cover-template-art", type: "image", assetId: "data:image/svg+xml;base64,PHN2Zy8+", zIndex: 1 },
    { id: "cover-metadata-rule", type: "image", assetId: "data:image/svg+xml;base64,PHN2Zy8+", zIndex: 8 },
    { id: "cover-policy-title", type: "text", content: { kind: "binding", binding: "policyTitle" }, zIndex: 10 },
  ] });
  assert.deepEqual(result?.elements.map((element) => element.id), ["cover-metadata-rule", "cover-policy-title"]);
});

test("AI cover text presentation preserves saved styles and adds only the contrast shadow", () => {
  const composition = normalizeCoverComposition({ schemaVersion: 1, sourceTemplateId: "ai-generated", background: { color: "#FFFFFF", assetId: "art" }, elements: [
    { id: "ai-cover-policyTitle", type: "text", fontFamily: "Arial", fontSize: 20, color: "#315C49", bold: false, letterSpacing: 0.25, content: { kind: "literal", text: "Policy" } },
  ] })!;
  const title = composition.elements.find((element) => element.type === "text")!;
  const presentation = getCoverTextPresentation(title, composition);

  assert.equal(title.color, "#315C49");
  assert.equal(presentation.color, "#315C49");
  assert.equal(presentation.fontSize, 20);
  assert.equal(presentation.bold, false);
  assert.equal(presentation.fontFamily, "Arial");
  assert.equal(presentation.letterSpacing, 0.25);
  assert.ok(presentation.textShadow);
});

test("shared cover text layout wraps inside the box and shrinks only when its height requires it", () => {
  const element = normalizeCoverComposition({ schemaVersion: 1, sourceTemplateId: "ai-generated", elements: [{
    id: "ai-cover-policyTitle", type: "text", x: 20, y: 20, width: 42, height: 18, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false,
    content: { kind: "literal", text: "Labour & Human Rights Policy" }, fontFamily: "Arial", fontSize: 32, color: "#27C5EC", bold: false, italic: false, underline: false, align: "right", lineHeight: 1.08, letterSpacing: 0,
  }] })!.elements[0];
  assert.equal(element.type, "text");
  if (element.type !== "text") return;

  const layout = resolveCoverTextLayout("Labour & Human Rights Policy", element, { sourceTemplateId: "ai-generated" });
  assert.ok(layout.lines.length > 1);
  assert.ok(layout.presentation.fontSize < element.fontSize);
  assert.ok(layout.lines.length * layout.presentation.fontSize * (25.4 / 72) * element.lineHeight <= element.height);
  assert.equal(layout.presentation.color, element.color);
  assert.equal(layout.presentation.fontFamily, element.fontFamily);
});

test("rejects unknown schema and preserves live bindings", () => {
  assert.equal(normalizeCoverComposition({ schemaVersion: 99 }), undefined);
  const policy = initialPolicy("environmental");
  policy.company.name = "Example Ltd";
  policy.company.revNum = "04";
  assert.equal(getCoverBindingValue(policy, "companyName"), "Example Ltd");
  assert.equal(getCoverBindingValue(policy, "revision"), "04");
});

test("limits uploaded image layers while retaining text layers", () => {
  const result = normalizeCoverComposition({ schemaVersion: 1, elements: [...Array.from({ length: 14 }, (_, index) => ({ id: `image-${index}`, type: "image", assetId: `asset-${index}` })), { id: "text", type: "text", content: { kind: "literal", text: "keep" } }] });
  assert.equal(result?.elements.filter((element) => element.type === "image").length, 12);
  assert.equal(result?.elements.some((element) => element.type === "text"), true);
});

test("older policies default to the manual cover and selected AI covers stay independent", () => {
  const policy = initialPolicy("environmental");
  const manual = normalizeCoverComposition({ schemaVersion: 1, sourceTemplateId: "custom", background: { color: "#FFFFFF" }, elements: [] })!;
  const ai = normalizeCoverComposition({ schemaVersion: 1, sourceTemplateId: "ai-generated", background: { color: "#FFFFFF", assetId: "data:image/png;base64,art" }, elements: [] })!;
  const normalized = normalizePolicyCovers({ ...policy, coverComposition: manual, aiCoverComposition: ai });

  assert.equal(getActiveCoverVariant(policy), "manual");
  assert.deepEqual(getActiveCoverComposition(normalized), manual);
  assert.equal(getActiveCoverVariant({ ...normalized, activeCoverVariant: "ai" }), "ai");
  assert.deepEqual(getActiveCoverComposition({ ...normalized, activeCoverVariant: "ai" }), ai);
  assert.equal(buildDocumentRenderModel({ ...normalized, activeCoverVariant: "ai" }).cover.variant, "ai");
  const projectedAI = buildDocumentRenderModel({ ...normalized, activeCoverVariant: "ai" }).cover.composition!;
  assert.deepEqual(getActiveCoverComposition({ ...normalized, activeCoverVariant: "ai" }), ai);
  assert.deepEqual(projectedAI.elements.filter(element => element.type === "text").map(element => element.type === "text" ? element.content.kind === "binding" ? element.content.binding : element.content.text : ""), ["companyName", "policyTitle", "revision"], "the starter policy has a revision and no effective date yet");
  assert.deepEqual(ai.elements, [], "display projection must not mutate the saved AI composition");
  assert.equal(hasExternalCoverAssets({ ...normalized, activeCoverVariant: "ai" }), false);
  assert.equal(hasExternalCoverAssets({ ...normalized, activeCoverVariant: "ai", aiCoverComposition: { ...ai, background: { ...ai.background, assetId: "asset-id" } } }), true);
});

test("missing auth strips only unresolved active cover assets from an export copy", () => {
  const policy = initialPolicy("environmental");
  const manual = normalizeCoverComposition({ schemaVersion: 1, sourceTemplateId: "custom", background: { color: "#FFFFFF", assetId: "manual-asset" }, elements: [] })!;
  const ai = normalizeCoverComposition({ schemaVersion: 1, sourceTemplateId: "ai-generated", background: { color: "#FFFFFF", assetId: "ai-asset" }, elements: [
    { id: "ai-image", type: "image", assetId: "image-asset" },
    { id: "ai-logo", type: "logo" },
    { id: "ai-title", type: "text", content: { kind: "literal", text: "Keep this title" } },
  ] })!;
  const exportCopy = stripExternalActiveCoverAssets({ ...policy, company: { ...policy.company, companyLogo: "logo-asset" }, coverComposition: manual, aiCoverComposition: ai, activeCoverVariant: "ai" });

  assert.equal(exportCopy.company.companyLogo, undefined);
  assert.equal(exportCopy.aiCoverComposition?.background.assetId, undefined);
  assert.equal(exportCopy.aiCoverComposition?.elements.some((element) => element.type === "text"), true);
  assert.equal(exportCopy.aiCoverComposition?.elements.some((element) => element.type === "image" || element.type === "logo"), false);
  assert.equal(exportCopy.coverComposition?.background.assetId, "manual-asset");
  assert.equal(ai.background.assetId, "ai-asset");
});

test("cover asset references normalize browser endpoint URLs for server-side export", () => {
  assert.equal(coverAssetIdFromReference("cover-asset-id"), "cover-asset-id");
  assert.equal(coverAssetIdFromReference("/api/policycraft/cover-assets/cover-asset-id"), "cover-asset-id");
  assert.equal(coverAssetIdFromReference("/api/policycraft/cover-assets/cover-asset-id?orgId=42"), "cover-asset-id");
  assert.equal(coverAssetIdFromReference("/api/policycraft/cover-assets/cover%2Fasset"), "cover/asset");
  assert.equal(coverAssetIdFromReference("data:image/png;base64,abc"), "data:image/png;base64,abc");
});

test("browser endpoint cover assets remain eligible for authenticated export resolution", () => {
  const policy = initialPolicy("environmental");
  const ai = normalizeCoverComposition({ schemaVersion: 1, sourceTemplateId: "ai-generated", background: { color: "#FFFFFF", assetId: "/api/policycraft/cover-assets/cover-asset-id" }, elements: [] })!;
  assert.equal(hasExternalCoverAssets({ ...policy, aiCoverComposition: ai, activeCoverVariant: "ai" }), true);
});

const bounds = { rotation: 0, opacity: 1, visible: true, locked: false };
const textLayer = { ...bounds, type: "text" as const, fontFamily: "Public Sans", fontSize: 12, color: "#112233", bold: false, italic: false, underline: false, align: "left" as const, lineHeight: 1.2, letterSpacing: 0 };
const cover = (input: Record<string, unknown>) => normalizeCoverComposition({ schemaVersion: 1, sourceTemplateId: "custom", background: { color: "#FFFFFF" }, ...input })!;
const byId = (composition: CoverComposition, id: string) => composition.elements.find((element) => element.id === id);
const detailedPolicy = () => {
  const policy = initialPolicy("environmental");
  policy.company = { ...policy.company, name: "Example Ltd", companyLogo: "", effectiveDate: "2025-01-15", revNum: "01" };
  policy.featureImage = undefined;
  return policy;
};

test("an older cover normalises without any of the new fields and keeps its 40 layer cap", () => {
  const old = cover({ elements: [
    { id: "t", type: "text", x: 200, width: 60, content: { kind: "binding", binding: "effectiveDate" } },
    { id: "i", type: "image", assetId: "a" },
  ] });
  assert.deepEqual(Object.keys(old), ["schemaVersion", "sourceTemplateId", "background", "elements"]);
  assert.deepEqual(Object.keys(old.background), ["color", "fit", "focalPoint"]);
  assert.deepEqual(byId(old, "t"), { x: 150, y: 20, width: 60, height: 30, aspectLocked: false, rotation: 0, opacity: 1, zIndex: 0, visible: true, locked: false, id: "t", type: "text", content: { kind: "binding", binding: "effectiveDate" }, fontFamily: "Arial", fontSize: 16, color: "#1D2822", bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2, letterSpacing: 0 });
  assert.deepEqual(byId(old, "i"), { x: 20, y: 20, width: 50, height: 30, aspectLocked: true, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, id: "i", type: "image", assetId: "a", fit: "contain", focalPoint: { x: 50, y: 50 }, altText: "Cover image" });
  const many = Array.from({ length: 100 }, (_, index) => ({ id: `t${index}`, type: "text" }));
  assert.equal(cover({ elements: many }).elements.length, 40);
  assert.equal(cover({ authored: true, elements: many }).elements.length, COVER_MAX_ELEMENTS);
});

test("authored covers keep every new property and let layers bleed as long as their centre is on the page", () => {
  const input = {
    authored: true,
    background: { color: "#ffffff", gradient: { from: "#aabbcc", to: "#000000", angle: 45 }, overlay: { color: "#102030", opacity: 0.5, from: "bottom" } },
    elements: [
      { ...bounds, id: "s", type: "shape", shape: "rectangle", name: " Band ", groupId: "g1", x: -150, y: -400, width: 300, height: 500, fill: null, gradient: { from: "#112233", to: "#445566", angle: 90 }, stroke: "#abcdef", strokeWidth: 2, cornerRadius: 4 },
      { ...textLayer, id: "t", x: 10, y: 10, width: 50, height: 10, content: { kind: "binding", binding: "effectiveDate", prefix: "From ", dateFormat: "long" }, uppercase: true, verticalAlign: "bottom", shadow: true },
      { ...bounds, id: "i", type: "image", assetId: "a", cornerRadius: 5 },
    ],
  };
  const result = cover(input);
  assert.equal(result.authored, true);
  assert.deepEqual(result.background.gradient, { from: "#AABBCC", to: "#000000", angle: 45 });
  assert.deepEqual(result.background.overlay, { color: "#102030", opacity: 0.5, from: "bottom" });
  const shape = byId(result, "s") as CoverShapeElement;
  assert.deepEqual([shape.x, shape.y, shape.width, shape.height], [-150, -210, 300, 420]);
  assert.deepEqual([shape.name, shape.groupId, shape.fill, shape.stroke, shape.cornerRadius, shape.gradient?.angle, shape.aspectLocked], ["Band", "g1", null, "#ABCDEF", 4, 90, false]);
  const text = byId(result, "t") as CoverTextElement;
  assert.deepEqual(text.content, { kind: "binding", binding: "effectiveDate", prefix: "From ", dateFormat: "long" });
  assert.deepEqual([text.uppercase, text.verticalAlign, text.shadow], [true, "bottom", true]);
  assert.equal((byId(result, "i") as { cornerRadius?: number }).cornerRadius, 5);
  assert.deepEqual(normalizeCoverComposition(result), result, "normalising twice changes nothing");
  const invalid = cover({ authored: true, background: { gradient: { from: "red", to: "#000000" }, overlay: {} }, elements: [{ id: "x", type: "shape", shape: "star" }] });
  assert.equal(invalid.background.gradient, undefined);
  assert.equal(invalid.background.overlay, undefined);
  assert.equal((invalid.elements[0] as CoverShapeElement).shape, "rectangle");
});

test("cover text resolves prefix, date format and capitals the same way everywhere", () => {
  const policy = detailedPolicy();
  const value = (content: CoverTextElement["content"], uppercase?: boolean) => coverTextValue(policy, { content, uppercase });
  assert.equal(value({ kind: "binding", binding: "effectiveDate" }), "2025-01-15");
  assert.equal(value({ kind: "binding", binding: "effectiveDate", dateFormat: "short", prefix: "Effective date: " }), "Effective date: 15-01-2025");
  assert.equal(value({ kind: "binding", binding: "effectiveDate", dateFormat: "long" }, true), "15 JANUARY 2025");
  assert.equal(value({ kind: "binding", binding: "nextReview", prefix: "Next review: " }), policy.company.reviewDate ? `Next review: ${policy.company.reviewDate}` : "");
  assert.equal(formatCoverDate("2025-02-30", "short"), "2025-02-30");
  assert.equal(formatCoverDate("Spring 2025", "long"), "Spring 2025");
  assert.deepEqual(coverDetailLines(policy).map((line) => line.text), ["Effective date: 15-01-2025", "Revision no.: 01"]);
  policy.company.effectiveDate = "";
  assert.deepEqual(coverDetailLines(policy).map((line) => line.text), ["Revision no.: 01"]);
});

test("every cover font has a face in the browser, Typst and Word", () => {
  assert.equal(new Set(COVER_FONT_FAMILIES).size, COVER_FONT_FAMILIES.length);
  for (const family of COVER_FONT_FAMILIES) {
    const drawn = DOCUMENT_FONT_ALIASES[family] ?? family;
    assert.ok(DOCUMENT_FONT_FAMILIES.includes(family), `${family} has no browser face`);
    assert.equal(typstFontFamily(family, "Inter"), drawn);
    assert.ok(existsSync(`public/fonts/word/${drawn.toLowerCase().replaceAll(" ", "-")}-regular.ttf`), `${family} has no Word face`);
  }
});

test("authored text keeps its size and reports how tall it is", () => {
  const element = byId(cover({ authored: true, elements: [{ ...textLayer, id: "t", x: 20, y: 20, width: 42, height: 18, fontSize: 32, content: { kind: "literal", text: "" } }] }), "t") as CoverTextElement;
  const grown = resolveCoverTextLayout("Labour & Human Rights Policy", element, { sourceTemplateId: "ai-generated", authored: true });
  assert.equal(grown.presentation.fontSize, 32);
  assert.equal(grown.presentation.textShadow, undefined, "an authored cover ignores its source template");
  assert.ok(grown.contentHeightMm > element.height);
  assert.equal(grown.offsetMm, 0);
  const roomy = { ...element, height: 100, fontSize: 10, verticalAlign: "bottom" as const, shadow: true };
  const bottom = resolveCoverTextLayout("One", roomy, { sourceTemplateId: "custom", authored: true });
  assert.ok(Math.abs(bottom.offsetMm + bottom.contentHeightMm - 100) < 1e-9);
  assert.ok(Math.abs(resolveCoverTextLayout("One", { ...roomy, verticalAlign: "middle" }, { sourceTemplateId: "custom", authored: true }).offsetMm - bottom.offsetMm / 2) < 1e-9);
  assert.ok(bottom.presentation.textShadow);
  assert.equal(resolveCoverTextLayout(Array(60).fill("a").join("\n"), element, { sourceTemplateId: "custom", authored: true }).lines.length, 60);
});

test("shape outlines stay inside the box and gradients follow CSS angles", () => {
  const shape = (patch: Partial<CoverShapeElement>) => ({ ...bounds, id: "s", type: "shape", x: 0, y: 0, width: 40, height: 30, zIndex: 0, shape: "rectangle", fill: "#000000", stroke: "#000000", strokeWidth: 72 / 25.4 * 2, cornerRadius: 0, ...patch }) as CoverShapeElement;
  const rect = coverShapeGeometry(shape({ cornerRadius: 5 }));
  assert.ok(rect.kind === "rect");
  assert.deepEqual([rect.x, rect.width, rect.height, rect.radius, rect.strokeMm].map((value) => Math.round(value * 1000) / 1000), [1, 38, 28, 4, 2]);
  const triangle = coverShapeGeometry(shape({ shape: "triangle" }));
  assert.ok(triangle.kind === "polygon");
  assert.deepEqual(triangle.points.map((point) => point.map((value) => Math.round(value * 1000) / 1000))[1], [1, 29]);
  assert.deepEqual(coverShapeGeometry(shape({ shape: "triangle", stroke: null })), { kind: "polygon", points: [[0, 0], [0, 30], [40, 30]], strokeMm: 0 });
  const line = coverGradientLine({ from: "#000000", to: "#FFFFFF", angle: 90 }, 40, 30);
  assert.deepEqual(Object.values(line).map((value) => Math.round(value)), [0, 15, 40, 15]);
});

const overlaps = (a: CoverElement, b: CoverElement) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test("covers that are not authored print the effective date and revision clear of the title, brand and edges", () => {
  for (const [titleY, brandY, align] of [[30, 12, "left"], [240, 200, "right"], [120, 100, "center"], [200, 260, "left"]] as const) {
    const policy = detailedPolicy();
    policy.activeCoverVariant = "ai";
    policy.aiCoverComposition = cover({ sourceTemplateId: "ai-generated", elements: [
      { ...textLayer, id: "ai-cover-policyTitle", x: 20, y: titleY, width: 120, height: 45, fontSize: 30, align, content: { kind: "binding", binding: "policyTitle" } },
      { ...textLayer, id: "ai-cover-brand", x: 20, y: brandY, width: 80, height: 12, align, color: "#ABCDEF", fontFamily: "Fraunces", content: { kind: "binding", binding: "companyName" } },
    ] });
    const printed = buildDocumentRenderModel(policy).cover.composition!;
    const details = ["cover-effective-date", "cover-revision"].map((id) => byId(printed, id) as CoverTextElement);
    const title = byId(printed, "ai-cover-policyTitle") as CoverTextElement;
    const titleText = { ...title, height: resolveCoverTextLayout(coverTextValue(policy, title), title, printed).contentHeightMm };
    assert.deepEqual(details.map((element) => coverTextValue(policy, element)), ["Effective date: 15-01-2025", "Revision no.: 01"]);
    for (const detail of details) {
      assert.equal(detail.color, "#ABCDEF");
      assert.equal(detail.fontFamily, "Fraunces");
      assert.equal(detail.align, align);
      assert.ok(detail.x >= 12 && detail.x + detail.width <= 198 && detail.y >= 12 && detail.y + detail.height <= 285, `inside the page at title ${titleY}`);
      assert.equal(overlaps(detail, titleText), false, `clear of the title at ${titleY}`);
      if (titleY !== 200) assert.equal(overlaps(detail, byId(printed, "ai-cover-brand")!), false, `clear of the brand at ${titleY}`);
      const layout = resolveCoverTextLayout(coverTextValue(policy, detail), detail, printed);
      assert.equal(layout.lines.length, 1);
      assert.equal(layout.presentation.fontSize, detail.fontSize);
      assert.ok(layout.presentation.textShadow);
    }
    policy.company.effectiveDate = "";
    policy.company.revNum = "";
    assert.equal(buildDocumentRenderModel(policy).cover.composition!.elements.length, 2);
  }
});

test("the standard cover converts to linked layers in reading order with both details", () => {
  const policy = detailedPolicy();
  const result = toAuthoredCover(policy);
  assert.deepEqual(result.elements.map((element) => element.id), ["cover-company-name", "cover-policy-title", "cover-effective-date", "cover-revision"]);
  assert.equal(result.authored, true);
  result.elements.reduce((above, element) => { assert.ok(element.y >= above.y + above.height - 0.02, `${element.id} starts below ${above.id}`); return element; });
  assert.ok(result.elements.every((element) => element.type !== "text" || element.content.kind === "binding"));
  assert.equal(byId(result, "cover-effective-date")?.groupId, byId(result, "cover-revision")?.groupId);
  assert.deepEqual(buildDocumentRenderModel({ ...policy, coverComposition: result }).cover.composition, result);
  const logo = byId(toAuthoredCover({ ...policy, company: { ...policy.company, companyLogo: "logo-asset" } }), "cover-logo");
  assert.ok(logo?.type === "logo" && logo.assetId === undefined);
  // The title sits below the logo as drawn, not below the tallest logo allowed.
  const logoCover = (companyLogo: string) => toAuthoredCover({ ...policy, company: { ...policy.company, companyLogo } }).elements;
  rememberLogoSize("/api/policycraft/cover-assets/wide-logo?organizationId=1", { width: 800, height: 100 });
  rememberLogoSize("tiny-logo", { width: 20, height: 10 });
  const [tall, wide, tiny] = ["logo-asset", "wide-logo", "tiny-logo"].map(logoCover);
  assert.ok(Math.abs(wide[0].width / wide[0].height - 8) < 0.02);
  assert.ok(wide[1].y < tall[1].y);
  assert.deepEqual([tiny[0].width, tiny[0].height], [5.29, 2.65], "a small logo is not enlarged");
  const withImage = toAuthoredCover({ ...policy, featureImage: { dataUrl: "data:image/png;base64,AA==", mimeType: "image/png", width: 10, height: 10, placement: "cover", focalPosition: { x: 10, y: 20 }, altText: "Hills" } as never });
  if (buildDocumentRenderModel(policy).theme.imageSupport.includes("cover")) assert.equal(withImage.elements[0].type, "image");
});

test("the date and revision stay clear of a title that breaks into more lines than estimated", async () => {
  const policy = detailedPolicy();
  policy.activeCoverVariant = "ai";
  for (const [policyType, titleFont, rows] of [["environmental", "Libre Caslon Text", 2], ["environmental", "Fraunces", 1], ["labour-human-rights", "Fraunces", 3], ["labour-human-rights", "Libre Caslon Text", 3]] as const) {
    const saved = savedAICover("art", { titleFont });
    // The first AI covers were saved without the two lines.
    for (const composition of [saved, { ...saved, elements: saved.elements.filter((element) => element.groupId !== "cover-details") }]) {
      const example = { ...policy, policyType, aiCoverComposition: composition };
      const printed = buildDocumentRenderModel(example).cover.composition!;
      const title = byId(printed, "ai-cover-policyTitle") as CoverTextElement;
      const label = `${policyType} in ${titleFont}`;
      const { lines, rowMm } = drawnCoverTextRows(title, resolveCoverTextLayout(coverTextValue(example, title), title, printed));
      const count = lines.length;
      assert.equal(count, rows, label);
      const bottom = title.y + count * rowMm, date = byId(printed, "cover-effective-date")!;
      assert.ok(date.y >= bottom + 2.99 && date.y <= bottom + 6, `${label}: ${date.y} under ${bottom}`);
      assert.deepEqual([title.x, title.width, title.height], [24, 126, 64], "the title itself prints as before");
      const opened = toAuthoredCover(example, composition), edited = byId(opened, "ai-cover-policyTitle") as CoverTextElement;
      assert.deepEqual(resolveCoverTextLayout(coverTextValue(example, edited), edited, opened).lines, lines, `${label}: opened in the editor`);
      // Word's lines are taller, so there the two lines go down with the title.
      const word = (await (await JSZip.loadAsync(await generateDocx(example))).file("word/document.xml")!.async("string"));
      const top = Number(word.match(/id="cover-text-cover-effective-date"[^>]*margin-top:([\d.]+)pt/)?.[1]) * 25.4 / 72;
      assert.ok(count === 1 ? Math.abs(top - date.y) < 0.02 : top > date.y + (count - 1) * 1.5, `${label}: ${top} in Word, ${date.y} elsewhere`);
    }
  }
});

test("the plate behind an AI cover's logo goes with the logo, and the name takes its place", () => {
  const plate = { ...bounds, id: AI_COVER_LOGO_PLATE_ID, groupId: AI_COVER_BRAND_GROUP_ID, type: "shape", shape: "rectangle", fill: "#FFFFFF", stroke: null, strokeWidth: 0, cornerRadius: 2, x: 20, y: 19, width: 70, height: 24, zIndex: 12 };
  const logo = { ...bounds, id: "ai-cover-logo", groupId: AI_COVER_BRAND_GROUP_ID, type: "logo", x: 23, y: 22, width: 110, height: 18, zIndex: 12, focalPoint: { x: 0, y: 50 } };
  const highlight = { color: "#12324A", padding: 1, radius: 0.6 };
  const detail = (extra: object = {}) => ({ ...textLayer, id: "cover-effective-date", groupId: "cover-details", x: 20, y: 150, width: 100, height: 8, zIndex: 40, content: { kind: "binding", binding: "effectiveDate" }, color: "#F4F1E8", ...extra });
  const made = (elements: object[], generated = true) => cover({ sourceTemplateId: "ai-generated", authored: true, ...(generated ? { generated: true } : {}), background: { color: "#FFFFFF", assetId: "art" }, elements });
  const printed = (composition: CoverComposition, companyLogo: string) => {
    const policy = detailedPolicy();
    policy.company.companyLogo = companyLogo;
    const model = buildDocumentRenderModel({ ...policy, aiCoverComposition: composition, activeCoverVariant: "ai" }).cover.composition!;
    assert.deepEqual(toAuthoredCover(policy, composition).elements, model.elements, "the editor opens what prints");
    return model;
  };

  const plated = made([plate, logo, detail({ highlight })]);
  assert.deepEqual(printed(plated, "logo-asset").elements, plated.elements, "with its logo nothing changes");
  const bare = printed(plated, "");
  assert.deepEqual(bare.elements.map((element) => element.type), ["text", "text"], "no plate and no logo");
  const name = byId(bare, "ai-cover-logo")!;
  assert.ok(name.type === "text" && name.content.kind === "binding" && name.content.binding === "companyName");
  assert.deepEqual([name.x, name.align, name.color, name.highlight], [20, "left", "#F4F1E8", highlight], "on the margin, looking like the detail lines");

  const plain = byId(printed(made([logo, detail()]), ""), "ai-cover-logo")!;
  assert.ok(plain.type === "text" && plain.x === 23 && plain.highlight === undefined, "without a plate the name stands where the logo did");
  const edited = made([plate, logo, detail({ highlight })], false);
  assert.deepEqual(printed(edited, "").elements, edited.elements, "a cover somebody edited prints as saved");
});

test("converting an older cover keeps what prints and hides the layers it dropped", () => {
  const policy = detailedPolicy();
  policy.company.companyLogo = "company-logo-asset";
  const old = cover({ sourceTemplateId: "ai-generated", background: { color: "#FFFFFF", assetId: "art" }, elements: [
    { ...textLayer, id: "ai-cover-policyTitle", x: 20, y: 60, width: 60, height: 20, fontSize: 40, content: { kind: "literal", text: "My own title" } },
    { ...bounds, id: "ai-cover-logo", type: "logo", x: 20, y: 20, width: 60, height: 20 },
    { ...textLayer, id: "text-1", x: 20, y: 200, width: 100, height: 20, content: { kind: "literal", text: "Never printed" } },
    { ...textLayer, id: "ai-cover-documentNumberLabel", x: 20, y: 240, width: 50, height: 8, content: { kind: "literal", text: "DOCUMENT NO." } },
    { ...textLayer, id: "cover-effective-date", x: 20, y: 250, width: 50, height: 8, content: { kind: "binding", binding: "effectiveDate" } },
  ] });
  const before = structuredClone(old);
  const printed = buildDocumentRenderModel({ ...policy, aiCoverComposition: old, activeCoverVariant: "ai" }).cover.composition!;
  const result = toAuthoredCover(policy, old);

  assert.deepEqual(old, before);
  assert.deepEqual(result.elements.filter((element) => element.visible).map((element) => element.id).sort(), printed.elements.map((element) => element.id).sort());
  assert.deepEqual(result.elements.filter((element) => !element.visible).map((element) => element.id).sort(), ["ai-cover-policyTitle-original", "text-1"]);
  const logo = byId(result, "ai-cover-logo");
  assert.ok(logo?.type === "logo" && logo.assetId === undefined, "the logo keeps following the company logo");
  for (const element of printed.elements) {
    const converted = byId(result, element.id)!;
    assert.deepEqual([converted.x, converted.y, converted.width, converted.zIndex], [element.x, element.y, element.width, element.zIndex]);
    if (element.type !== "text" || converted.type !== "text") continue;
    const was = resolveCoverTextLayout(coverTextValue(policy, element), element, printed);
    const now = resolveCoverTextLayout(coverTextValue(policy, converted), converted, result);
    assert.deepEqual(now.lines, was.lines);
    assert.ok(Math.abs(now.presentation.fontSize - was.presentation.fontSize) <= 0.01);
    assert.deepEqual([was.presentation.edge, now.presentation.edge, now.presentation.textShadow], [true, true, undefined], "the thin edge it prints with, not the soft shadow");
  }
  assert.deepEqual(toAuthoredCover(policy, result), result);
});

test("an authored cover prints exactly its visible layers", () => {
  const policy = detailedPolicy();
  policy.coverComposition = cover({ authored: true, sourceTemplateId: "standard-pack", elements: [
    { ...textLayer, id: "a", x: 5, y: 280, width: 100, height: 8, color: "#ABCDEF", content: { kind: "literal", text: "Mine" } },
    { ...textLayer, id: "b", x: 5, y: 5, width: 100, height: 8, visible: false, content: { kind: "literal", text: "Hidden" } },
  ] });
  assert.deepEqual(buildDocumentRenderModel(policy).cover.composition!.elements, policy.coverComposition.elements.filter((element) => element.id === "a"));
  assert.match(createCoverCompositionSvg(policy, policy.coverComposition), /Mine/);
});

const AUTHORED = { schemaVersion: 1, authored: true, sourceTemplateId: "custom" } as const;
const PLACED = { rotation: 0, opacity: 1, visible: true, locked: false };

test("every cover font has measured widths, and capitals and accents count at their real size", () => {
  for (const family of COVER_FONT_FAMILIES) assert.ok(COVER_FONT_METRICS[family], `${family}: run scripts/build-cover-font-metrics.py`);
  const width = (text: string, fontFamily: string, bold = false) => measureCoverTextMm(text, { fontFamily, bold, italic: false }, 72 / 25.4 * 10);
  // Arial's advance widths: M 833, i 222, W 944 thousandths of an em.
  assert.ok(Math.abs(width("MiW", "Arial") - (8.33 + 2.22 + 9.44)) < 0.03);
  assert.equal(width("É", "Arial"), width("E", "Arial"));
  assert.ok(width("ENVIRONMENTAL", "Montserrat", true) > width("ENVIRONMENTAL", "Arial", true));
  assert.ok(measureCoverTextMm("Quality", { fontFamily: "Georgia", bold: false, italic: true }, 20) > measureCoverTextMm("Quality", { fontFamily: "Georgia", bold: false, italic: false }, 20));
  assert.ok(width("\u65b9\u91dd", "Arial") > 0, "other scripts fall back to the estimate");
  const title = { fontFamily: "Source Serif 4", bold: true, italic: false };
  assert.ok(measureCoverTextMm("Procurement", title, 45) < measureCoverTextMm("Procurement", title, 9) * 5, "this font narrows at title sizes");
});

test("the cover SVG draws shapes, gradients, overlay and rounded pictures", () => {
  const composition = normalizeCoverComposition({
    ...AUTHORED,
    background: { color: "#FFFFFF", gradient: { from: "#112233", to: "#445566", angle: 90 }, overlay: { color: "#000000", opacity: 0.5, from: "bottom" } },
    elements: [
      { ...PLACED, id: "ring", type: "shape", shape: "ellipse", x: 10, y: 10, width: 40, height: 40, zIndex: 1, fill: null, stroke: "#FF0000", strokeWidth: 10 },
      { ...PLACED, id: "photo", type: "image", assetId: "data:image/png;base64,AA==", x: 60, y: 10, width: 40, height: 30, zIndex: 2, cornerRadius: 50 },
    ],
  })!;
  const svg = createCoverCompositionSvg(makeSamplePolicy(), composition);
  assert.match(svg, /<linearGradient id="cover-background"[^>]*x2="210" y2="148.5"><stop offset="0" stop-color="#112233"/);
  assert.match(svg, /<linearGradient id="cover-overlay" x1="0" x2="0" y1="1" y2="0"><stop offset="0" stop-color="#000000" stop-opacity="0.5"\/><stop offset=".7"/);
  assert.match(svg, /<ellipse[^>]*fill="none" stroke="#FF0000"/);
  assert.match(svg, /<rect width="40" height="30" rx="15"\/>/, "the radius stops at half the short side");
});

test("authored pictures are cropped at their exact focal point and layers at the page edge", async () => {
  // Ten stripes, each a different red: the crop shows which part of the picture was kept.
  const stripes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="100">${Array.from({ length: 10 }, (_, index) => `<rect x="${index * 100}" width="100" height="100" fill="rgb(${index * 25},0,0)"/>`).join("")}</svg>`);
  const assetId = `data:image/png;base64,${(await sharp(stripes).png().toBuffer()).toString("base64")}`;
  const image = { ...PLACED, id: "photo", type: "image", assetId, fit: "cover", focalPoint: { x: 20, y: 50 }, x: -10, y: 20, width: 20, height: 20, zIndex: 1 };
  const composition = normalizeCoverComposition({ ...AUTHORED, background: { color: "#FFFFFF" }, elements: [image] })!;
  const layer = (await renderCoverLayers(makeSamplePolicy(), composition, composition.elements))!;
  assert.equal(layer.x, 0);
  assert.ok(Math.abs(layer.width - 10) < 0.2, "the half off the page is not drawn");
  const { data, info } = await sharp(layer.png).raw().toBuffer({ resolveWithObject: true });
  // 20% of the 900 px that do not fit are cut off on the left, so the middle of the box is at 230 px.
  assert.ok(Math.abs(data[(Math.floor(info.height / 2) * info.width + 6) * info.channels] - 50) <= 3);
  const bleeding = (await renderCoverLayers(makeSamplePolicy(), composition, [{ ...composition.elements[0], x: 150, y: 250, width: 100, height: 100 }]))!;
  assert.ok(bleeding.x + bleeding.width > 210.02 && bleeding.y + bleeding.height > 297.02, "a bleeding layer must reach past the paper edge");
  const raster = await (await renderCoverRaster(makeSamplePolicy(), composition, { includeElements: true, includeText: false })).metadata();
  assert.deepEqual([raster.width, raster.height], [2480, 3508]);
});

test("the painted area of a layer covers its rotation and a thick line's stroke", () => {
  const [turned, line] = normalizeCoverComposition({ ...AUTHORED, background: {}, elements: [
    { ...PLACED, id: "turned", type: "logo", x: 50, y: 50, width: 40, height: 10, rotation: 90, zIndex: 1 },
    { ...PLACED, id: "line", type: "shape", shape: "line", stroke: "#000000", strokeWidth: 72, x: 10, y: 100, width: 100, height: 1, zIndex: 2 },
  ] })!.elements;
  const area = coverElementAreaMm(turned);
  assert.deepEqual([area.x, area.y, area.width, area.height].map(Math.round), [65, 35, 10, 40]);
  assert.ok(coverElementAreaMm(line).height >= 25.4);
});

test("only a logo that asks for it is exported without its padding", async () => {
  const art = await sharp({ create: { width: 200, height: 50, channels: 4, background: "#126845" } }).extend({ top: 40, bottom: 40, left: 40, right: 40, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const policy = { ...makeSamplePolicy() };
  policy.company = { ...policy.company, companyLogo: `data:image/png;base64,${art.toString("base64")}` };
  const logo = { ...PLACED, type: "logo", x: 10, y: 10, width: 40, height: 20 };
  policy.coverComposition = normalizeCoverComposition({ ...AUTHORED, background: {}, elements: [{ ...logo, id: "plain", zIndex: 1 }, { ...logo, id: "trimmed", trim: true, zIndex: 2 }] });
  const [plain, trimmed] = (await withTrimmedCoverLogos(policy)).coverComposition!.elements as { assetId?: string }[];
  assert.equal(plain.assetId, undefined);
  const { width, height } = await sharp(Buffer.from(trimmed.assetId!.split(",")[1], "base64")).metadata();
  assert.deepEqual([width, height], [200, 50]);
});

test("an AI cover prints its own detail lines where they were saved, unless the title has grown into them", () => {
  const policy = { ...makeSamplePolicy(), activeCoverVariant: "ai" as const, coverComposition: undefined };
  const cover = (y: number) => {
    const composition = savedAICover("data:image/png;base64,art");
    composition.elements = composition.elements.map((element) => element.groupId === "cover-details" && element.type === "text" ? { ...element, y: y + (element.id === "cover-revision" ? 6 : 0), color: "#ABCDEF" } : element);
    return buildDocumentRenderModel({ ...policy, aiCoverComposition: composition }).cover.composition!.elements.filter((element) => element.groupId === "cover-details");
  };
  const placed = cover(200);
  assert.equal(placed.length, 2);
  assert.equal(placed[0].y, 200);
  assert.equal(placed[0].type === "text" && placed[0].color, "#ABCDEF");
  assert.ok(cover(80)[0].y > 85, "never on top of the title");
});
