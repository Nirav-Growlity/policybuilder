import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright-core";
import { savedAICover } from "../scripts/saved-ai-cover";
import { toAuthoredCover } from "./authored-cover";
import { POLICY_PROFILES } from "./constants";
import { coverTextValue, normalizeCoverComposition } from "./cover-composition";
import { measureCoverTextMm, resolveCoverTextLayout } from "./cover-renderer";
import { coverTitleWidthMm } from "./cover-title-width";
import { DOCUMENT_FONT_FAMILIES, fontFaceCssFor } from "./document-fonts";
import { DOCUMENT_THEMES } from "./document-themes";
import { buildDocumentRenderModel, standardCoverInsetMm } from "./document-render-model";
import { findChrome } from "./pdf/print-document";
import { makeSamplePolicy } from "./store";
import { DEFAULT_TYPOGRAPHY, FONT_FAMILY_OPTIONS } from "./typography";
import type { CoverComposition, CoverTextElement, Policy, PolicyType } from "./types";

const titleOf = (policy: Policy, composition: CoverComposition) => {
  const title = composition.elements.find((element): element is CoverTextElement => element.type === "text" && element.content.kind === "binding" && element.content.binding === "policyTitle")!;
  return { title, lines: resolveCoverTextLayout(coverTextValue(policy, title), title, composition).lines };
};

test("the converted standard cover breaks every title where the PDF does and never inside a word", async () => {
  // Every template in its own heading font, and one template in each font a person can pick for the headings.
  const looks = [...DOCUMENT_THEMES.map((theme) => ({ theme, typography: undefined })), ...FONT_FAMILY_OPTIONS.filter((font) => DOCUMENT_FONT_FAMILIES.includes(font)).map((headingFontFamily) => ({ theme: DOCUMENT_THEMES[0], typography: { ...DEFAULT_TYPOGRAPHY, headingFontFamily } }))];
  const cases = looks.flatMap(({ theme, typography }) => (Object.keys(POLICY_PROFILES) as PolicyType[]).map((policyType) => {
    const policy: Policy = { ...makeSamplePolicy(), policyType, documentTheme: theme.id, documentTemplate: undefined, coverComposition: undefined, aiCoverComposition: undefined, ...(typography ? { typography } : {}) };
    const model = buildDocumentRenderModel(policy);
    const { lines } = titleOf(policy, toAuthoredCover(policy));
    const font = model.typography.headingFontFamily || model.typography.fontFamily;
    return { name: `${theme.id} ${policyType}`, text: model.cover.policyLabel, font, size: model.typography.headingSize * 2.65, width: 210 - standardCoverInsetMm(model.theme, false).side * 2, lines };
  }));

  let faces = fontFaceCssFor([...new Set(cases.map(({ font }) => font))]);
  for (const [url, file] of new Set(faces.match(/\/fonts\/[^"')]+/g)!.map((url) => [url, `public${url}`] as const))) {
    if (faces.includes(url)) faces = faces.replaceAll(url, `data:font/woff2;base64,${(await readFile(file)).toString("base64")}`);
  }
  const browser = await chromium.launch({ executablePath: await findChrome(), headless: true });
  try {
    const page = await browser.newPage();
    // The rules of `.policy-cover h1` that decide its line breaks.
    await page.setContent(`<meta charset="utf-8"><style>${faces} h1{margin:0;font-weight:700;line-height:1.04;letter-spacing:0;text-wrap:balance;overflow-wrap:anywhere}</style>${cases.map(({ text, font, size, width }) => `<h1 style="font-family:'${font}';font-size:${size}pt;width:${width}mm">${text.replaceAll("&", "&amp;")}</h1>`).join("")}`);
    const printed = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.querySelectorAll("h1")].map((heading) => {
        const node = heading.firstChild!;
        const lines: string[] = [];
        let bottom = -Infinity;
        for (let index = 0; index < node.textContent!.length; index += 1) {
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + 1);
          const box = range.getClientRects()[0];
          if (box && box.top > bottom - box.height / 2) { lines.push(""); bottom = box.bottom; }
          lines[lines.length - 1] += node.textContent![index];
        }
        return lines.map((line) => line.trim());
      });
    });
    const different = cases.flatMap(({ name, font, lines }, index) => lines.join("|") === printed[index].join("|") ? [] : [`${name} (${font}): ${lines.join("|")} but prints ${printed[index].join("|")}`]);
    assert.deepEqual(different, []);
  } finally {
    await browser.close();
  }
  for (const { name, text, lines } of cases) assert.equal(lines.join(" "), text, `${name} keeps its words whole`);
});

