import assert from "node:assert/strict";
import test from "node:test";
import { makeSamplePolicy } from "../store";
import type { ImportedPolicyContext } from "../types";
import { buildPolicyPrompt } from "./policy-prompt";
import { MAX_INSTRUCTION_CHARS, parseInstruction, type AIContext, type AIRequestType } from "./prompts";

const TYPES: AIRequestType[] = ["preface", "declaration", "scope", "definitions", "qualitative", "quantitative", "quantitative-topic", "sdg", "responsibilities", "monitoring", "review", "custom-block", "all"];
const policy = makeSamplePolicy();
const DIRECTIVE = "Focus on Scope 3 emissions from suppliers, in plain words";
const reference = {
  fileName: "old.docx", title: "Old policy", text: "Applies to the old plant.",
  sections: [{ id: "s", title: "Scope", kind: "scope", level: 1, blocks: [{ type: "paragraph", text: "Applies to the old plant." }] }],
} as unknown as ImportedPolicyContext;
const request = (type: AIRequestType, more: Partial<AIContext> = {}): AIContext => ({ type, policy, areaIndex: 0, areaName: type === "quantitative-topic" || type === "custom-block" ? "Water" : undefined, referencePolicy: reference, ...more });

const MATCH_REFERENCES = /MUST match the same length, depth, and structure/;
const DECIDES = /directive for this request\. It decides what you write/;

test("with a custom prompt every section is told that the prompt decides, and the context is background", () => {
  for (const type of TYPES) {
    const { system, context, user } = buildPolicyPrompt(request(type, { customPrompt: DIRECTIVE }));
    assert.match(system, DECIDES, type);
    assert.doesNotMatch(system, MATCH_REFERENCES, type);
    assert.match(system, /Always return valid JSON/, type);
    assert.match(system, /Do not state facts about the company that neither/, type);
    // The context is still sent, but no longer as the main reference.
    assert.match(context, /^BACKGROUND ONLY\./, type);
    assert.match(context, /COMPANY CLASSIFICATION CONTEXT/, type);
    assert.match(context, /Reference templates scoped to/, type);
    assert.match(context, /Applies to the old plant\./, type);
    assert.doesNotMatch(context, /is the main reference/, type);
    // The prompt opens the request, its rules follow the task, and it is given once.
    assert.ok(user.startsWith(`HIGHEST PRIORITY USER DIRECTIVE: "${DIRECTIVE}"`), type);
    assert.equal(user.split(DIRECTIVE).length, 2, type);
    assert.ok(user.indexOf("HOW TO FOLLOW THE USER DIRECTIVE") > user.indexOf("TASK"), type);
    assert.match(user, /outranks the reference policies, any imported policy/, type);
    assert.match(user, /Return JSON/, type);
    // "Scope 3" is a subject, not a number of items.
    assert.doesNotMatch(user, /EXACTLY 3/, type);
  }
});

test("without a custom prompt the references still set the length and structure", () => {
  for (const type of TYPES) {
    const { system, context, user } = buildPolicyPrompt(request(type));
    assert.match(system, MATCH_REFERENCES, type);
    assert.match(context, /^COMPANY CLASSIFICATION CONTEXT/, type);
    assert.match(context, /is the main reference/, type);
    assert.doesNotMatch(user, /HIGHEST PRIORITY|HOW TO FOLLOW/, type);
  }
  assert.match(buildPolicyPrompt(request("qualitative")).user, /If no count is specified in the user directive, generate 3 new objectives\./);
});

test("lists follow the number and the subject the user names", () => {
  const counted = buildPolicyPrompt(request("quantitative", { customPrompt: "Give me 5 targets on Scope 3" })).user;
  assert.match(counted, /EXACTLY 5 new/);
  assert.doesNotMatch(counted, /If no count is specified/);

  const open = buildPolicyPrompt(request("qualitative", { customPrompt: DIRECTIVE })).user;
  assert.match(open, /up to 3, every one of them on what the directive asks for/);
  assert.match(open, new RegExp(`names a subject outside "${policy.focusAreas[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}", write about the subject it names`));

  // A number of paragraphs is not a number of items.
  assert.doesNotMatch(buildPolicyPrompt(request("preface", { customPrompt: "Write 2 points only" })).user, /CRITICAL QUANTITY/);
});

test("what the document needs stays fixed: years, one sentence per target, allowed goals", () => {
  assert.match(buildPolicyPrompt(request("quantitative", { customPrompt: DIRECTIVE })).user, /Only the return format and the years that can be chosen and one measurable sentence/);
  assert.match(buildPolicyPrompt(request("sdg", { customPrompt: DIRECTIVE })).user, /the goals that may be suggested/);
});

test("an empty row and a custom edit follow the prompt too, other edits are unchanged", () => {
  const row = buildPolicyPrompt(request("qualitative", { single: true, customPrompt: DIRECTIVE, existingContent: ["We train staff."] }));
  assert.match(row.system, DECIDES);
  assert.ok(row.user.startsWith("HIGHEST PRIORITY USER DIRECTIVE"));
  assert.match(row.user, /exactly ONE qualitative objective/);

  const text = "The Company saves energy.";
  const custom = buildPolicyPrompt(request("scope", { existingContent: text, edit: { action: "custom", instruction: "Add a paragraph on water" } }));
  assert.match(custom.system, DECIDES);
  assert.match(custom.user, /"Add a paragraph on water"/);
  assert.match(custom.user, /Add, drop or move points where the instruction asks for it/);
  assert.doesNotMatch(custom.user, /Do not add new points/);
  // The text may come from the imported policy, so an edit never gets that policy as well.
  assert.doesNotMatch(custom.context, /old plant/);

  const rows = buildPolicyPrompt(request("qualitative", { existingContent: [{ id: "r1", text }], edit: { action: "custom", instruction: "Name the EHS Manager" } }));
  assert.match(rows.system, DECIDES);
  assert.match(rows.user, /If the user's instruction asks for another tense, use that one/);

  const improve = buildPolicyPrompt(request("scope", { existingContent: text, edit: { action: "improve" } }));
  assert.match(improve.system, MATCH_REFERENCES);
  assert.match(improve.user, /Do not add new points beside it/);
});

test("an instruction for text that is not there yet is used to write it", () => {
  const { system, user } = buildPolicyPrompt(request("scope", { existingContent: "", edit: { action: "custom", instruction: DIRECTIVE } }));
  assert.match(system, DECIDES);
  assert.ok(user.startsWith(`HIGHEST PRIORITY USER DIRECTIVE: "${DIRECTIVE}"`));
});

test("a custom prompt from a request body is trimmed and checked", () => {
  assert.equal(parseInstruction("  Solar only  "), "Solar only");
  assert.equal(parseInstruction("   "), undefined);
  assert.equal(parseInstruction(4), undefined);
  assert.equal(parseInstruction("x".repeat(MAX_INSTRUCTION_CHARS + 5))?.length, MAX_INSTRUCTION_CHARS);
});
