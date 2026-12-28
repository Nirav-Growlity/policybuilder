import assert from "node:assert/strict";
import test from "node:test";
import { makeSamplePolicy } from "../store";
import { ENVIRONMENTAL_SDG_SUGGESTIONS, limitSuggestedSdgs } from "../constants";
import { finalizeModelOutput } from "./finalize-output";
import { REVIEW_EDIT_RULE, focusTopicGuidance, qualitativeToneRule, reviewPromptInstruction, sdgPromptRule } from "./prompt-rules";
import { blockFormatNote, editDirective, editSourceText, isEditableTextType, parseBlockFormat, parseEdit, shortenLimit } from "./policy-edit";

const LONG = "The Company commits to reduce energy use across every site. It will report progress each year. It will train all staff on energy saving. It will review this policy every two years.";

test("shorten sets a hard word limit below the current length", () => {
  const directive = editDirective({ action: "shorten" }, LONG);
  assert.match(directive, new RegExp(`${shortenLimit(LONG)} words or fewer`));
  assert.ok(shortenLimit(LONG) < LONG.split(/\s+/).length);
  assert.match(directive, /overrides the length guidance/);
});

test("rewrite marks the text as replaced so the model does not hand it back", () => {
  assert.match(editDirective({ action: "rewrite" }, LONG), /being replaced/);
  assert.match(editDirective({ action: "rewrite", instruction: "Mention Gujarat" }, LONG), /Mention Gujarat/);
});

test("grammar only corrects, and custom carries the user's words", () => {
  assert.match(editDirective({ action: "grammar" }, LONG), /grammar, spelling and punctuation only/);
  assert.match(editDirective({ action: "custom", instruction: "Use a list" }, LONG), /"Use a list"/);
});

test("edits from a request body are validated", () => {
  assert.deepEqual(parseEdit({ action: "improve" }), { action: "improve" });
  assert.deepEqual(parseEdit({ action: "custom", instruction: "  Shorter  " }), { action: "custom", instruction: "Shorter" });
  assert.equal(parseEdit({ action: "delete" }), null);
  assert.equal(parseEdit({ action: "custom", instruction: 4 }), null);
  assert.equal(parseEdit("improve"), null);
});

test("definitions and custom blocks can be edited like the other text sections", () => {
  assert.equal(isEditableTextType("definitions"), true);
  assert.equal(isEditableTextType("custom-block"), true);
  assert.equal(isEditableTextType("qualitative"), false);
});

test("a custom block's format is validated and lists are told to carry no markers", () => {
  assert.equal(parseBlockFormat("bullets"), "bullets");
  assert.equal(parseBlockFormat("numbered"), "numbered");
  assert.equal(parseBlockFormat("table"), "paragraph");
  assert.equal(parseBlockFormat(undefined), "paragraph");
  assert.match(blockFormatNote("paragraph"), /one paragraph/);
  assert.match(blockFormatNote("bullets"), /one item per line.*no bullet characters/);
  assert.match(blockFormatNote("numbered"), /numbered list/);
});

test("the edit source is a section's text or one target's sentence", () => {
  assert.equal(editSourceText("  Text  "), "Text");
  assert.equal(editSourceText({ target: "Cut waste by 20%.", baseline: "FY 2024-25" }), "Cut waste by 20%.");
  assert.equal(editSourceText(["a", "b"]), "");
});

// Prompt rules and output clean-up that /api/ai applies; they live in lib/ai so they can be tested.

test("qualitative objectives are asked for in the simple present, over the references' tense", () => {
  const rule = qualitativeToneRule();
  assert.match(rule, /simple present/);
  assert.match(rule, /Never use will, shall or "is going to"/);
  assert.match(rule, /"We conduct…"/);
  assert.match(rule, /"SOLEX ensures…"/);
  assert.match(rule, /"and will explore" becomes "and explores"/);
  assert.match(rule, /overrides the tense of the reference policies, the imported policy and any existing content/);
  assert.equal(qualitativeToneRule({ action: "grammar" }), "");
  for (const action of ["improve", "shorten", "rewrite", "custom"] as const) assert.match(qualitativeToneRule({ action }), /simple present/);
});

