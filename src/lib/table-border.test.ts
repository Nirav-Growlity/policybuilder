import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server.browser";
import { PolicyPreview } from "../components/policy/policy-preview";
import {
  documentHex,
  documentThemeCssVariables,
  DOCUMENT_THEMES,
  getDocumentTemplatePatch,
  getFullThemeOverrides,
  getPolicyColorResetPatch,
  getPolicyDocumentTheme,
  normalizeDocumentThemeOverrides,
} from "./document-themes";
import { generateDocx } from "./docx/generate";
import { templatePreviewPolicy } from "./sample-policies";
import { createSavedDocumentTheme, getSavedThemePatch, normalizeSavedDocumentTheme } from "./theme-library";
import type { Policy } from "./types";
import { renderPolicyTypstPdf } from "./typst/policy/render";
import { preparePolicyTypstRender } from "./typst/policy/model";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";

const COLOR = "#C2185B";

function tablePolicy(themeId = "standard-pack", color?: string): Policy {
  const policy = templatePreviewPolicy(themeId, "environmental");
  policy.visualStyle = "corporate";
  policy.revisionHistory = [{ revisionNo: "01", date: "2025-01-15", description: "First issue" }] as Policy["revisionHistory"];
  if (color) policy.templateBrandOverrides = policy.documentThemeOverrides = { schemaVersion: 1, tableBorder: { color } };
  return policy;
}

test("the table border colour is normalised, and dropped when it is missing or invalid", () => {
  assert.deepEqual(normalizeDocumentThemeOverrides({ tableBorder: { color: " #c2185b " } }).tableBorder, { color: COLOR });
  for (const tableBorder of [undefined, null, {}, { color: "red" }, { color: "#FFF" }, { color: 7 }, { color: "#C2185B;}" }, "#C2185B"]) {
    assert.ok(!("tableBorder" in normalizeDocumentThemeOverrides({ tableBorder })), JSON.stringify(tableBorder));
  }
  assert.ok(!("tableBorder" in getPolicyDocumentTheme(tablePolicy())));
});

test("the table border colour survives a reload, a colour reset, a template switch and a saved theme", () => {
  const policy = JSON.parse(JSON.stringify(tablePolicy("standard-pack", COLOR))) as Policy;
  const colorOf = (value: Policy) => getPolicyDocumentTheme(value).tableBorder?.color;
  assert.equal(colorOf(policy), COLOR);
  assert.equal(colorOf({ ...policy, ...getPolicyColorResetPatch(policy) }), COLOR);
  assert.equal(colorOf({ ...policy, ...getDocumentTemplatePatch("metrics-ledger", policy) }), COLOR);
  assert.equal(colorOf({ ...policy, ...getDocumentTemplatePatch("metrics-ledger", policy, { resetBrand: true }) }), undefined);

  const saved = normalizeSavedDocumentTheme(JSON.parse(JSON.stringify(createSavedDocumentTheme(policy, "Pink tables"))))!;
  assert.equal(colorOf({ ...tablePolicy(), ...getSavedThemePatch(saved) }), COLOR);
  assert.ok(!("tableBorder" in getFullThemeOverrides(tablePolicy())), "a theme saved without the setting keeps following the template");
});

test("the preview only switches its table rules when a colour is set", () => {
  assert.ok(!("--doc-table-line" in documentThemeCssVariables(getPolicyDocumentTheme(tablePolicy()))));
  assert.equal(documentThemeCssVariables(getPolicyDocumentTheme(tablePolicy("standard-pack", COLOR)))["--doc-table-line"], COLOR);

  const article = (policy: Policy) => renderToStaticMarkup(createElement(PolicyPreview, { policy })).match(/<article[^>]*>/)![0];
  assert.doesNotMatch(article(tablePolicy()), /data-table-border|--doc-table-line/);
  assert.match(article(tablePolicy("standard-pack", COLOR)), /data-table-border="custom"/);
});

/** Colours of the visible cell borders of every table that has a header row, i.e. the policy tables. */
async function wordTableColors(policy: Policy) {
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const xml = await zip.file("word/document.xml")!.async("string");
  const tables = [...xml.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>/g)].map(([value]) => value).filter((value) => value.includes("<w:tblHeader"));
  const colors = tables.map((table) => [...new Set([...table.matchAll(/<w:tcBorders>([\s\S]*?)<\/w:tcBorders>/g)]
    .flatMap(([, borders]) => [...borders.matchAll(/<w:\w+ [^>]*>/g)].map(([tag]) => tag))
    .filter((tag) => !/w:val="(?:none|nil)"/.test(tag))
    .map((tag) => tag.match(/w:color="(\w+)"/)![1]))]);
  return { xml, colors };
}

test("Word draws every policy table in the chosen colour, and in the template's line colour without one", async () => {
  await Promise.all(DOCUMENT_THEMES.map(async ({ id }) => {
    const plain = await wordTableColors(tablePolicy(id));
    const chosen = await wordTableColors(tablePolicy(id, COLOR));
    const line = documentHex(getPolicyDocumentTheme(tablePolicy(id)).colors.line);
    assert.ok(plain.colors.length >= 4, `${id}: sites, targets, roles and revision history`);
    assert.deepEqual(plain.colors, plain.colors.map(() => [line]), id);
    assert.deepEqual(chosen.colors, plain.colors.map(() => [documentHex(COLOR)]), id);
    // Word steps the vertical lines at every row unless the border space is zero.
    assert.ok(!chosen.xml.includes(`w:color="${documentHex(COLOR)}" w:sz="5" w:space="1"`), id);
    // Nothing but the borders of those tables changes.
    const masked = (xml: string, color: string) => xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, (table) => table.includes("<w:tblHeader") ? table.replace(/<w:tcBorders>[\s\S]*?<\/w:tcBorders>/g, (borders) => borders.replaceAll(color, "LINE").replace(/ w:space="\d"/g, "")) : table);
    assert.equal(masked(chosen.xml, documentHex(COLOR)), masked(plain.xml, line), id);
  }));
});

/** Every stroke colour the PDF sets, as "#RRGGBB". */
async function strokeColors(pdf: Buffer) {
  const doc = await getDocument({ data: new Uint8Array(pdf), verbosity: 0 }).promise;
  const colors = new Set<string>();
  for (let n = 1; n <= doc.numPages; n++) {
    const list = await (await doc.getPage(n)).getOperatorList();
    list.fnArray.forEach((fn, index) => { if (fn === OPS.setStrokeRGBColor) colors.add(String(list.argsArray[index][0]).toUpperCase()); });
  }
  await doc.destroy();
  return colors;
}

test("Typst draws tables in the chosen colour, and in the template's line colour without one", async () => {
  const line = getPolicyDocumentTheme(tablePolicy()).colors.line;
  assert.equal((await preparePolicyTypstRender(tablePolicy())).model.theme.tableLine, line);
  assert.equal((await preparePolicyTypstRender(tablePolicy("standard-pack", COLOR))).model.theme.tableLine, COLOR);

  assert.ok(!(await strokeColors(await renderPolicyTypstPdf(tablePolicy()))).has(COLOR));
  assert.ok((await strokeColors(await renderPolicyTypstPdf(tablePolicy("standard-pack", COLOR)))).has(COLOR));
});