test("converting an older cover keeps the line breaks it prints today", () => {
  const policy: Policy = { ...makeSamplePolicy(), policyType: "sustainable-procurement" as PolicyType };
  for (const align of ["left", "center", "right"] as const) {
    const saved = normalizeCoverComposition({
      schemaVersion: 1, sourceTemplateId: "standard-pack", background: { color: "#FFFFFF" },
      elements: [{ id: "title", type: "text", x: 30, y: 80, width: 120, height: 60, zIndex: 1, align, content: { kind: "binding", binding: "policyTitle" }, fontFamily: "Times New Roman", fontSize: 40, color: "#112233" }],
    })!;
    const before = titleOf(policy, saved);
    const after = titleOf(policy, toAuthoredCover(policy, saved));
    assert.deepEqual(after.lines, before.lines);
    const anchor = ({ x, width }: CoverTextElement) => x + width * { left: 0, center: 0.5, right: 1 }[align];
    assert.ok(Math.abs(anchor(after.title) - anchor(before.title)) < 0.02, `${align} text stays where it was`);
  }
});

const PICTURE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL3zgAAAABJRU5ErkJggg==";
/** An AI cover from before the editor, with its title in this lettering. */
const savedWith = (title: Partial<CoverTextElement>) => {
  const saved = savedAICover(PICTURE);
  return normalizeCoverComposition({ ...saved, elements: saved.elements.map((element) => element.id === "ai-cover-policyTitle" ? { ...element, ...title } : element) })!;
};
const shadows = ({ elements }: CoverComposition) => elements.flatMap((element) => element.type === "text" ? [element.shadow] : []);

test("an older AI cover opens with the thin edge behind its letters and without the page border, and keeps both", () => {
  const policy = makeSamplePolicy();
  const opened = toAuthoredCover(policy, savedAICover(PICTURE));
  assert.ok(shadows(opened).length >= 4);
  assert.deepEqual([...new Set(shadows(opened))], ["edge"]);
  assert.equal(opened.pageBorder, false);
  const reloaded = normalizeCoverComposition(JSON.parse(JSON.stringify(opened)))!;
  assert.deepEqual(reloaded, opened);
  assert.deepEqual(toAuthoredCover(policy, reloaded), opened);

  const own = toAuthoredCover(policy, { ...savedAICover(PICTURE), sourceTemplateId: "standard-pack" });
  assert.deepEqual([...new Set(shadows(own))], [undefined], "an uploaded picture never got the edge");
  assert.equal(own.pageBorder, false);
});

test("the standard cover and covers made in the editor keep the page border and the soft shadow", () => {
  const policy = makeSamplePolicy();
  const standard = toAuthoredCover(policy);
  assert.ok(!("pageBorder" in standard));
  assert.deepEqual([...new Set(shadows(standard))], [undefined]);
  const made = normalizeCoverComposition({ ...standard, elements: standard.elements.map((element) => element.type === "text" ? { ...element, shadow: true } : element) })!;
  const again = toAuthoredCover(policy, made);
  assert.ok(!("pageBorder" in again));
  assert.deepEqual([...new Set(shadows(again))], [true]);
});

