import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { savedAICover } from "../scripts/saved-ai-cover";
import { toAuthoredCover } from "./authored-cover";
import { normalizeCoverComposition } from "./cover-composition";
import { coverFontRuns, createCoverCompositionSvg, resolveCoverTextLayout } from "./cover-renderer";
import { fontFaceCssFor } from "./document-fonts";
import { buildDocumentRenderModel } from "./document-render-model";
import { generateDocx } from "./docx/generate";
import { generateSopDocx } from "./docx/sop-generate";
import { SOP_DESIGNS } from "./sop/design/templates";
import { buildSampleRenderModel } from "./sop/sample-render-model";
import { makeSamplePolicy } from "./store";
import type { CoverComposition, CoverTextElement, Policy } from "./types";
import { renderPolicyTypstPdf } from "./typst/policy/render";

const sample = makeSamplePolicy();
const text = { id: "t", type: "text", x: 20, y: 20, width: 150, height: 30, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, content: { kind: "literal", text: "Safety" }, fontFamily: "Archivo", fontSize: 40, color: "#123456", bold: true, italic: false, underline: false, align: "left", lineHeight: 1.1, letterSpacing: 0 } as const;
const shape = { ...text, type: "shape", shape: "rectangle", width: 40, height: 40, fill: "#FF0000", stroke: null, strokeWidth: 0, cornerRadius: 0 } as const;
const cover = (...elements: object[]): CoverComposition => normalizeCoverComposition({ schemaVersion: 1, authored: true, sourceTemplateId: "custom", background: { color: "#FFFFFF" }, elements: elements.map((element, index) => ({ ...text, id: `t${index}`, zIndex: index + 1, ...element })) })!;
const literal = (value: string) => ({ content: { kind: "literal", text: value } });
const withCover = (coverComposition: CoverComposition, policy = sample): Policy => ({ ...policy, coverComposition, aiCoverComposition: undefined, activeCoverVariant: "manual" });
const linesOf = (value: string, element: object = {}) => {
  const composition = cover({ ...literal(value), ...element });
  return resolveCoverTextLayout(value, composition.elements[0] as CoverTextElement, composition).lines;
};
const pdfText = async (pdf: Uint8Array) => {
  const document = await getDocument({ data: new Uint8Array(pdf) }).promise;
  const pages = await Promise.all(Array.from({ length: document.numPages }, async (_, index) => (await (await document.getPage(index + 1)).getTextContent()).items as { str: string }[]));
  return pages.flat().map((item) => item.str).join(" ").replace(/\s+/g, " ");
};
/** Every XML part must be valid UTF-8 without a character XML 1.0 forbids: Word opens nothing else. */
const assertWordOpens = async (docx: Uint8Array, name: string) => {
  const zip = await JSZip.loadAsync(docx);
  let xml = "";
  for (const file of Object.values(zip.files).filter((entry) => /\.(xml|rels)$/.test(entry.name))) {
    const part = new TextDecoder("utf-8", { fatal: true }).decode(await file.async("uint8array"));
    assert.equal(/[\0-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|&#x?0*(?:[0-8]|1[0-9]|b|c|e|f);/i.exec(part)?.index, undefined, `${name}: ${file.name}`);
    xml += part;
  }
  return xml;
};

const FAMILY = "👩‍👩‍👧‍👦";
const FLAG = "🇮🇳";
const ACCENTED = "e\u0301\u0323";

test("a line never breaks inside one visible character", async () => {
  assert.deepEqual(linesOf("🌍🌱", { width: 6 }), ["🌍", "🌱"]);
  assert.deepEqual(linesOf(FAMILY + FLAG + FAMILY, { width: 6 }), [FAMILY, FLAG, FAMILY]);
  assert.deepEqual(linesOf(ACCENTED.repeat(3), { width: 6 }), [ACCENTED, ACCENTED, ACCENTED]);
  assert.deepEqual(linesOf("Sustainability", { width: 40 }).join(""), "Sustainability");
  const older = { ...cover({ ...literal("🌍🌱"), width: 6 }), authored: undefined };
  assert.deepEqual(resolveCoverTextLayout("🌍🌱", older.elements[0] as CoverTextElement, older).lines, ["🌍", "🌱"]);
  for (const family of ["Cinzel", "Archivo", "Bebas Neue"]) assert.deepEqual(coverFontRuns(FAMILY + FLAG, family).map((run) => run.text), [FAMILY + FLAG], family);

  const policy = withCover(cover({ ...literal(`🌍${FAMILY}${FLAG}`), width: 6 }));
  const [pdf, docx] = await Promise.all([renderPolicyTypstPdf(policy), generateDocx(policy)]);
  assert.ok(pdf.length > 1000);
  const xml = await assertWordOpens(docx, "emoji");
  for (const emoji of ["🌍", FAMILY, FLAG]) assert.ok(xml.includes(`>${emoji}</w:t>`), emoji);
});

test("a text cut to its longest length keeps whole characters", () => {
  const [element] = cover({ ...literal("🌍".repeat(5000)), name: `${"a".repeat(79)}🌍`, content: { kind: "literal", text: `a${"🌍".repeat(5000)}` } }).elements;
  assert.ok(element.type === "text" && element.content.kind === "literal");
  for (const value of [element.content.text, element.name!]) assert.equal(value.isWellFormed(), true);
});

const BAD = "\u0001\u0007\u0008\u001F\uFFFE\uFFFF\uD83D";

test("characters XML forbids never reach the Word file or the Typst input", async () => {
  const dirty = (value: string) => `${value.slice(0, 2)}${BAD}${value.slice(2)}`;
  const company = { ...sample.company, name: dirty("Acme Works"), docNum: dirty("DOC-7"), revNum: dirty("04"), companyLogo: "" };
  const policy: Policy = {
    ...sample, company, preface: dirty("Preface words"),
    qualitative: Object.fromEntries(Object.keys(sample.qualitative).map((area) => [area, [dirty("Safe words")]])),
    typography: { ...sample.typography!, fontFamily: dirty("Arial"), headingFontFamily: dirty("Georgia") },
  } as Policy;
  const styled = withCover(cover(
    { ...literal(dirty("Title words")), name: dirty("Layer") },
    { ...literal(dirty("Turned words")), y: 90, rotation: 12, fontFamily: dirty("Lora"), highlight: { color: "#FFEE00", padding: 2, radius: 0 } },
    { ...shape, id: "s", y: 150, name: dirty("Shape name") },
    { y: 200, content: { kind: "binding", binding: "companyName", prefix: dirty("By ") } },
  ), policy);
  for (const [name, input] of Object.entries({ standard: { ...policy, coverComposition: undefined }, styled })) {
    const [pdf, docx] = await Promise.all([renderPolicyTypstPdf(input), generateDocx(input, { displayName: dirty("A. Author"), date: dirty("2026"), signatureDataUrl: "" })]);
    // pdf.js cuts words where letters are kerned, so spaces say nothing.
    const printed = (await pdfText(pdf)).replaceAll(" ", "");
    const xml = await assertWordOpens(docx, name);
    for (const words of [...(name === "styled" ? ["Title", "Turned"] : []), "Acme Works", "DOC-7", "Safe words"]) {
      assert.ok(xml.includes(words), `${name}: Word has ${words}`);
      assert.ok(printed.includes(words.replaceAll(" ", "")), `${name}: Typst has ${words}`);
    }
  }
  assert.doesNotMatch(createCoverCompositionSvg(styled, styled.coverComposition!), /[\u0001\u0007\u0008\uFFFE]/);
  assert.deepEqual(linesOf("Safety\u000bPolicy", { width: 170 }), ["Safety Policy"], "the line break of Word is a space");
});

test("a manual with such characters opens in Word too", async () => {
  const model = buildSampleRenderModel({ templateId: SOP_DESIGNS[0].id, coverImage: null });
  const dirty = JSON.parse(JSON.stringify(model), (key, value) => typeof value === "string" && ["title", "text", "name"].includes(key) ? value + BAD : value);
  assert.ok(JSON.stringify(dirty).length > JSON.stringify(model).length);
  await assertWordOpens(await generateSopDocx(dirty, []), "manual");
});

test("layers that share an id keep their own picture", async () => {
  const layers = cover({ ...shape }, { ...shape, x: 100, fill: "#00FF00", shape: "ellipse" }, { y: 80, highlight: { color: "#FFEE00", padding: 2, radius: 0 } }, { y: 130 });
  const same = { ...layers, elements: layers.elements.map((element) => ({ ...element, id: "x" })) };
  const pictures = async (composition: CoverComposition) => Object.keys((await JSZip.loadAsync(await generateDocx(withCover(composition)))).files).filter((name) => /^word\/media\/.+/.test(name)).length;
  assert.equal(await pictures(same), await pictures(layers));
  const gradient = (from: string) => ({ ...shape, id: "x", gradient: { from, to: "#000000", angle: 0 } });
  const saved = cover(gradient("#FF0000"), gradient("#00FF00"), { ...gradient("#0000FF"), id: "x-2" });
  assert.equal(new Set(saved.elements.map((element) => element.id)).size, 3);
  assert.deepEqual(normalizeCoverComposition(saved), saved);
});

test("a font named like a part of every object is just an unknown font", async () => {
  for (const fontFamily of ["constructor", "toString", "__proto__"]) {
    assert.equal(fontFaceCssFor([fontFamily]), "", fontFamily);
    const policy = withCover(cover({ fontFamily, gradient: { from: "#112233", to: "#445566" } }), { ...sample, typography: { ...sample.typography!, fontFamily, headingFontFamily: fontFamily } });
    const [pdf, docx] = await Promise.all([renderPolicyTypstPdf(policy), generateDocx(policy)]);
    assert.ok(pdf.length > 1000 && docx.length > 1000, fontFamily);
  }
});

test("numbers saved where text belongs print as text", async () => {
  const company = { ...sample.company, revNum: 7, docNum: 4711, companyLogo: "" } as unknown as Policy["company"];
  const policy: Policy = { ...sample, company, coverComposition: undefined, aiCoverComposition: undefined, activeCoverVariant: "manual" };
  for (const input of [policy, withCover(toAuthoredCover(policy), policy)]) {
    const [pdf, docx] = await Promise.all([renderPolicyTypstPdf(input), generateDocx(input)]);
    assert.match(await pdfText(pdf), /Revision no\.: 7/);
    assert.match((await assertWordOpens(docx, "numbers")).replace(/<[^>]+>/g, ""), /Revision no\.: 7[\s\S]*4711/);
  }
});

test("the date and revision of an older cover are near-black unless its brand text is light", () => {
  const saved = savedAICover("data:image/png;base64,iVBORw0KGgo=");
  const company = { ...sample.company, companyLogo: "", effectiveDate: "2026-04-01", revNum: "03" };
  const colours = (brand: string, ownLines?: string) => {
    const elements = saved.elements.flatMap((element) => element.groupId === "cover-details" ? ownLines ? [{ ...element, color: ownLines }] : [] : element.type === "text" && element.content.kind === "binding" && element.content.binding === "companyName" ? [{ ...element, color: brand }] : [element]);
    const policy: Policy = { ...sample, company, coverComposition: undefined, aiCoverComposition: { ...saved, elements } as CoverComposition, activeCoverVariant: "ai" };
    const details = (composition: CoverComposition) => composition.elements.filter((element): element is CoverTextElement => element.groupId === "cover-details").map((element) => element.color);
    const printed = details(buildDocumentRenderModel(policy).cover.composition!);
    assert.deepEqual(details(toAuthoredCover(policy, policy.aiCoverComposition)), printed, "the editor shows what prints");
    return printed;
  };
  for (const dark of ["#4186F3", "#B43335", "#176B4D", "#000000"]) assert.deepEqual(colours(dark), ["#14181B", "#14181B"], dark);
  for (const light of ["#FFFFFF", "#F4F1E8", "#ABCDEF"]) assert.deepEqual(colours(light), [light, light], light);
  assert.deepEqual(colours("#FFFFFF", "#445566"), ["#445566", "#445566"], "lines of its own stay");
});
