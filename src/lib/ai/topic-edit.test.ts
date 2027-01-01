import assert from "node:assert/strict";
import test from "node:test";
import { makeSamplePolicy } from "../store";
import { normalizeQuantitativeTarget } from "../quantitative";
import type { QuantitativeTarget } from "../types";
import { finalizeModelOutput } from "./finalize-output";
import { shortenLimit } from "./policy-edit";
import type { AIEdit } from "./prompts";
import { applyReply, describeEdit, matchReply, objectiveKind, targetKind, undoTopicEdit, type Entry, type ReplyRow, type RowKind } from "./topic-edit";
import { dropEmptyRows, oneRowPrompt, parseRowSettings, rowEditPrompt } from "./topic-prompts";

const custom = (instruction: string): AIEdit => ({ action: "custom", instruction });
const topic = { policyType: "environmental" as const, area: "Energy", subject: "a Environmental Policy of Acme", quantitativeRules: "YEAR RULES", targetShape: '{"target": "..."}' };

test("AI Write on an empty row asks for one new item and shows the topic's others", () => {
  const prompt = oneRowPrompt({ ...topic, kind: "qualitative", others: ["We train every operator."], instruction: "Give me 3 on solar" });
  assert.match(prompt, /exactly ONE qualitative objective for "Energy"/);
  assert.match(prompt, /simple present/);
  assert.match(prompt, /We train every operator\./);
  assert.match(prompt, /Do not repeat, rephrase or edit/);
  assert.match(prompt, /HIGHEST PRIORITY USER DIRECTIVE: "Give me 3 on solar"/);
  assert.match(prompt, /return one objective even if the directive/);
  assert.doesNotMatch(prompt, /EXACTLY 3/);

  const target = oneRowPrompt({ ...topic, kind: "quantitative", others: [{ target: "Cut energy by 20%." }], settings: parseRowSettings({ baseline: "FY 2022-23", deadline: "FY 2031-32", reportingFrequency: "Target period" }) });
  assert.match(target, /exactly ONE quantitative target/);
  assert.match(target, /YEAR RULES/);
  assert.match(target, /Cut energy by 20%\./);
  assert.match(target, /"baseline":"FY 2022-23","deadline":"FY 2031-32"/);
  assert.doesNotMatch(oneRowPrompt({ ...topic, kind: "quantitative", others: [] }), /OTHER TARGETS|has set this row/);
});

test("the server keeps one item for one row, and empty rows never reach the prompt", () => {
  const policy = makeSamplePolicy();
  assert.deepEqual(finalizeModelOutput('{"objectives": ["", "One.", "Two."]}', { type: "qualitative", policy, single: true }).objectives, ["One."]);
  assert.equal(finalizeModelOutput('{"targets": [{"target": "Cut 5%."}, {"target": "Cut 6%."}]}', { type: "quantitative", policy, single: true }).targets.length, 1);
  assert.equal(finalizeModelOutput('{"objectives": ["One.", "Two."]}', { type: "qualitative", policy }).objectives.length, 2);
  assert.deepEqual(dropEmptyRows(["One.", "", "  "]), ["One."]);
  assert.deepEqual(dropEmptyRows([{ target: " " }, { target: "Cut 5%." }]), [{ target: "Cut 5%." }]);
  assert.deepEqual(dropEmptyRows([{ id: "r1", text: " " }, { id: "r2", text: "Cut 5%." }]), [{ id: "r2", text: "Cut 5%." }]);
  assert.deepEqual(dropEmptyRows([{ role: "Manager", duty: "" }, 7]), [{ role: "Manager", duty: "" }, 7]);
  assert.equal(dropEmptyRows("text"), "text");
});

test("an edit request names every row, and the reply rules depend on the action", () => {
  const rows = [{ id: "r1", text: "We train every operator on the safe use of machines and materials at all sites every year." }, { id: "r2", text: "We audit suppliers." }];
  const improve = rowEditPrompt({ ...topic, kind: "qualitative", edit: { action: "improve" }, rows });
  assert.match(improve, /"id":"r2","text":"We audit suppliers\."/);
  assert.match(improve, /exactly one row for every row/);
  assert.match(improve, /Keep every number/);
  assert.match(improve, /simple present/);
  assert.doesNotMatch(improve, /"removed"/);
  const shorten = rowEditPrompt({ ...topic, kind: "qualitative", edit: { action: "shorten" }, rows });
  assert.match(shorten, new RegExp(`r1, ${shortenLimit(rows[0].text)} words or fewer; r2, ${shortenLimit(rows[1].text)} words`));
  assert.doesNotMatch(rowEditPrompt({ ...topic, kind: "qualitative", edit: { action: "grammar" }, rows }), /simple present/);

  const change = rowEditPrompt({ ...topic, kind: "quantitative", edit: custom("Put the water target first"), rows });
  assert.match(change, /Change only what the instruction asks for/);
  assert.match(change, /Put the water target first/);
  assert.match(change, /add exactly that many and keep the rows above/);
  assert.match(change, /YEAR RULES/);
  assert.match(change, /"removed": \[\]/);
  assert.doesNotMatch(change, /exactly one row for every row/);
  assert.match(rowEditPrompt({ ...topic, kind: "quantitative", edit: { action: "grammar" }, rows: rows.slice(0, 1) }), /^Edit one quantitative target/);
});

