import assert from "node:assert/strict";
import test from "node:test";
import type { AIContext, AIEdit, AIResponse } from "@/lib/ai/prompts";
import { objectiveKind, type Entry } from "@/lib/ai/topic-edit";
import { createTextReveal } from "@/lib/ai/text-reveal";
import type { GenerationRun } from "@/lib/ai/use-generation-streams";
import { holdOpenPolicy, usePolicyCraftScope } from "@/lib/policycraft-client-scope";
import { matchRows, topicRows } from "./row-ids";
import { createRowEditor, nextFreeRow, sentObjectives, streamKeys } from "./topic-rows";

type Reply = { rows?: unknown; removed?: unknown };

const setScope = (documentId?: string) => usePolicyCraftScope.getState().setScope({ userId: "7", role: "manager", organizationId: 23, organizationName: "Client A", ...(documentId ? { documentId } : {}) });
/** Opens a draft the way the builder does: the scope is empty while it loads. */
const openDraft = (documentId?: string) => { usePolicyCraftScope.getState().setScope(null); setScope(documentId); };

/** A step with faked AI answers, which the test releases one at a time. */
function step(topics: Record<string, string[]>, documentId: string | undefined = "draft-one") {
  openDraft(documentId);
  const rows = topicRows<string>({ read: (topic) => topics[topic] ?? null, write: (topic, next) => { topics[topic] = next; } });
  const live = new Map<string, AbortController>();
  const messages: { text: string; undo?: () => void }[] = [];
  const dismissed: number[] = [];
  const asked: { sent: { id: string; text: string }[]; answer: (reply: Reply) => void; fail: () => void }[] = [];
  const streams = {
    start: (key: string): GenerationRun => { const controller = new AbortController(); live.set(key, controller); return { reveal: createTextReveal(), signal: controller.signal }; },
    stop: (key: string) => live.get(key)?.abort(),
    end: (key: string) => { live.delete(key); },
  };
  const editRows = createRowEditor({
    streams,
    push: (text, _type, options) => { messages.push({ text, undo: options?.action?.onClick }); return messages.length; },
    dismiss: (id) => { dismissed.push(id); },
    ask: (context: AIContext, options) => new Promise<AIResponse>((resolve, reject) => {
      options?.signal?.addEventListener("abort", () => resolve({ source: "claude" } as AIResponse));
      asked.push({ sent: context.existingContent as { id: string; text: string }[], answer: (reply) => resolve(reply as AIResponse), fail: () => reject(new Error("no")) });
    }),
  });
  const edit = (topic: string, action: AIEdit, only?: string) => editRows<string>({ rows, kind: objectiveKind, noun: "objective", topic, only, edit: action, panel: "p", request: (sent) => ({ type: "qualitative", existingContent: sentObjectives(sent) }) as AIContext });
  const ids = (topic: string) => rows.read(topic)!.map((entry) => entry.id);
  return { topics, rows, streams, live, messages, dismissed, asked, edit, ids, last: () => messages.at(-1)! };
}
const improve: AIEdit = { action: "improve" };
const custom = (instruction: string): AIEdit => ({ action: "custom", instruction });

test("undo of a merge while another row is being improved puts every sentence back once", async () => {
  const app = step({ Energy: ["Alpha one.", "Bravo two.", "Charlie three."] });
  const [a, b, c] = app.ids("Energy");
  const merge = app.edit("Energy", custom("Merge the first two objectives"));
  app.asked[0].answer({ rows: [{ from: [a, b], text: "Alpha and bravo." }, { from: [c], text: "Charlie three." }] });
  await merge;
  assert.deepEqual(app.topics.Energy, ["Alpha and bravo.", "Charlie three."]);
  const { undo } = app.last();

  const running = app.edit("Energy", improve, c);
  undo!();
  assert.deepEqual(app.topics.Energy, ["Alpha one.", "Bravo two.", "Charlie three."]);
  app.asked[1].answer({ rows: [{ from: [c], text: "All three Charlies." }] });
  await running;
  assert.deepEqual(app.topics.Energy, ["Alpha one.", "Bravo two.", "All three Charlies."]);
});

