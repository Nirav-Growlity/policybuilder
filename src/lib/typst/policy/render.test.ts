import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { NodeCompiler } from "@myriaddreamin/typst-ts-node-compiler";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { savedAICover } from "../../../scripts/saved-ai-cover";
import { toAuthoredCover } from "../../authored-cover";
import { getCoverBindingValue } from "../../cover-composition";
import { applyCoverTextStyle } from "../../cover-text-styles";
import { getDocumentThemePatch } from "../../document-themes";
import { makeSamplePolicy } from "../../store";
import type { CoverTextElement, Policy } from "../../types";
import { mapHyphenGlyphs, queryPolicyTypstPages, renderPolicyTypstPdf } from "./render";
import { buildDocumentRenderModel } from "../../document-render-model";

async function pageTexts(pdf: Buffer) {
  const doc = await getDocument({ data: new Uint8Array(pdf), verbosity: 0 }).promise;
  const pages: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const items = (await (await doc.getPage(n)).getTextContent()).items as Array<{ str: string }>;
    pages.push(items.map((item) => item.str).join(""));
  }
  await doc.destroy();
  return pages;
}

test("the Typst policy PDF keeps a clean text layer and the running furniture", async () => {
  const policy = structuredClone(makeSamplePolicy());
  Object.assign(policy, getDocumentThemePatch("standard-pack"), { documentTheme: "standard-pack", showTableOfContents: true });
  const pdf = await renderPolicyTypstPdf(policy);
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  const pages = await pageTexts(pdf);
  const all = pages.join("\n");
  assert.ok(!all.includes("­"), "no soft hyphens reach the text layer");
  // Real hyphens survive copy even when hyphenation is used elsewhere on the page.
  assert.match(all, /year-on-year|third-party|2022-23/);
  assert.match(pages[0], /Environmental/);
  assert.match(pages[1], /Contents/);
  // The company name appears once on the cover (its brand line); the running header starts on page 2.
  const name = policy.company.name.slice(0, 12);
  assert.equal(pages[0].split(name).length - 1, 1, "the cover carries no running header");
  assert.ok(pages[1].includes(name), "page 2 carries the running header");
  assert.match(pages.at(-1)!, new RegExp(`Page\\s*${pages.length}\\s*/\\s*${pages.length}`));
});

const svgDataUrl = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