const row = (target: string, more: Partial<QuantitativeTarget> = {}) => normalizeQuantitativeTarget({ target, baseline: "FY 2024-25", deadline: "FY 2029-30", ...more });
const entries = <T>(...rows: T[]): Entry<T>[] => rows.map((item, index) => ({ id: `r${index + 1}`, row: item }));
/** Runs an answer through the same two steps as the app. */
function run<T>(kind: RowKind<T>, current: Entry<T>[], edit: AIEdit, reply: { rows: unknown[]; removed?: unknown }) {
  const sent = current.filter((entry) => kind.text(entry.row).trim());
  const rows = matchReply(edit, sent.map((entry) => entry.id), reply);
  assert.ok(rows, "the answer matches the rows");
  let next = 0;
  const done = applyReply({ current, sent, reply: rows, edit, kind, newId: () => `n${next += 1}` });
  assert.ok(done, "the answer lands");
  return { ...done, message: describeEdit(done.summary, edit, kind === (objectiveKind as unknown) ? "objective" : "target", sent.length) };
}
const targets = targetKind("FY");
const from = (id: string | string[], text: string, more: Partial<ReplyRow> = {}): ReplyRow => ({ from: Array.isArray(id) ? id : id ? [id] : [], text, ...more });
const ENERGY = "Cut energy use by 20% by FY 2029-30.";
const WATER = "Cut water use by 10% by FY 2034-35.";
const energyAndWater = () => entries(row(ENERGY), row(WATER, { deadline: "FY 2034-35" }));
const years = (list: Entry<QuantitativeTarget>[]) => list.map(({ row: item }) => [item.target, item.deadline]);

test("moving, splitting, removing and adding targets never gives one the years of another", () => {
  const first = run(targets, energyAndWater(), custom("Put the water target first"), { rows: [from("r2", WATER), from("r1", ENERGY)] });
  assert.deepEqual(years(first.after), [[WATER, "FY 2034-35"], [ENERGY, "FY 2029-30"]]);
  assert.deepEqual(first.after.map((entry) => entry.id), ["r2", "r1"]);
  assert.equal(first.message, "Order changed.");

  const split = run(targets, energyAndWater(), custom("Split the first target into two targets"), { rows: [from("r1", "Cut electricity use by 20% by FY 2029-30."), from("r1", "Cut fuel use by 20% by FY 2029-30."), from("r2", WATER)] });
  assert.deepEqual(split.after.map(({ id, row: item }) => [id, item.deadline]), [["r1", "FY 2029-30"], ["n1", "FY 2029-30"], ["r2", "FY 2034-35"]]);
  assert.equal(split.after[2].row.target, WATER);
  assert.equal(split.message, "1 target split into 2.");

  const swapped = run(targets, energyAndWater(), custom("Remove the first target and add a target about solar"), {
    rows: [from("r2", WATER), from("", "Install 500 kW of solar by FY 2027-28 from the FY 2025-26 baseline.", { baseline: "FY 2025-26", deadline: "FY 2027-28", reportingFrequency: "Target period" })],
    removed: ["r1"],
  });
  assert.deepEqual(years(swapped.after), [[WATER, "FY 2034-35"], ["Install 500 kW of solar by FY 2027-28 from the FY 2025-26 baseline.", "FY 2027-28"]]);
  assert.equal(swapped.message, "1 target added, 1 removed.");
});

