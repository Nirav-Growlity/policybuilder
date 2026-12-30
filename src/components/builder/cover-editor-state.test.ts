import assert from "node:assert/strict";
import test from "node:test";
import { toAuthoredCover } from "@/lib/authored-cover";
import { makeSamplePolicy, stepToKeep, useBuilder } from "@/lib/store";
import type { CoverComposition } from "@/lib/types";
import { arrivingAICover, chosenFields, commitDoc, coverFields, createCoverWriter, HISTORY_LIMIT, mayGenerateCoverAutomatically, redoDoc, sameDoc, settledComposition, startHistory, undoDoc, type CoverDoc, type CoverSnapshot } from "./cover-editor-state";
import { coverSaveStatus, type Storing } from "./save-status";

const policy = makeSamplePolicy();
const composition = toAuthoredCover(policy);
const moved = (x: number): CoverComposition => ({ ...composition, elements: composition.elements.map((element, index) => index === 0 ? { ...element, x } : element) });
const doc = (x: number): CoverDoc => ({ slot: "manual", standard: false, composition: moved(x) });
const untouched: CoverSnapshot = { coverComposition: undefined, aiCoverComposition: undefined, activeCoverVariant: undefined, coverChosen: undefined };

test("a step that changes nothing is not a step", () => {
  const history = startHistory(doc(20));
  assert.equal(commitDoc(history, doc(20)), history);
});

test("undo and redo walk the same steps, and a new step ends the redo", () => {
  let history = commitDoc(commitDoc(startHistory(doc(1)), doc(2)), doc(3));
  history = undoDoc(undoDoc(history));
  assert.equal(history.present.composition.elements[0].x, 1);
  assert.equal(undoDoc(history), history);
  history = redoDoc(history);
  assert.equal(history.present.composition.elements[0].x, 2);
  assert.equal(commitDoc(history, doc(9)).future.length, 0);
});

test("history stops growing at its limit", () => {
  let history = startHistory(doc(0));
  for (let x = 1; x <= HISTORY_LIMIT + 20; x += 1) history = commitDoc(history, doc(x / 2));
  assert.equal(history.past.length, HISTORY_LIMIT);
});

test("a settled cover is authored and equal to itself", () => {
  const settled = settledComposition({ ...moved(12.3456789), authored: undefined });
  assert.equal(settled.authored, true);
  assert.ok(sameDoc({ ...doc(0), composition: settled }, { ...doc(0), composition: settledComposition(settled) }));
});

const ai = (x: number): CoverDoc => ({ ...doc(x), slot: "ai" });
/** A policy's covers, written the way the store does. */
function covers(start: Partial<CoverSnapshot>) {
  const writer = createCoverWriter();
  let current: CoverSnapshot = { ...untouched, ...start };
  return { writer, now: () => current, arrive: (change: Partial<CoverSnapshot>) => { current = { ...current, ...change }; }, write: (fields: Partial<CoverSnapshot>) => { current = { ...current, ...writer.write(current, fields) }; } };
}

test("work in progress is stored without making it the chosen cover", () => {
  const { write, now } = covers({});
  write(coverFields(doc(20)));
  assert.equal(now().coverComposition?.elements[0].x, 20);
  assert.equal(now().activeCoverVariant, undefined);
  assert.equal(now().coverChosen, undefined);
});

test("an AI cover that arrives while the standard one is edited survives every write", () => {
  const { writer, write, arrive, now } = covers({ activeCoverVariant: "manual" });
  write(coverFields(doc(20)));
  arrive({ aiCoverComposition: composition });
  write(coverFields(doc(21)));
  assert.equal(now().aiCoverComposition, composition, "a nudge");
  write({ ...coverFields(doc(21)), ...chosenFields(doc(21)) });
  writer.keep();
  assert.deepEqual([now().aiCoverComposition, now().activeCoverVariant, now().coverChosen], [composition, "manual", true], "Save and done");
  write(coverFields(doc(22)));
  write({});
  assert.equal(now().aiCoverComposition, composition, "Discard");
  assert.equal(now().coverComposition?.elements[0].x, 21);
});

test("the standard cover that changes while the AI cover is edited survives every write", () => {
  const { write, arrive, now } = covers({ aiCoverComposition: composition, activeCoverVariant: "ai" });
  write(coverFields(ai(20)));
  arrive({ coverComposition: moved(7) });
  write(coverFields(ai(21)));
  assert.equal(now().coverComposition?.elements[0].x, 7);
  write({});
  assert.equal(now().coverComposition?.elements[0].x, 7);
  assert.equal(now().aiCoverComposition, composition);
});

