import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CoverEditor, createInitialCoverComposition, prepareCoverEditorComposition } from "./cover-editor";
import { PolicyCoverPreview } from "@/components/policy/policy-preview";
import { initialPolicy, makeSamplePolicy } from "@/lib/store";
import { savedAICover } from "@/scripts/saved-ai-cover";
import type { CoverComposition, Policy } from "@/lib/types";

const editor = (policy: Policy, composition?: CoverComposition, slot: "manual" | "ai" = "manual") =>
  renderToStaticMarkup(<CoverEditor policy={policy} slot={slot} composition={composition} stored onWrite={() => undefined} onClose={() => undefined} />);
const withTitle = (composition: CoverComposition, patch: object): CoverComposition =>
  ({ ...composition, elements: composition.elements.map((element) => element.id === "cover-policy-title" ? { ...element, ...patch } as typeof element : element) });

test("the editor shows one page, its tools and its settings", () => {
  const markup = editor(initialPolicy("environmental"));
  assert.equal(markup.match(/data-cover-editor/g)?.length, 1);
  assert.equal(markup.match(/data-cover-page/g)?.length, 1);
  assert.match(markup, /aria-label="Cover tools"/);
  assert.match(markup, /Save &amp; done/);
  assert.match(markup, /Back to review/);
});

test("every icon-only button has a name", () => {
  const markup = editor(makeSamplePolicy());
  const buttons = markup.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? [];
  assert.ok(buttons.length > 8);
  for (const button of buttons) {
    const words = button.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").trim();
    assert.ok(words || /aria-label="[^"]+"/.test(button), button.slice(0, 200));
  }
});

test("a new cover starts as the template cover, with the effective date and revision", () => {
  const policy = makeSamplePolicy();
  const composition = createInitialCoverComposition(policy);
  assert.equal(composition.authored, true);
  const bindings = composition.elements.flatMap((element) => element.type === "text" && element.content.kind === "binding" ? [element.content.binding] : []);
  for (const binding of ["policyTitle", "effectiveDate", "revision"]) assert.ok(bindings.includes(binding as never), binding);
});

test("a saved AI cover opens with the colours and type it was saved with", () => {
  const markup = editor(makeSamplePolicy(), {
    schemaVersion: 1,
    authored: true,
    sourceTemplateId: "ai-generated",
    background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [{ id: "ai-cover-policyTitle", type: "text", x: 30, y: 40, width: 140, height: 45, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, content: { kind: "literal", text: "Editable title" }, fontFamily: "Arial", fontSize: 24, color: "#27C5EC", bold: false, italic: false, underline: false, align: "right", lineHeight: 1.1, letterSpacing: 0.3 }],
  }, "ai");
  assert.match(markup, /color:#27C5EC/i);
  assert.match(markup, /font-family:[^;"]*Arial/);
  assert.match(markup, /letter-spacing:/);
});

test("reopening an edited cover changes nothing", () => {
  const policy = makeSamplePolicy();
  const once = prepareCoverEditorComposition(policy, withTitle(createInitialCoverComposition(policy), { x: 44, y: 72 }));
  assert.deepEqual(prepareCoverEditorComposition(policy, once), once);
});

test("the document preview shows the words and place chosen in the editor", () => {
  const policy = makeSamplePolicy();
  const edited = withTitle(createInitialCoverComposition(policy), { x: 44, content: { kind: "literal", text: "Edited title" } });
  const markup = renderToStaticMarkup(<PolicyCoverPreview policy={{ ...policy, coverComposition: edited, activeCoverVariant: "manual" }} />);
  assert.match(markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), /Edited title/);
});

test("the canvas shows the page border only on covers that print it", () => {
  const policy: Policy = { ...makeSamplePolicy(), templateBrandOverrides: { schemaVersion: 1, pageBorder: { enabled: true, widthPt: 2, insetMm: 10, scope: "all" } } };
  const frame = /data-cover-print-frame/;
  assert.match(editor(policy), frame);
  assert.match(editor(policy, createInitialCoverComposition(policy)), frame);
  const older = savedAICover("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL3zgAAAABJRU5ErkJggg==");
  assert.doesNotMatch(editor(policy, older, "ai"), frame);
  assert.doesNotMatch(editor(policy, prepareCoverEditorComposition(policy, older), "ai"), frame);
});
