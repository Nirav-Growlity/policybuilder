import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright-core";
import { toAuthoredCover } from "./authored-cover";
import { POLICY_PROFILES } from "./constants";
import { coverTextValue, normalizeCoverComposition } from "./cover-composition";
import { resolveCoverTextLayout } from "./cover-renderer";
import { fontFaceCssFor } from "./document-fonts";
import { DOCUMENT_THEMES } from "./document-themes";
import { buildDocumentRenderModel, standardCoverInsetMm } from "./document-render-model";
import { findChrome } from "./pdf/print-document";
import { makeSamplePolicy } from "./store";
import type { CoverComposition, CoverTextElement, Policy, PolicyType } from "./types";

const titleOf = (policy: Policy, composition: CoverComposition) => {
  const title = composition.elements.find((element): element is CoverTextElement => element.type === "text" && element.content.kind === "binding" && element.content.binding === "policyTitle")!;
  return { title, lines: resolveCoverTextLayout(coverTextValue(policy, title), title, composition).lines };
};

test("the converted standard cover breaks every title where the PDF does and never inside a word", async () => {
  const cases = DOCUMENT_THEMES.flatMap((theme) => (Object.keys(POLICY_PROFILES) as PolicyType[]).map((policyType) => {
    const policy: Policy = { ...makeSamplePolicy(), policyType, documentTheme: theme.id, documentTemplate: undefined, coverComposition: undefined, aiCoverComposition: undefined };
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