test("the template cover replaces one's own, and undoing that brings it back", () => {
  const { write, now } = covers({ coverComposition: composition, aiCoverComposition: moved(3), activeCoverVariant: "ai" });
  write(coverFields({ ...doc(20), standard: true }));
  assert.deepEqual([now().coverComposition, now().activeCoverVariant], [undefined, "manual"]);
  write(coverFields(ai(4)));
  assert.deepEqual([now().coverComposition, now().activeCoverVariant, now().aiCoverComposition?.elements[0].x], [composition, "ai", 4]);
});

test("automatic AI covers stay away from a cover of one's own, and once the editor was open", () => {
  const first = { coverEditorOpened: false };
  assert.equal(mayGenerateCoverAutomatically({ policy, ...first }), true);
  assert.equal(mayGenerateCoverAutomatically({ policy: { ...policy, coverChosen: true }, ...first }), false);
  assert.equal(mayGenerateCoverAutomatically({ policy: { ...policy, coverComposition: composition }, ...first }), false);
  assert.equal(mayGenerateCoverAutomatically({ policy, coverEditorOpened: true }), false);
});

test("opening and closing the editor is remembered until another policy is open", () => {
  const { requestCoverEdit, clearCoverEditorRequest, setPolicy } = useBuilder.getState();
  setPolicy(policy);
  assert.equal(mayGenerateCoverAutomatically(useBuilder.getState()), true);
  requestCoverEdit("manual");
  clearCoverEditorRequest();
  assert.equal(mayGenerateCoverAutomatically(useBuilder.getState()), false);
  setPolicy(policy);
  assert.equal(mayGenerateCoverAutomatically(useBuilder.getState()), true);
});

test("an edit begun in Design ends in Design, over the step it was open over", () => {
  const { requestCoverEdit, requestCoverEditFromDesign, clearCoverEditorRequest, setStep, setPolicy } = useBuilder.getState();
  const now = () => { const { step, coverEditorRequest, backInDesign } = useBuilder.getState(); return { step, editing: coverEditorRequest !== null, backInDesign }; };
  setPolicy(policy);
  setStep("quantitative");
  const { backInDesign: before } = now();
  requestCoverEditFromDesign("ai");
  assert.deepEqual(now(), { step: "export", editing: true, backInDesign: before });
  assert.equal(stepToKeep(useBuilder.getState()), "quantitative", "a reload would open Review, which may make an AI cover");
  const id = useBuilder.getState().coverEditorRequest!.requestId;
  clearCoverEditorRequest();
  assert.deepEqual(now(), { step: "quantitative", editing: false, backInDesign: id });

  // Begun in Review it ends in Review.
  setStep("export");
  requestCoverEdit("ai");
  assert.equal(stepToKeep(useBuilder.getState()), "export");
  clearCoverEditorRequest();
  assert.deepEqual(now(), { step: "export", editing: false, backInDesign: id });

  // Another step or another policy opened meanwhile stays open.
  requestCoverEditFromDesign("manual");
  setStep("focus");
  clearCoverEditorRequest();
  assert.deepEqual(now(), { step: "focus", editing: false, backInDesign: id });
  requestCoverEditFromDesign("manual");
  setPolicy(policy);
  clearCoverEditorRequest();
  assert.equal(now().backInDesign, id);
});

test("the editor only says Saved once the document is", () => {
  const status = (storing: Storing, header: string | null, more = {}) => coverSaveStatus({ changed: false, saved: true, storing, header, ...more });
  assert.equal(status("now", "Saved"), "Saving…");
  assert.equal(status("done", "Saved"), "Saved");
  assert.equal(status("failed", "Saving…"), "Not saved");
  assert.equal(status("failed", "Offline"), "Not saved");
  assert.equal(status("failed", "Conflict"), "Not saved");
  assert.equal(status("done", "Offline"), "Not saved");
  assert.equal(status("failed", "Saved"), "Saved", "a later try worked");
  assert.equal(status("now", "Saved", { changed: true }), "Edited");
  assert.equal(status("done", "Saved", { saved: false }), "");
});

test("an AI cover that arrives late is kept but does not take over", () => {
  assert.equal(arrivingAICover({ policy, coverEditorRequest: null }, composition).activeCoverVariant, "ai");
  assert.deepEqual(arrivingAICover({ policy: { ...policy, coverChosen: true }, coverEditorRequest: null }, composition), { aiCoverComposition: composition });
  assert.deepEqual(arrivingAICover({ policy, coverEditorRequest: { variant: "manual" } }, composition), { aiCoverComposition: composition });
  assert.deepEqual(arrivingAICover({ policy, coverEditorRequest: { variant: "ai" } }, composition), {});
});