test("only authored covers hold the edge, the missing border and kept lines", () => {
  const saved = normalizeCoverComposition({ ...savedWith({ shadow: "edge", keptLines: { lines: ["One"], fit: "1" } }), pageBorder: false })!;
  assert.ok(!("pageBorder" in saved));
  assert.ok(saved.elements.every((element) => !("shadow" in element) && !("keptLines" in element)));
  const opened = toAuthoredCover(makeSamplePolicy(), saved);
  for (const keptLines of [null, "One", { lines: [], fit: "1" }, { lines: ["One", 2], fit: "1" }, { lines: ["One"] }]) {
    const read = normalizeCoverComposition({ ...opened, elements: opened.elements.map((element) => ({ ...element, keptLines })) })!;
    assert.ok(read.elements.every((element) => !("keptLines" in element)), JSON.stringify(keptLines));
  }
});

test("an older title keeps two short lines in a row until its words, box or lettering change", () => {
  const policy: Policy = { ...makeSamplePolicy(), policyType: "labour-human-rights" as PolicyType };
  const opened = toAuthoredCover(policy, savedWith({ fontFamily: "Archivo", fontSize: 32 }));
  const { title, lines } = titleOf(policy, opened);
  assert.deepEqual(lines, ["Labour & Human", "Rights", "Policy"]);
  assert.equal(title.width, 126, "the box stays as it was");
  assert.deepEqual(titleOf(policy, normalizeCoverComposition(JSON.parse(JSON.stringify(opened)))!).lines, lines);

  const linesWith = (change: Partial<CoverTextElement>) => {
    const text = { ...title, ...change };
    return resolveCoverTextLayout(coverTextValue(policy, text), text, opened).lines;
  };
  assert.deepEqual(linesWith({ x: 40, y: 90, color: "#112233", height: 90, uppercase: false }), lines, "moving or coloring it changes nothing");
  assert.deepEqual(linesWith({ width: 125 }), ["Labour & Human", "Rights Policy"]);
  assert.deepEqual(linesWith({ width: 150 }), ["Labour & Human Rights", "Policy"]);
  for (const change of [{ fontSize: 31 }, { bold: false }, { italic: true }, { letterSpacing: 0.1 }, { fontFamily: "Inter" }]) assert.ok(!linesWith(change).includes("Rights"), JSON.stringify(change));
  assert.deepEqual(linesWith({ content: { kind: "literal", text: "Labour and Human Rights Policy" } }).at(-1), "Rights Policy");
  assert.deepEqual(linesWith({ content: { kind: "literal", text: "Labour &\nHuman Rights Policy" } }), ["Labour &", "Human Rights Policy"], "a line break typed into it counts");
});

test("an older title that fits in one line because of its kerning opens in one line", () => {
  const policy: Policy = { ...makeSamplePolicy(), policyType: "living-wage" as PolicyType };
  const { title, lines } = titleOf(policy, toAuthoredCover(policy, savedWith({ fontFamily: "Public Sans", fontSize: 40 })));
  assert.deepEqual(lines, ["Living Wage Policy"]);
  assert.equal(title.fontSize, 40);
  // The box is as wide as the letters without kerning, which every output but the PDF may draw.
  assert.ok(title.width > 126 && title.width < 128, String(title.width));
});

test("the width of a title counts its kerning, and other text has none", () => {
  const font = { fontFamily: "Public Sans", bold: true, italic: false, letterSpacing: 0 };
  const width = coverTitleWidthMm("Living Wage Policy", font, 40)!;
  assert.ok(width < 126 && width < measureCoverTextMm("Living Wage Policy", font, 40, 0), String(width));
  const spaced = coverTitleWidthMm("Living Wage Policy", { ...font, letterSpacing: 1 }, 40)!;
  assert.ok(Math.abs(spaced - width - 17 * 25.4 / 72) < 0.001, "no spacing after the last letter");
  assert.equal(coverTitleWidthMm("Any other words", font, 40), undefined);
  assert.equal(coverTitleWidthMm("Living Wage Policy", { ...font, italic: true }, 40), undefined);
});