test("undo stops a row edit that started from the text it takes away", async () => {
  const app = step({ Energy: ["Alpha.", "Bravo."] });
  const [a, b] = app.ids("Energy");
  const all = app.edit("Energy", improve);
  app.asked[0].answer({ rows: [{ from: [a], text: "Alpha better." }, { from: [b], text: "Bravo better." }] });
  await all;
  const { undo } = app.last();
  const running = app.edit("Energy", improve, b);
  undo!();
  await running;
  assert.equal(app.live.size, 0);
  assert.deepEqual(app.topics.Energy, ["Alpha.", "Bravo."]);
});

test("a result lands on its own row after other rows were removed, and a removed row stays removed", async () => {
  const app = step({ Energy: ["Alpha.", "Bravo.", "Charlie."] });
  const [a, b, c] = app.ids("Energy");
  const running = app.edit("Energy", improve, b);
  app.rows.remove("Energy", a);
  app.asked[0].answer({ rows: [{ from: [b], text: "Bravo better." }] });
  await running;
  assert.deepEqual(app.topics.Energy, ["Bravo better.", "Charlie."]);

  const before = app.messages.length;
  const gone = app.edit("Energy", improve, c);
  app.streams.stop(streamKeys.row(c));
  app.rows.remove("Energy", c);
  await gone;
  assert.deepEqual(app.topics.Energy, ["Bravo better."]);
  assert.equal(app.messages.length, before, "deleting the row needs no message");
});

test("two topics can be edited at once", async () => {
  const app = step({ Energy: ["Alpha."], Water: ["Whisky."] });
  const [energy, water] = [app.edit("Energy", improve), app.edit("Water", improve)];
  app.asked[1].answer({ rows: [{ from: app.ids("Water"), text: "Whisky better." }] });
  await water;
  assert.deepEqual(app.topics, { Energy: ["Alpha."], Water: ["Whisky better."] });
  app.asked[0].answer({ rows: [{ from: app.ids("Energy"), text: "Alpha better." }] });
  await energy;
  assert.deepEqual(app.topics, { Energy: ["Alpha better."], Water: ["Whisky better."] });
  app.messages[0].undo!();
  assert.deepEqual(app.topics, { Energy: ["Alpha better."], Water: ["Whisky."] });
});

test("renaming a topic while a request runs, or before undo, changes nothing", async () => {
  const app = step({ Energy: ["Alpha."] });
  const ids = app.ids("Energy");
  const running = app.edit("Energy", improve);
  app.topics.Power = app.topics.Energy;
  delete app.topics.Energy;
  app.asked[0].answer({ rows: [{ from: ids, text: "Alpha better." }] });
  await running;
  assert.deepEqual(app.topics, { Power: ["Alpha."] });
  assert.match(app.last().text, /changed while the AI was working, so its edit was not used/);

  const next = app.edit("Power", improve);
  app.asked[1].answer({ rows: [{ from: app.ids("Power"), text: "Alpha better." }] });
  await next;
  const { undo } = app.last();
  Object.assign(app.topics, { Grid: app.topics.Power });
  delete (app.topics as Record<string, string[]>).Power;
  undo!();
  assert.deepEqual(app.topics, { Grid: ["Alpha better."] });
  assert.match(app.last().text, /renamed or removed/);
});

test("leaving the step, a failed request and an answer without ids leave the text alone", async () => {
  const app = step({ Energy: ["Alpha.", ""] });
  const left = app.edit("Energy", improve);
  app.streams.stop(streamKeys.edit("Energy"));
  await left;
  assert.equal(app.last().text, "AI edit stopped. The objective was left unchanged.");
  const failed = app.edit("Energy", improve);
  app.asked[1].fail();
  await failed;
  assert.match(app.last().text, /failed/);
  const wrong = app.edit("Energy", custom("Split it"));
  assert.equal(app.asked[2].sent.length, 1, "the empty row is not sent");
  app.asked[2].answer({ rows: [{ text: "One." }, { text: "Two." }] });
  await wrong;
  assert.match(app.last().text, /nothing was changed/);
  assert.deepEqual(app.topics.Energy, ["Alpha.", ""]);
  assert.equal(app.live.size, 0);
});

test("text typed while the AI was working is kept", async () => {
  const app = step({ Energy: ["Alpha."] });
  const [a] = app.ids("Energy");
  const running = app.edit("Energy", improve);
  app.rows.update("Energy", a, () => "Alpha, mine.");
  app.asked[0].answer({ rows: [{ from: [a], text: "Alpha better." }] });
  await running;
  assert.deepEqual(app.topics.Energy, ["Alpha, mine."]);
});

