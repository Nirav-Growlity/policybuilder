import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { makeSamplePolicy } from "@/lib/store";
import type { CoverComposition } from "@/lib/types";
import type { CoverDoc } from "../cover-editor-state";
import { createCommands } from "./commands";
import { standardDoc } from "./documents";
import { createCoverEditor, currentComposition } from "./editor-store";
import { mapLayers } from "./layers";
import { keepStored } from "./storing";

const policy = makeSamplePolicy();
const TITLE = "cover-policy-title";

function open(context: TestContext) {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const editor = createCoverEditor({ doc: standardDoc(policy), policy });
  const written: CoverDoc[] = [];
  const { flush, stop } = keepStored(editor, (doc) => written.push(doc));
  context.after(stop);
  const words = (composition: CoverComposition | undefined) => {
    const layer = composition?.elements.find((element) => element.id === TITLE);
    return layer?.type === "text" ? layer.content.kind === "literal" ? layer.content.text : `linked:${layer.content.binding}` : undefined;
  };
  return {
    editor, written, flush,
    type: (text: string) => editor.showLive(mapLayers(currentComposition(editor.get()), [TITLE], (element) => element.type === "text" ? { ...element, content: { kind: "literal", text } } : element)),
    stored: () => words(written.at(-1)?.composition),
    steps: () => editor.get().history.past.length,
    wait: (ms: number) => context.mock.timers.tick(ms),
  };
}

test("typing is stored after a pause, without a step and without ending", (context) => {
  const { editor, type, stored, written, steps, wait } = open(context);
  editor.startEditing(TITLE);
  type("Half");
  wait(400);
  type("Half a sentence");
  wait(599);
  assert.equal(written.length, 0);
  wait(1);
  assert.equal(stored(), "Half a sentence");
  assert.equal(steps(), 0);
  assert.equal(editor.get().editing?.id, TITLE);
  type("Half a sentence more");
  editor.finishEditing(true);
  assert.equal(stored(), "Half a sentence more");
  assert.equal(steps(), 1);
  editor.undo();
  assert.equal(stored(), "linked:policyTitle");
  assert.equal(steps(), 0);
});

test("typing without a pause is stored every two seconds", (context) => {
  const { editor, type, written, wait } = open(context);
  editor.startEditing(TITLE);
  for (let time = 0; time < 5000; time += 100) {
    type(`Words ${time}`);
    wait(100);
  }
  assert.equal(written.length, 2);
});

test("Escape puts the old text back in the stored cover too", (context) => {
  const { editor, type, stored, written, steps, wait } = open(context);
  editor.startEditing(TITLE);
  type("Not this");
  wait(600);
  assert.equal(stored(), "Not this");
  editor.finishEditing(false);
  assert.equal(stored(), "linked:policyTitle");
  assert.equal(written.at(-1), editor.get().history.present);
  assert.equal(steps(), 0);
  wait(5000);
  assert.equal(written.length, 2);
});

test("Escape before the pause stores nothing", (context) => {
  const { editor, type, written, wait } = open(context);
  editor.startEditing(TITLE);
  type("Not this");
  editor.finishEditing(false);
  wait(5000);
  assert.equal(written.length, 0);
});

test("leaving stores the last words at once and typing goes on", (context) => {
  const { editor, type, stored, flush, written } = open(context);
  editor.startEditing(TITLE);
  type("Last words");
  flush();
  assert.equal(stored(), "Last words");
  assert.equal(editor.get().editing?.id, TITLE);
  editor.finishEditing(true);
  assert.equal(written.length, 1, "the same cover was stored twice");
});

test("text cleared to type it again does not store an empty layer", (context) => {
  const { editor, type, written, stored, wait } = open(context);
  editor.startEditing(TITLE);
  type("");
  wait(3000);
  assert.equal(written.length, 0);
  type("New title");
  wait(600);
  assert.equal(stored(), "New title");
});

test("a slider that keeps moving is stored along the way and stays one step", (context) => {
  const { editor, written, steps, wait } = open(context);
  for (let index = 1; index <= 30; index += 1) {
    editor.adjust("opacity", (current) => mapLayers(current, [TITLE], (element) => ({ ...element, opacity: 1 - index / 100 })));
    wait(100);
  }
  assert.equal(written.length, 1);
  wait(300);
  assert.equal(steps(), 1);
  assert.equal(written.at(-1)?.composition.elements.find((element) => element.id === TITLE)?.opacity, 0.7);
});

test("every finished step is stored at once", (context) => {
  const { editor, written } = open(context);
  createCommands(editor, () => "one").addShape("rectangle");
  assert.equal(written.length, 1);
  assert.equal(written[0], editor.get().history.present);
});
