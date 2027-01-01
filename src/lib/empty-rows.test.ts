import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { buildDocumentRenderModel } from "./document-render-model";
import { generateDocx } from "./docx/generate";
import { visibleQualitativeEntries } from "./focus-area-catalog";
import { calculatePolicyProgress } from "./policycraft-progress";
import { normalizeQuantitativeTarget } from "./quantitative";
import { makeSamplePolicy } from "./store";
import type { Policy } from "./types";
import { preparePolicyTypstRender } from "./typst/policy/model";

/** The sample policy, and the same one with unfilled rows added in Write. */
function policies(): { plain: Policy; withEmpty: Policy } {
  const plain = makeSamplePolicy();
  const [area] = plain.focusAreas;
  plain.qualitative = { ...plain.qualitative, [area]: ["We meter every line.", "We train every operator."] };
  const withEmpty: Policy = {
    ...plain,
    qualitative: { ...Object.fromEntries(Object.entries(plain.qualitative).map(([name, items]) => [name, [...items, ""]])), [area]: ["", "We meter every line.", "  ", "We train every operator.", ""] },
    quantitative: plain.quantitative.map((item) => ({ ...item, targets: item.targets.length ? [...item.targets, normalizeQuantitativeTarget({})] : [] })),
  };
  return { plain, withEmpty };
}

test("unfilled rows are not counted as objectives and leave the preview and Chromium PDF model unchanged", () => {
  const { plain, withEmpty } = policies();
  assert.deepEqual(visibleQualitativeEntries(withEmpty), visibleQualitativeEntries(plain));
  const content = (policy: Policy) => buildDocumentRenderModel(policy).sections.map((section) => section.content).filter((item) => item.type !== "quantitative");
  assert.deepEqual(content(withEmpty), content(plain));
  assert.deepEqual(calculatePolicyProgress(withEmpty), calculatePolicyProgress(plain));
});

test("a topic with only unfilled rows is not printed and does not count as written", () => {
  const policy = makeSamplePolicy();
  policy.qualitative = Object.fromEntries(policy.focusAreas.map((area) => [area, [""]]));
  policy.quantitative = policy.focusAreas.map((area) => ({ area, targets: [normalizeQuantitativeTarget({ target: "  " })] }));
  assert.equal(buildDocumentRenderModel(policy).sections.some((item) => item.kind === "qualitative" || item.kind === "quantitative"), false);
  assert.equal(calculatePolicyProgress(policy).sections.find((item) => item.kind === "qualitative")?.filled, false);
});

test("unfilled rows leave the Typst PDF and Word documents unchanged", async () => {
  const { plain, withEmpty } = policies();
  const typst = async (policy: Policy) => (await preparePolicyTypstRender(policy)).model.sections;
  assert.deepEqual(await typst(withEmpty), await typst(plain));
  const word = async (policy: Policy) => (await (await JSZip.loadAsync(await generateDocx(policy))).file("word/document.xml")!.async("string")).replace(/<w:t[ >][\s\S]*?<\/w:t>|<w:p>|<w:p /g, (part) => `\n${part}`).match(/<w:p[ >]|<w:t[\s\S]*?<\/w:t>/g);
  assert.deepEqual(await word(withEmpty), await word(plain));
});