test("fixed actions keep years, basis and figures, and say which rows were left alone", () => {
  const rows = [...energyAndWater(), { id: "r3", row: row("Train 100% of staff annually.", { baseline: "", deadline: "", reportingFrequency: "Annually" }) }];
  for (const action of ["improve", "shorten", "grammar", "rewrite"] as const) {
    const done = run(targets, rows, { action }, { rows: [from("r3", "Train all staff (100 %) annually."), from("r1", "Cut energy use by 25% by FY 2029-30."), from("r2", "Reduce water use by 10% by FY 2034-35.", { deadline: "FY 2040-41" })] });
    assert.deepEqual(done.after, [rows[0], { id: "r2", row: { ...rows[1].row, target: "Reduce water use by 10% by FY 2034-35." } }, { id: "r3", row: { ...rows[2].row, target: "Train all staff (100 %) annually." } }]);
    assert.match(done.message, /^(?:2 targets [a-z ]+|3 targets checked, 2 corrected)\. 1 target was left as it was because the AI changed a figure\.$/);
  }
  const one = run(targets, rows.slice(0, 1), { action: "grammar" }, { rows: [from("r1", "Cut energy use by 25% by FY 2029-30.")] });
  assert.equal(one.changes.length, 0);
  assert.equal(one.message, "The target was left as it was because the AI changed a figure.");
});

test("the message says how many rows were checked and how many changed", () => {
  const rows = entries("Alpha.", "Bravo.", "Charlie.");
  const say = (action: "grammar" | "improve", list: Entry<string>[], ...texts: string[]) => run(objectiveKind, list, { action }, { rows: texts.map((text, index) => from(list[index].id, text)) }).message;
  assert.equal(say("grammar", rows, "Alpha.", "Bravo!", "Charlie."), "3 objectives checked, 1 corrected.");
  assert.equal(say("grammar", rows, "Alpha 5%.", "Bravo!", "Charlie."), "3 objectives checked, 1 corrected. 1 objective was left as it was because the AI changed a figure.");
  assert.equal(say("grammar", rows.slice(0, 1), "Alpha!"), "Objective corrected.");
  assert.equal(say("improve", rows, "Alpha.", "Bravo!", "Charlie!"), "2 objectives improved, 1 needed no change.");
  assert.equal(say("improve", rows, "Alpha!", "Bravo!", "Charlie!"), "3 objectives improved.");
  assert.equal(say("grammar", rows, "Alpha.", "Bravo.", "Charlie."), "");
});

test("a custom instruction changes dates only on the rows whose answer changes them", () => {
  const moved = run(targets, energyAndWater(), custom("Set the end date of the first to FY31"), { rows: [from("r1", "Cut energy use by 20% by FY 2030-31.", { deadline: "FY 2030-31" }), from("r2", WATER)] });
  assert.deepEqual(years(moved.after), [["Cut energy use by 20% by FY 2030-31.", "FY 2030-31"], [WATER, "FY 2034-35"]]);
  assert.equal(moved.message, "1 target edited. Dates changed on 1 target.");

  const iso = run(targets, energyAndWater(), custom("Refer to ISO 14001:2015"), { rows: [from("r1", "Cut energy use by 20% by FY 2029-30, in line with ISO 14001:2015."), from("r2", WATER)] });
  assert.deepEqual(iso.after.map(({ row: item }) => [item.baseline, item.deadline]), [["FY 2024-25", "FY 2029-30"], ["FY 2024-25", "FY 2034-35"]]);
  assert.equal(iso.after[0].row.target, "Cut energy use by 20% by FY 2029-30, in line with ISO 14001:2015.");
  assert.equal(iso.message, "1 target edited.");

  const removed = run(targets, energyAndWater(), custom("Remove the last target"), { rows: [from("r1", ENERGY)], removed: ["r2"] });
  assert.deepEqual(removed.after, energyAndWater().slice(0, 1));
  assert.equal(removed.message, "1 target removed.");
});

test("rows may be merged, removed and reduced however the instruction is worded, and empty rows stay", () => {
  const rows = entries("Alpha.", "", "Bravo.", "Charlie.");
  const texts = (list: Entry<string>[]) => list.map((entry) => entry.row);
  const reduced = run(objectiveKind, rows, custom("Reduce these to two"), { rows: [from(["r1", "r3"], "Alpha and bravo."), from("r4", "Charlie.")] });
  assert.deepEqual(texts(reduced.after), ["Alpha and bravo.", "", "Charlie."]);
  assert.equal(reduced.message, "2 objectives merged into 1.");
  const third = run(objectiveKind, rows, custom("Remove number 3"), { rows: [from("r1", "Alpha."), from("r3", "Bravo.")], removed: ["r4"] });
  assert.deepEqual(texts(third.after), ["Alpha.", "", "Bravo."]);
  const all = run(objectiveKind, rows, custom("Remove everything"), { rows: [], removed: ["r1", "r3", "r4"] });
  assert.deepEqual(texts(all.after), [""]);
});

