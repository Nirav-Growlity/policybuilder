import assert from "node:assert/strict";
import test from "node:test";
import { newObjectives } from "./policy-sections";
import { parseRequestedCount } from "./requested-count";

const reads = (expected: number | null, prompts: string[]) => {
  for (const prompt of prompts) assert.equal(parseRequestedCount(prompt), expected, prompt);
};

test("a number counts when the prompt says how many items to write", () => {
  reads(3, ["Give me 3 on solar", "3 targets", "3", "Three", "Write three objectives about water", "add 3 more", "Focus on solar. Only 3.", "Generate exactly 3 new measurable targets for Pune", "I need 3 short water objectives", "3 on solar and wind", "Focus on solar, 3 objectives", "Please write 3 targets.", "Cover water.\nGive me 3 targets on reuse"]);
  reads(1, ["one objective on zero landfill", "Write a single target on Scope 3 emissions", "Just 1"]);
  reads(2, ["Add two roles for the EHS team", "give me 2 for the Pune plant", "2 objectives that cut Scope 1 and 2 emissions by 5%"]);
  reads(2, ["give me 2 qualitative targets", "giv me 2 qualitativ objectivs", "so give me 2 different ones", "pls give me just 2", "Focus on water and give me 2 objectives", "Focus on water, then write 2 targets"]);
  reads(4, ["4 different quantitative ones", "give me 4 different quantitative ones", "4 quantitatives on energy", "Give me 4 different quantiatives one"]);
  reads(10, ["give me 10 targets", "ten objectives on packaging"]);
});

test("a number that names or measures something is not a count", () => {
  reads(null, [
    "Focus on Scope 3 emissions",
    "Scope 1 and 2 reduction targets",
    "Cover scope 1, 2 and 3",
    "Reduce water use by 5%",
    "5 % less waste",
    "Align with SDG 7 and SDG 8",
    "Mention goal 6",
    "Follow ISO 9001 and ISO 14001",
    "Cut energy by 1.5 times",
    "Use 5 year targets",
    "Targets for our 3 sites in Gujarat",
    "A 2 percent yearly target",
    "Cover the 4 plants and 2 warehouses",
    "Target year 2030, baseline 2024",
    "Focus on one thing: solar",
    "One of the objectives should name the EHS Manager",
    "Phase 2 targets only",
    "1. Focus on solar\n2. Mention suppliers",
    "1) Solar\n2) Wind",
    "Include 3 new solar plants we are building",
    "Add 3 new solar plants",
    "Do not combine topics in one objective",
    "Cover the 3 commitments from last year",
    "Write about 2 commitments we made in Pune",
    "One objective should name the EHS Manager",
    "Each objective must name one responsible role",
    "Keep everything short",
    "",
  ]);
  assert.equal(parseRequestedCount(undefined), null);
});

test("an unclear number is left to the AI", () => {
  reads(null, ["2-3 objectives", "3 to 5 targets", "two or three objectives", "one objective per site", "One target for each plant", "2 objectives on water, 4 objectives on energy", "Give me 100 targets", "0 targets",
    "2 objectives on water and 2 objectives on energy", "One target for Pune and one target for Nashik", "Write one objective about solar and two about wind", "Write one objective about solar and a wind target",
    "Include one objective about solar and the rest about wind", "at least 3 targets", "give me 2 qualitative and 4 quantitative targets", "Don't give me 5", "give me 2 paragraphs", "give me 3 new solar ideas", "3 or more targets", "Give me 3 targets, each with a number"]);
});

test("a long prompt is read quickly", () => {
  const started = performance.now();
  for (const piece of ["3 new ", "one two ", "scope 1, ", "give me ", "a a a ", " \n"]) parseRequestedCount(piece.repeat(4_000 / piece.length));
  assert.ok(performance.now() - started < 1_000);
});

test("the answer is cut only to a number that was asked for", () => {
  const written = ["We map Scope 3 emissions.", "We ask suppliers for data.", "We report yearly.", "We train buyers."];
  assert.equal(newObjectives(written, [], { customPrompt: "Focus on Scope 3 emissions, cut by 5%" }).length, 4);
  assert.equal(newObjectives(written, [], { customPrompt: "Give me 2 on Scope 3" }).length, 2);
});