test("rows keep their ids when others are typed in, added or removed, here or elsewhere", () => {
  const app = step({ Energy: ["Alpha.", "Bravo.", "Charlie."] });
  const [a, b, c] = app.ids("Energy");
  app.rows.update("Energy", b, () => "Bravo typed.");
  app.rows.remove("Energy", a);
  assert.deepEqual(app.ids("Energy"), [b, c]);
  // Two equal rows are still told apart.
  const [d] = app.rows.add("Energy", ["Charlie."])!;
  app.rows.remove("Energy", c);
  assert.deepEqual(app.ids("Energy"), [b, d]);
  // An import adds a row in front and rewords one.
  app.topics.Energy = ["Zulu.", "Bravo typed.", "Charlie, reworded."];
  const [z, ...rest] = app.ids("Energy");
  assert.deepEqual(rest, [b, d]);
  assert.ok(![a, b, c, d].includes(z));
  assert.equal(new Set(matchRows([], ["x", "x"]).map((entry) => entry.id)).size, 2);
});

test("Enter passes over rows the AI is writing", () => {
  const entries: Entry<string>[] = ["r1", "r2", "r3"].map((id) => ({ id, row: id }));
  assert.equal(nextFreeRow(entries, "r1", () => false), "r2");
  assert.equal(nextFreeRow(entries, "r1", (id) => id === "r2"), "r3");
  assert.equal(nextFreeRow(entries, "r2", (id) => id === "r3"), undefined);
});

/** Removes the last row of draft one, and returns its Undo. */
async function removeLast(app: ReturnType<typeof step>) {
  const ids = app.ids("Energy");
  const running = app.edit("Energy", custom("Remove number 3"));
  app.asked.at(-1)!.answer({ rows: ids.slice(0, 2).map((id, index) => ({ from: [id], text: app.topics.Energy[index] })), removed: [ids[2]] });
  await running;
  assert.equal(app.topics.Energy.length, 2);
  return app.last().undo!;
}
const three = () => ["Alpha.", "Bravo.", "Charlie."];

test("undo does nothing to another draft of the same organisation, with or without an id", async () => {
  for (const [first, second] of [["draft-one", "draft-two"], [undefined, "draft-two"], ["draft-one", undefined], [undefined, undefined]]) {
    const app = step({ Energy: three() }, first);
    if (!first) openDraft();
    const undo = await removeLast(app);
    // Draft two has the very rows that the edit left in draft one.
    openDraft(second);
    const two = [...app.topics.Energy];
    undo();
    assert.deepEqual(app.topics.Energy, two, `${first} to ${second}`);
    assert.match(app.last().text, /another policy/);
    assert.deepEqual(app.dismissed, [1], "the message went when its draft closed");
  }
});

test("undo works in a new draft that has just received its first id, and not while a draft loads", async () => {
  const app = step({ Energy: three() });
  openDraft();
  const undo = await removeLast(app);
  setScope("draft-new");
  // The address changes too, and the builder loads the same draft again.
  usePolicyCraftScope.getState().setScope(null);
  undo();
  assert.equal(app.topics.Energy.length, 2);
  setScope("draft-new");
  assert.deepEqual(app.dismissed, []);
  undo();
  assert.deepEqual(app.topics.Energy, three());
});

test("the Undo message goes when the builder is left", async () => {
  const app = step({ Energy: three() });
  const undo = await removeLast(app);
  // React may run the builder's effect again without leaving it.
  const leave = holdOpenPolicy();
  leave();
  const leaveAgain = holdOpenPolicy();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(app.dismissed, []);
  leaveAgain();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(app.dismissed, [1]);
  undo();
  assert.equal(app.topics.Energy.length, 2);
});

test("an edit that finishes, fails or is stopped after another draft was opened does nothing there", async () => {
  for (const end of ["answer", "fail", "stop"] as const) {
    const app = step({ Energy: three() });
    const ids = app.ids("Energy");
    const running = app.edit("Energy", improve);
    openDraft("draft-two");
    if (end === "answer") app.asked[0].answer({ rows: ids.map((id, index) => ({ from: [id], text: `${three()[index]} Better.` })) });
    else if (end === "fail") app.asked[0].fail();
    else app.streams.stop(streamKeys.edit("Energy"));
    await running;
    assert.deepEqual(app.topics.Energy, three());
    assert.deepEqual(app.messages, []);
    // The same words in another draft are other rows.
    assert.ok(app.ids("Energy").every((id) => !ids.includes(id)));
  }
});