test("the AI cover outline copy stays out of the copied text", async () => {
  const policy = structuredClone(makeSamplePolicy());
  Object.assign(policy, getDocumentThemePatch("standard-pack"), { documentTheme: "standard-pack" });
  policy.activeCoverVariant = "ai";
  policy.aiCoverComposition = {
    schemaVersion: 1,
    sourceTemplateId: "ai-generated",
    background: { color: "#FFFFFF", assetId: svgDataUrl('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="28"><rect width="20" height="28" fill="#0F3D33"/></svg>'), fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [{
      id: "policy-title", type: "text", x: 20, y: 150, width: 170, height: 60, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false,
      content: { kind: "binding", binding: "policyTitle" }, fontFamily: "Arial", fontSize: 36, color: "#FFFFFF",
      bold: true, italic: false, underline: false, align: "left", lineHeight: 1.16, letterSpacing: 0,
    }],
  };
  const [cover] = await pageTexts(await renderPolicyTypstPdf(policy));
  assert.equal(cover.split(getCoverBindingValue(policy, "policyTitle")).length - 1, 1, "the title is copied once, without its outline copy");
});

test("the author signature is drawn in the acknowledgement", async () => {
  const policy = structuredClone(makeSamplePolicy());
  Object.assign(policy, getDocumentThemePatch("standard-pack"), { documentTheme: "standard-pack", showAcknowledgement: true });
  const signatureDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const unsigned = await renderPolicyTypstPdf(policy);
  const signed = await renderPolicyTypstPdf(policy, { displayName: "Priya Shah", date: "2026-10-20", signatureDataUrl });
  const images = (pdf: Buffer) => pdf.toString("latin1").split("/Subtype /Image").length - 1;
  assert.ok(images(signed) > images(unsigned), "the signature image is embedded");
  assert.match((await pageTexts(signed)).at(-1)!, /Acknowledgement Form/);
});

test("mapHyphenGlyphs rewrites only ToUnicode soft hyphen targets, in place", () => {
  // <0016> is an "n" that carried an unbroken soft hyphen into its cluster.
  const pdf = Buffer.from("stream <00AD> endstream 2 beginbfchar <0009> <00AD> <000A> <0070> <0016> <006E00AD> endbfchar", "latin1");
  const patched = mapHyphenGlyphs(pdf).toString("latin1");
  assert.equal(patched, "stream <00AD> endstream 2 beginbfchar <0009> <002D> <000A> <0070> <0016> <006E>     endbfchar");
  assert.equal(patched.length, pdf.length);
});

test("Source Serif text draws with the optical size Chromium uses for its px size", async () => {
  const policy = structuredClone(makeSamplePolicy());
  Object.assign(policy, getDocumentThemePatch("people-charter"), { documentTheme: "people-charter" });
  const fonts = new Set((await renderPolicyTypstPdf(policy)).toString("latin1").match(/\/BaseFont\s*\/[A-Z]{6}\+[\w.-]+/g)!.map((name) => name.split("+")[1]));
  // Body at 11 pt is 14.67 CSS px; the cover title (17 pt x 2.65) clamps to the axis maximum, 60.
  assert.ok(fonts.has("SourceSerif4Opsz14.67-Regular"), [...fonts].join(", "));
  assert.ok(fonts.has("SourceSerif4Opsz60-Bold"), [...fonts].join(", "));
});

test("the Typst page query and the contents page agree on where each section starts", async () => {
  for (const template of ["standard-pack", "executive-brief", "controlled-manual"] as const) {
    const policy = structuredClone(makeSamplePolicy());
    Object.assign(policy, getDocumentThemePatch(template), { documentTheme: template, showTableOfContents: true, showAcknowledgement: true });
    const model = buildDocumentRenderModel(policy);
    const { anchors } = await queryPolicyTypstPages(policy);
    assert.deepEqual(Object.keys(anchors), [...model.sections.map((section) => section.id), "acknowledgement"]);
    const pages = await pageTexts(await renderPolicyTypstPdf(policy));
    for (const [id, page] of Object.entries(anchors)) assert.ok(page > 2 && page <= pages.length, `${id} on page ${page} of ${pages.length}`);
    // The contents page prints each entry followed by the same number.
    const contents = pages[1].replace(/\s+/g, "");
    for (const entry of model.tocEntries) assert.ok(contents.includes(`${entry.title}${anchors[entry.id]}`.replace(/\s+/g, "")), `${template}: ${entry.title} ${anchors[entry.id]}`);
    assert.ok(contents.includes(`${model.acknowledgement!.title}${anchors.acknowledgement}`.replace(/\s+/g, "")), `${template}: acknowledgement`);
  }
});

test("fonts added while the server runs are used, not replaced by Typst's own serif", async () => {
  const policy = structuredClone(makeSamplePolicy());
  policy.activeCoverVariant = "manual";
  policy.coverComposition = applyCoverTextStyle(policy, toAuthoredCover(policy), "poster");
  // A compiler from before the fonts were there.
  const shared = globalThis as { policyTypst?: { fonts: string; compiler: NodeCompiler } };
  shared.policyTypst = { fonts: "", compiler: NodeCompiler.create({ workspace: join(process.cwd(), ".typst-workspace") }) };
  const names = (await renderPolicyTypstPdf(policy)).toString("latin1").match(/\/FontName\s*\/[\w+-]+/g)!.join();
  assert.match(names, /BebasNeue/);
  assert.doesNotMatch(names, /Libertinus/);
});

test("the PDF prints the page border on covers from the editor and leaves it off covers from before it", async () => {
  const policy = structuredClone(makeSamplePolicy());
  Object.assign(policy, getDocumentThemePatch("standard-pack"), { documentTheme: "standard-pack" });
  policy.templateBrandOverrides = { schemaVersion: 1, pageBorder: { enabled: true, widthPt: 2, insetMm: 10, scope: "all", color: "#FF00AA" } };
  const strokes = async (change: Partial<Policy>) => {
    const doc = await getDocument({ data: new Uint8Array(await renderPolicyTypstPdf({ ...policy, coverComposition: undefined, aiCoverComposition: undefined, ...change })), verbosity: 0 }).promise;
    const borders = [];
    for (const page of [1, 2]) {
      const { fnArray, argsArray } = await (await doc.getPage(page)).getOperatorList();
      // A border drawn before the picture lies hidden under it.
      const picture = page === 1 ? fnArray.lastIndexOf(OPS.paintImageXObject) : -1;
      borders.push(fnArray.some((fn, index) => index > picture && fn === OPS.setStrokeRGBColor && /ff00aa|255,0,170/i.test([...argsArray[index]].join())));
    }
    await doc.destroy();
    return borders;
  };
  const picture = svgDataUrl('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="28"><rect width="20" height="28" fill="#0F3D33"/></svg>');
  const ai = savedAICover(picture);
  const own = { ...ai, sourceTemplateId: "standard-pack" };
  for (const saved of [{ activeCoverVariant: "ai" as const, aiCoverComposition: ai }, { activeCoverVariant: "manual" as const, coverComposition: own }]) {
    const opened = saved.activeCoverVariant === "ai" ? { ...saved, aiCoverComposition: toAuthoredCover(policy, ai) } : { ...saved, coverComposition: toAuthoredCover(policy, own) };
    assert.deepEqual(await strokes(saved), [false, true], "as saved");
    assert.deepEqual(await strokes(opened), [false, true], "opened");
  }
  assert.deepEqual(await strokes({ activeCoverVariant: "manual", coverComposition: toAuthoredCover(policy) }), [true, true], "the standard cover, opened");
});

test("the thin edge is drawn over a highlight, under the letters", async () => {
  const policy = structuredClone(makeSamplePolicy());
  const opened = toAuthoredCover(policy, savedAICover(svgDataUrl('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="28"><rect width="20" height="28" fill="#FFFFFF"/></svg>')));
  /** Whether letters are drawn as lines somewhere on the cover. */
  const stroked = async (change: Partial<CoverTextElement>) => {
    const elements = opened.elements.map((element) => element.type === "text" ? { ...element, ...change } : element);
    const pdf = await renderPolicyTypstPdf({ ...policy, activeCoverVariant: "ai", aiCoverComposition: { ...opened, elements } });
    assert.equal((await pageTexts(pdf))[0].split(getCoverBindingValue(policy, "policyTitle")).length - 1, 1, "the title is copied once");
    const doc = await getDocument({ data: new Uint8Array(pdf), verbosity: 0 }).promise;
    const { fnArray } = await (await doc.getPage(1)).getOperatorList();
    await doc.destroy();
    return fnArray.includes(OPS.setLineWidth);
  };
  const highlight = { color: "#F4F2EC", padding: 1, radius: 0.6 };
  assert.deepEqual([await stroked({}), await stroked({ highlight })], [true, true]);
  assert.deepEqual([await stroked({ shadow: undefined }), await stroked({ highlight, shadow: undefined })], [false, false]);
});