test("an answer that cannot be matched to the rows is refused", () => {
  const ids = ["r1", "r2"];
  const good = { rows: [from("r1", "A."), from("r2", "B.")] };
  for (const edit of [{ action: "improve" } as const, custom("Mention suppliers")]) {
    assert.ok(matchReply(edit, ids, good));
    const bad: Record<string, Parameters<typeof matchReply>[2]> = {
      "no rows": {},
      "a forgotten row": { rows: [from("r1", "A.")] },
      "an unknown id": { rows: [...good.rows, from("r9", "C.")] },
      "an id twice in one row": { rows: [from(["r1", "r1"], "A."), from("r2", "B.")] },
      "a row without from": { rows: [{ text: "A." }, from("r2", "B.")] },
      "an empty text": { rows: [from("r1", " "), from("r2", "B.")] },
      "a removed row that is also kept": { ...good, removed: ["r1"] },
      "an unknown removed id": { ...good, removed: ["r9"] },
      "a row removed twice": { rows: [from("r1", "A.")], removed: ["r2", "r2"] },
    };
    for (const [name, reply] of Object.entries(bad)) assert.equal(matchReply(edit, ids, reply), null, name);
  }
  // "Do not remove any objectives" is not read as permission: only the ids count, and only a custom edit may use them.
  for (const reply of [{ rows: [from("r1", "A.")], removed: ["r2"] }, { rows: [from(["r1", "r2"], "AB.")] }, { rows: [...good.rows, from("", "C.")] }, { rows: [...good.rows, from("r1", "A2.")] }]) {
    assert.equal(matchReply({ action: "rewrite" }, ids, reply), null);
    assert.ok(matchReply(custom("x"), ids, reply));
  }
});

test("an answer is not used on rows that changed while the AI was working", () => {
  const sent = entries("Alpha.", "Bravo.");
  const land = (current: Entry<string>[]) => applyReply({ current, sent, reply: [from("r1", "A."), from("r2", "B.")], edit: { action: "improve" }, kind: objectiveKind, newId: () => "n" });
  assert.equal(land([{ id: "r1", row: "Alpha, mine." }, sent[1]]), null);
  assert.equal(land([sent[1]]), null);
  assert.deepEqual(land([sent[1], { id: "r7", row: "New." }, sent[0]])?.after.map((entry) => entry.row), ["A.", "New.", "B."]);
});

test("undo restores an untouched topic exactly, whatever the edit did", () => {
  const rows = entries("Alpha.", "", "Bravo.", "Charlie.");
  const replies: { rows: ReplyRow[]; removed?: string[] }[] = [
    { rows: [from("r1", "A."), from("r3", "B."), from("r4", "C.")] },
    { rows: [from(["r1", "r3"], "AB."), from("r4", "Charlie.")] },
    { rows: [from("r4", "Charlie."), from("r1", "A1."), from("r1", "A2.")], removed: ["r3"] },
    { rows: [from("", "New."), from("r3", "Bravo."), from("r1", "Alpha."), from("r4", "Charlie.")] },
    { rows: [], removed: ["r1", "r3", "r4"] },
  ];
  for (const reply of replies) {
    const done = run(objectiveKind, rows, custom("x"), reply);
    const undone = undoTopicEdit(done.after, done);
    assert.deepEqual(undone.entries, rows);
    assert.equal(undone.outcome, "all");
  }
});

test("undo keeps every sentence written since", () => {
  const rows = entries("Alpha.", "Bravo.", "Charlie.");
  const done = run(objectiveKind, rows, custom("Merge the first two objectives"), { rows: [from(["r1", "r2"], "Alpha and bravo."), from("r3", "C.")] });
  const mine = { id: "r3", row: "Charlie, mine." };
  const added = { id: "r9", row: "Added." };
  const some = undoTopicEdit([done.after[0], mine, added], done);
  assert.deepEqual(some, { entries: [rows[0], rows[1], mine, added], touched: ["r1", "r2"], outcome: "some" });
  // The merged row was changed, so its two sources do not come back beside it.
  const kept = undoTopicEdit([{ id: "r1", row: "Alpha and bravo, mine." }, done.after[1]], done);
  assert.deepEqual(kept.entries.map((entry) => entry.row), ["Alpha and bravo, mine.", "Charlie."]);
  assert.equal(undoTopicEdit([{ id: "r1", row: "x" }, mine], done).outcome, "none");
  // A row deleted since stays deleted.
  assert.deepEqual(undoTopicEdit([done.after[0]], done).entries.map((entry) => entry.row), ["Alpha.", "Bravo."]);
});
