import assert from "node:assert/strict";
import test from "node:test";
import { toAuthoredCover } from "@/lib/authored-cover";
import { coverTextValue } from "@/lib/cover-composition";
import { makeSamplePolicy, useBuilder } from "@/lib/store";
import type { CoverComposition, Policy } from "@/lib/types";
import { sameDoc, settledComposition, type CoverDoc } from "../cover-editor-state";
import { withEffectiveDate } from "../effective-date";
import { createCommands } from "./commands";
import { standardDoc } from "./documents";
import { createCoverEditor, currentComposition, formerLink } from "./editor-store";
import { valuesPatch } from "./policy-values";
import { keepStored } from "./storing";
import { textLayout } from "./text-fit";

const sample = makeSamplePolicy();
const policy: Policy = { ...sample, company: { ...sample.company, companyLogo: undefined, effectiveDate: "2025-01-15", lastReviewDate: "2025-06-01", reviewDate: "2026-01-15", revNum: "01" } };
const TITLE = "cover-policy-title";
const NAME = "cover-company-name";
const DATE = "cover-effective-date";
const cover = settledComposition(toAuthoredCover(policy));

function open(doc: CoverDoc = { slot: "manual", standard: false, composition: cover }) {
  const editor = createCoverEditor({ doc, policy });
  const commands = createCommands(editor, () => "one");
  const layer = (id: string) => currentComposition(editor.get()).elements.find((element) => element.id === id)!;
  return {
    editor, commands, layer, opening: doc,
    shown: (id: string) => { const element = layer(id); return element.type === "text" ? coverTextValue(editor.get().policy, element) : ""; },
    steps: () => editor.get().history.past.length,
    company: () => editor.get().policy.company,
    typeOver: (id: string, text: string) => editor.commitText([id], (element) => ({ ...element, content: { kind: "literal", text } })),
  };
}

test("typing a company name is one step, for the whole policy, and undo brings the old one back", () => {
  const { editor, shown, steps, company, opening } = open();
  for (const name of ["F", "Fj", "Fjord Works"]) editor.adjustValue("companyName", name);
  assert.equal(shown(NAME), "Fjord Works");
  assert.equal(steps(), 0);
  editor.undo();
  assert.equal(company().name, policy.company.name);
  assert.ok(sameDoc(editor.get().history.present, opening));
  editor.redo();
  assert.equal(shown(NAME), "Fjord Works");
  assert.equal(steps(), 1);
});

test("typing the old value again counts as no change", () => {
  const { editor, opening, steps } = open();
  editor.adjustValue("revision", "02");
  editor.settle();
  editor.adjustValue("revision", "01");
  editor.settle();
  assert.equal(steps(), 2);
  assert.ok(sameDoc(editor.get().history.present, opening));
});

test("the box of a linked text follows a longer value", () => {
  const { editor, layer } = open();
  const before = layer(NAME).height;
  editor.adjustValue("companyName", "A very long company name that needs more than one line on any cover it is ever printed on, wherever that is");
  const after = layer(NAME);
  assert.ok(after.type === "text" && after.height > before);
  assert.ok(after.height >= textLayout(editor.get().policy, after).contentHeightMm - 0.05);
  editor.undo();
  assert.equal(layer(NAME).height, before);
});

test("the effective date does what the Document information step does, and undo restores all of it", () => {
  const { editor, commands } = open();
  commands.setPolicyDate("effectiveDate", "2025-09-01");
  const step = { ...policy, ...withEffectiveDate(policy, "2025-09-01") };
  assert.deepEqual(editor.get().policy.company, step.company);
  assert.deepEqual(editor.get().policy.revisionHistory, step.revisionHistory);
  assert.equal(editor.get().policy.company.lastReviewDate, "");
  assert.equal(editor.get().policy.company.reviewDate, "2026-01-15");
  assert.match(editor.get().notice?.text ?? "", /last review came before/);
  editor.undo();
  assert.deepEqual(editor.get().policy.company, policy.company);
  assert.deepEqual(editor.get().policy.revisionHistory, policy.revisionHistory);
});

test("the template's cover stays the template's cover when a value changes", () => {
  const { editor, shown } = open(standardDoc(policy));
  editor.adjustValue("companyName", "Fjord Works");
  editor.settle();
  assert.equal(editor.get().history.present.standard, true);
  assert.equal(shown(NAME), "Fjord Works");
});

test("a design does not take a changed value back", () => {
  const { editor, commands, company } = open();
  editor.adjustValue("documentNumber", "FW-7");
  commands.useTemplateDefault();
  assert.equal(company().docNum, "FW-7");
  editor.undo();
  assert.equal(company().docNum, "FW-7");
  editor.undo();
  assert.equal(company().docNum, policy.company.docNum);
});