test("the review prompt caps length, drops date lines and placeholders, and keeps the reviewer designation", () => {
  const prompt = reviewPromptInstruction("a Policy of Acme", ["EHS Manager"]);
  assert.match(prompt, /At most 90 words/);
  assert.match(prompt, /one or two short paragraphs/);
  assert.match(prompt, /No heading/);
  assert.match(prompt, /"Last Review Date" or "Next Review Date"/);
  assert.match(prompt, /\[To be confirmed\]/);
  assert.match(prompt, /overrides the length of the reference policies; an explicit user directive still wins/);
  assert.match(prompt, /Use these configured reviewer designation\(s\): EHS Manager\./);
  assert.match(prompt, /frequency, triggers, approval and communication/);
  assert.match(REVIEW_EDIT_RULE, /Last Review Date/);
});

test("environmental SDG prompts offer only the environment goals, and other types are unchanged", () => {
  const environmental = sdgPromptRule("environmental");
  assert.match(environmental.rule, /SDG 3, 6, 7, 9, 11, 12, 13, 14, 15/);
  assert.match(environmental.rule, /not SDG 8 or SDG 16/);
  assert.deepEqual(JSON.parse(environmental.example).filter((goal: number) => !ENVIRONMENTAL_SDG_SUGGESTIONS.includes(goal)), []);
  assert.deepEqual(sdgPromptRule("ethics"), { rule: "", example: "[1,3,8]" });
});

test("suggested SDGs are limited for environmental policies only", () => {
  assert.deepEqual(limitSuggestedSdgs("environmental", [8, 13, 16, 6, 13, 99, "7"]), [13, 6]);
  assert.deepEqual(limitSuggestedSdgs("ethics", [8, 16, 8]), [8, 16]);
  assert.deepEqual(limitSuggestedSdgs("environmental", [8, 16]), []);
});

test("the server result holds SDG suggestions and review text to the rules", () => {
  const environmental = makeSamplePolicy();
  const sdg = finalizeModelOutput('```json\n{"sdgs": [8, 13, 16, 12]}\n```', { type: "sdg", policy: environmental });
  assert.deepEqual(sdg.sdgs, [13, 12]);
  const ethics = { ...environmental, policyType: "ethics" as const };
  assert.deepEqual(finalizeModelOutput('{"sdgs": [8, 16]}', { type: "sdg", policy: ethics }).sdgs, [8, 16]);

  const review = finalizeModelOutput(JSON.stringify({ text: "The EHS Manager reviews this policy yearly.\nLast Review Date: [To be confirmed]\nNext Review Date: TBC" }), { type: "review", policy: environmental });
  assert.equal(review.text, "The EHS Manager reviews this policy yearly.");
  assert.equal(finalizeModelOutput("Reviewed yearly.\nNext Review Date: -", { type: "review", policy: environmental }).text, "Reviewed yearly.");
  // Only the review section is cleaned.
  const monitoring = JSON.stringify({ text: "Next Review Date: [To be confirmed]" });
  assert.equal(finalizeModelOutput(monitoring, { type: "monitoring", policy: environmental }).text, "Next Review Date: [To be confirmed]");
});

test("area guidance applies only to the policy type's additional topics", () => {
  assert.match(focusTopicGuidance("ethics", "Do's and Don'ts", "qualitative"), /starts? every item with "Do" or "Don't"/i);
  assert.match(focusTopicGuidance("ethics", "do’s and don’ts", "qualitative"), /"Do" or "Don't"/);
  assert.match(focusTopicGuidance("ethics", "Policy Violation", "qualitative"), /reported.*investigated.*disciplinary.*non-retaliation/);
  assert.match(focusTopicGuidance("sustainable-procurement", "General Targets", "quantitative"), /code of conduct|Code of Conduct/);
  assert.match(focusTopicGuidance("sustainable-procurement", "General Targets", "quantitative"), /ESG assessment/);
  assert.equal(focusTopicGuidance("sustainable-procurement", "General Targets", "qualitative"), "");
  assert.equal(focusTopicGuidance("environmental", "General Targets", "quantitative"), "");
  assert.equal(focusTopicGuidance("ethics", "Corruption", "qualitative"), "");
});