test("values are stored through the policy, undone there, and nothing else is written", () => {
  useBuilder.getState().setPolicy(policy);
  const before = useBuilder.getState().policy;
  const { editor, commands } = open();
  const writes: number[] = [];
  const { stop } = keepStored(editor, (doc) => {
    const values = editor.valuesOf(doc);
    writes.push(Object.keys(values).length);
    useBuilder.getState().updatePolicy((current) => valuesPatch(current, values));
    editor.updatePolicy(useBuilder.getState().policy);
  });
  commands.addShape("ellipse");
  assert.deepEqual(writes, [0]);
  editor.adjustValue("companyName", "Fjord Works");
  editor.settle();
  assert.deepEqual(writes, [0, 1]);
  assert.equal(useBuilder.getState().policy.company.name, "Fjord Works");
  commands.setPolicyDate("effectiveDate", "2025-09-01");
  assert.equal(useBuilder.getState().policy.company.lastReviewDate, "");
  editor.undo();
  editor.undo();
  assert.deepEqual(useBuilder.getState().policy.company, before.company);
  assert.deepEqual(useBuilder.getState().policy.revisionHistory, before.revisionHistory);
  stop();
});

test("a change to the policy from elsewhere arrives without undoing one made here", () => {
  const { editor, company } = open();
  editor.adjustValue("companyName", "Fjord Works");
  editor.updatePolicy({ ...policy, company: { ...policy.company, approver: "Board" } });
  assert.equal(company().approver, "Board");
  assert.equal(company().name, "Fjord Works");
});

test("link again restores the link, its label and its date style in one step", () => {
  const { editor, commands, layer, steps, typeOver } = open();
  commands.link(DATE, { kind: "binding", binding: "effectiveDate", prefix: "From ", dateFormat: "long" });
  typeOver(DATE, "From next spring");
  assert.ok(formerLink(editor.get(), layer(DATE)));
  const before = steps();
  commands.linkAgain(DATE);
  const element = layer(DATE);
  assert.deepEqual(element.type === "text" && element.content, { kind: "binding", binding: "effectiveDate", prefix: "From ", dateFormat: "long" });
  assert.equal(steps(), before + 1);
  assert.equal(formerLink(editor.get(), element), null);
});

test("a title typed over in an earlier session can be linked again; own text has nothing to link to", () => {
  const typed: CoverComposition = { ...cover, elements: cover.elements.map((element) => element.id === TITLE && element.type === "text" ? { ...element, content: { kind: "literal", text: "Our promise" } } : element) };
  const { editor, commands, layer, shown } = open({ slot: "manual", standard: false, composition: typed });
  commands.linkAgain(TITLE);
  assert.equal(shown(TITLE), "Environmental Policy");
  commands.addText("body");
  editor.finishEditing(true);
  assert.equal(formerLink(editor.get(), layer(editor.get().selection[0])), null);
});

test("the halves of a split title find their own part again", () => {
  const title = cover.elements.find((element) => element.id === TITLE)!;
  assert.ok(title.type === "text");
  const half = (id: string, role: "titleLead" | "titleLast") => ({ ...title, id, role, content: { kind: "literal" as const, text: "Typed" } });
  const { commands, shown } = open({ slot: "manual", standard: false, composition: { ...cover, elements: [half("first", "titleLead"), half("second", "titleLast")] } });
  commands.linkAgain("first");
  commands.linkAgain("second");
  assert.equal(shown("first"), "Environmental");
  assert.equal(shown("second"), "Policy");
});

test("the background picture becomes the lowest layer in one step, and goes back the same", () => {
  const { editor, commands, steps } = open();
  commands.changeBackground({ assetId: "asset-1", fit: "contain", focalPoint: { x: 20, y: 70 }, overlay: { color: "#102030", opacity: 0.4, from: "full" } });
  const before = steps();
  commands.backgroundToLayer();
  assert.equal(steps(), before + 1);
  const { background, elements } = currentComposition(editor.get());
  assert.equal(background.assetId, undefined);
  assert.equal(background.overlay, undefined);
  const [picture, tint] = elements;
  assert.ok(picture.type === "image" && picture.assetId === "asset-1" && picture.fit === "contain");
  // Exactly where the background is drawn: 102% of the page, around its middle.
  assert.deepEqual([picture.x, picture.y, picture.width, picture.height], [-2.1, -2.97, 214.2, 302.94]);
  assert.ok(tint.type === "shape" && tint.locked && tint.opacity === 0.4 && tint.fill === "#102030");
  assert.deepEqual(editor.get().selection, [picture.id]);
  commands.layerToBackground(picture.id);
  const back = currentComposition(editor.get());
  assert.deepEqual([back.background.assetId, back.background.fit, back.background.focalPoint], ["asset-1", "contain", { x: 20, y: 70 }]);
  assert.equal(back.elements.some((element) => element.type === "image"), false);
});

test("a small picture fills the page as the background, and a fading tint is not lost without a word", () => {
  const { editor, commands } = open();
  commands.addImage({ assetId: "asset-2", name: "hills.png", width: 300, height: 200 });
  commands.change(editor.get().selection, { fit: "contain" });
  commands.layerToBackground(editor.get().selection[0]);
  assert.equal(currentComposition(editor.get()).background.fit, "cover");
  commands.changeBackground({ overlay: { color: "#000000", opacity: 0.5, from: "bottom" } });
  commands.backgroundToLayer();
  assert.equal(currentComposition(editor.get()).elements.filter((element) => element.name === "Tint").length, 0);
  assert.match(editor.get().notice?.text ?? "", /fading tint/);
});

test("the AI's mark goes with the first change", () => {
  assert.equal("generated" in settledComposition({ ...cover, generated: true }), false);
});
