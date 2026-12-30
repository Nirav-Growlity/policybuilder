import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { usePolicyCraftScope } from "../policycraft-client-scope";
import { initialPolicy, makeSamplePolicy, useBuilder } from "../store";
import { calculatePolicyProgress } from "../policycraft-progress";
import type { Policy } from "../types";
import { hasDefaultRoles, hasWrittenContent, policySectionItems, sectionRequest, sectionsWithoutArea, writtenSection } from "./policy-sections";
import { AIRequestError } from "./client";
import {
  FATAL_FAILURES, blockPolicyWriting, claimPolicySection, resetPolicyWriter, retryPolicyCover, sectionsToWrite, stopPolicySection, stopPolicyWriting,
  takeWriteWhenOpened, usePolicyWriter, writePolicySections, writeWhenOpened,
} from "./policy-writer";
import type { AIContext } from "./prompts";

type Call = { context: AIContext; id: string; answer: (result?: unknown) => void; fail: (status: number) => void; disconnect: () => void; cut: () => void; aborted: boolean };

const AREAS = ["Energy", "Water"];
const realFetch = globalThis.fetch;
let calls: Call[] = [];
let notes: string[] = [];
const notify = (message: string) => { notes.push(message); };
const settle = () => new Promise((resolve) => setTimeout(resolve, 15));
const policy = () => useBuilder.getState().policy;
const edit = (patch: Partial<Policy>) => useBuilder.getState().updatePolicy(() => patch);
const statuses = () => usePolicyWriter.getState().statuses;
const call = (id: string) => calls.findLast((entry) => entry.id === id)!;
const scope = (documentId: string) => usePolicyCraftScope.getState().setScope({ userId: "9", role: "manager", organizationId: 11, organizationName: "Northstar", documentId, readOnly: false });

function resultFor(context: AIContext) {
  const area = context.type === "quantitative" ? context.policy.quantitative[context.areaIndex!]?.area : context.policy.focusAreas[context.areaIndex ?? 0];
  switch (context.type) {
    case "qualitative": return { objectives: [`We improve ${area}.`, `We review ${area}.`] };
    case "quantitative": return { targets: [{ target: `Improve ${area} by 10% by FY 2029-30 from the FY 2024-25 baseline.`, baseline: "FY 2024-25", deadline: "FY 2029-30", reportingFrequency: "Target period" }] };
    case "sdg": return { sdgs: [13, 7] };
    case "responsibilities": return { responsibilities: [{ role: "Plant manager", duty: "Runs the program." }] };
    default: return { text: `AI ${context.type}.` };
  }
}

beforeEach(() => {
  calls = [];
  notes = [];
  globalThis.fetch = ((_url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => {
    const context = JSON.parse(String(init.body)) as AIContext;
    const area = context.type === "quantitative" ? context.policy.quantitative[context.areaIndex!]?.area : context.type === "qualitative" ? context.policy.focusAreas[context.areaIndex!] : undefined;
    const entry: Call = {
      context, id: area === undefined ? context.type : `${context.type}:${area}`, aborted: false,
      answer: (result = resultFor(context)) => resolve(new Response(`${JSON.stringify({ delta: JSON.stringify(result) })}\n${JSON.stringify({ done: true, result })}\n`, { headers: { "content-type": "application/x-ndjson" } })),
      fail: (status) => resolve(new Response(JSON.stringify({ error: `Failed with ${status}.` }), { status, headers: { "content-type": "application/json" } })),
      disconnect: () => reject(new TypeError("Failed to fetch")),
      cut: () => resolve(new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode(`${JSON.stringify({ delta: '{"text":"Hal' })}\n`));
          setTimeout(() => stream.error(new TypeError("network error")), 2);
        },
      }), { headers: { "content-type": "application/x-ndjson" } })),
    };
    init.signal?.addEventListener("abort", () => { entry.aborted = true; reject(new DOMException("Aborted", "AbortError")); });
    calls.push(entry);
  })) as typeof fetch;
  scope("draft-one");
  useBuilder.getState().setPolicy({ ...initialPolicy("environmental"), focusAreas: AREAS, focusAreaSelection: undefined });
});

afterEach(() => {
  resetPolicyWriter();
  usePolicyWriter.setState({ claimed: [] });
  globalThis.fetch = realFetch;
});

/** Answers whatever is asked until nothing is left. */
async function answerAll(answer: (entry: Call) => void = (entry) => entry.answer()) {
  const done = new Set<Call>();
  for (let round = 0; round < 30; round += 1) {
    await settle();
    const open = calls.filter((entry) => !done.has(entry) && !entry.aborted);
    if (!open.length) return;
    for (const entry of open) { done.add(entry); answer(entry); }
  }
}

test("Create writes every empty section once, with the targets of the right focus area", async () => {
  edit({ responsibilities: [] });
  writePolicySections(notify);
  await settle();
  assert.equal(calls.length, 4, "four at a time");
  assert.deepEqual(calls.map((entry) => entry.id), ["preface", "declaration", "scope", "qualitative:Energy"]);
  await answerAll();
  assert.deepEqual(calls.map((entry) => entry.id).sort(), policySectionItems(policy()).map((item) => item.id).sort());
  const written = policy();
  assert.deepEqual(written.declaration, { preface: "AI preface.", declaration: "AI declaration.", scope: "AI scope." });
  assert.deepEqual(written.qualitative, { Energy: ["We improve Energy.", "We review Energy."], Water: ["We improve Water.", "We review Water."] });
  assert.deepEqual(written.quantitative.map(({ area, targets }) => [area, targets.map((row) => row.target)]), AREAS.map((area) => [area, [`Improve ${area} by 10% by FY 2029-30 from the FY 2024-25 baseline.`]]));
  assert.deepEqual(written.sdgs, [7, 13]);
  assert.deepEqual(written.responsibilities.map((entry) => entry.role), ["Plant manager"]);
  assert.equal(written.monitoring, "AI monitoring.");
  assert.equal(written.reviewMechanism, "AI review.");
  assert.deepEqual(statuses(), {});
  assert.deepEqual(notes, []);
  assert.equal(sectionsToWrite(policy(), usePolicyWriter.getState()).length, 0);
});

test("definitions are written only when that section is on and empty, and hidden sections never", async () => {
  const sections = policy().sections!.map((section) => section.kind === "scope" ? { ...section, enabled: false } : section);
  edit({ sections: [...sections, { id: "standard-definitions", kind: "definitions", title: "Terms we use", enabled: true }] });
  writePolicySections(notify, {});
  await answerAll();
  assert.ok(calls.some((entry) => entry.id === "definitions"));
  assert.ok(!calls.some((entry) => entry.id === "scope"));
  assert.deepEqual(policy().definitions, { title: "Terms we use", content: "AI definitions." });
});

test("roles are written when there are none, and still count as unwritten after a failure or after leaving", async () => {
  writePolicySections(notify);
  await answerAll();
  assert.ok(!calls.some((entry) => entry.id === "responsibilities"), "an old draft keeps its roles");
  assert.ok(hasDefaultRoles(policy()));

  edit({ responsibilities: [] });
  writePolicySections(notify);
  await settle();
  assert.deepEqual(call("responsibilities").context.existingContent, []);
  call("responsibilities").fail(502);
  await settle();
  call("responsibilities").fail(502);
  await settle();
  assert.equal(statuses().responsibilities, "failed");
  const left = () => sectionsToWrite(policy(), usePolicyWriter.getState()).map((item) => item.id);
  assert.deepEqual(left(), ["responsibilities"]);
  resetPolicyWriter();
  assert.deepEqual(left(), ["responsibilities"], "leaving or reloading changes nothing about that");
  assert.equal(calculatePolicyProgress(policy()).sections.find((section) => section.kind === "responsibilities")!.filled, false);

  writePolicySections(notify, { ids: ["responsibilities"] });
  await answerAll();
  assert.deepEqual(policy().responsibilities.map((entry) => entry.role), ["Plant manager"]);
});

test("a role added by hand is kept: unfinished beside the AI's roles, finished instead of them", async () => {
  edit({ responsibilities: [] });
  writePolicySections(notify);
  await settle();
  assert.equal(statuses().responsibilities, "queued");
  edit({ responsibilities: [{ role: "New role", duty: "" }] });
  assert.equal(statuses().responsibilities, "queued", "Add role does not take the section out");
  assert.ok(sectionsToWrite(policy(), { statuses: {}, claimed: [] }).some((item) => item.id === "responsibilities"), "and does not count as written");
  await answerAll();
  assert.deepEqual(policy().responsibilities, [{ role: "New role", duty: "" }, { role: "Plant manager", duty: "Runs the program." }]);

  edit({ responsibilities: [] });
  writePolicySections(notify);
  await settle();
  assert.equal(statuses().responsibilities, "writing");
  edit({ responsibilities: [{ role: "Owner", duty: "Signs." }] });
  assert.match(notes[0], /what you entered was kept/);
  await answerAll();
  assert.deepEqual(policy().responsibilities, [{ role: "Owner", duty: "Signs." }]);
});

test("without a focus area, objectives and targets wait instead of passing for written", async () => {
  assert.deepEqual(sectionsWithoutArea(policy()), []);
  edit({ focusAreas: [] });
  assert.deepEqual(sectionsWithoutArea(policy()).map(({ id, step }) => [id, step]), [["qualitative", "focus"], ["quantitative", "focus"]]);
});

test("typing in a queued section takes it out; typing in one being written keeps the user's words", async () => {
  writePolicySections(notify);
  await settle();
  assert.equal(statuses().monitoring, "queued");
  edit({ monitoring: "M" });
  assert.equal(statuses().monitoring, undefined);
  edit({ declaration: { ...policy().declaration, scope: "My own scope" } });
  assert.equal(call("scope").aborted, true);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^Scope: what you entered was kept/);
  await answerAll();
  assert.equal(policy().monitoring, "M");
  assert.equal(policy().declaration.scope, "My own scope");
  assert.ok(!calls.some((entry) => entry.id === "monitoring"));
  assert.equal(policy().declaration.preface, "AI preface.");
});

test("a section's own button takes it out of the queue, and Write all skips it", async () => {
  writePolicySections(notify);
  await settle();
  const release = claimPolicySection("quantitative:Water");
  assert.equal(statuses()["quantitative:Water"], undefined);
  writePolicySections(notify);
  writePolicySections(notify, { ids: ["quantitative:Water"] });
  assert.equal(statuses()["quantitative:Water"], undefined);
  await answerAll();
  assert.ok(!calls.some((entry) => entry.id === "quantitative:Water"));
  release();
  writePolicySections(notify);
  await answerAll();
  assert.equal(calls.filter((entry) => entry.id === "quantitative:Water").length, 1);
});

test("one failing section is retried once and does not stop the others", async () => {
  writePolicySections(notify);
  await answerAll((entry) => { if (entry.id === "scope") entry.fail(502); else entry.answer(); });
  assert.equal(calls.filter((entry) => entry.id === "scope").length, 2);
  assert.deepEqual(statuses(), { scope: "failed" });
  assert.deepEqual(notes, []);
  assert.equal(policy().reviewMechanism, "AI review.");
  writePolicySections(notify);
  await answerAll();
  assert.equal(policy().declaration.scope, "AI scope.");
  assert.deepEqual(statuses(), {});
});

test("an answer without anything for the section counts as a failure", async () => {
  writePolicySections(notify, { ids: ["sdg", "scope"] });
  await answerAll((entry) => entry.answer(entry.id === "sdg" ? { sdgs: [99] } : { text: "  " }));
  assert.deepEqual(statuses(), { sdg: "failed", scope: "failed" });
});

for (const [name, status, fail, says] of [
  ["a missing key", 503, (entry: Call) => entry.fail(503), /not available yet/],
  ["a lost connection", 0, (entry: Call) => entry.disconnect(), /internet connection/],
  ["an ended session", 401, (entry: Call) => entry.fail(401), /signed out.*not being saved.*Sign in/],
  ["lost access", 403, (entry: Call) => entry.fail(403), /no longer have access.*administrator/],
] as const) {
  test(`${name} stops everything with one message that says so`, async () => {
    writePolicySections(notify);
    await answerAll(fail);
    assert.equal(calls.length, 4, "nothing else is asked");
    assert.deepEqual(notes, [FATAL_FAILURES[status]]);
    assert.match(notes[0], says);
    assert.ok(Object.values(statuses()).every((entry) => entry === "failed"));
    assert.equal(sectionsToWrite(policy(), usePolicyWriter.getState()).length, policySectionItems(policy()).length - 1, "all of them can be started again at once");
  });
}

test("an answer that is cut halfway is tried again and does not stop the others", async () => {
  writePolicySections(notify);
  let cuts = 0;
  await answerAll((entry) => { if (entry.id === "scope" && (cuts += 1) === 1) entry.cut(); else entry.answer(); });
  assert.equal(calls.filter((entry) => entry.id === "scope").length, 2);
  assert.equal(policy().declaration.scope, "AI scope.");
  assert.deepEqual(notes, []);
  assert.deepEqual(statuses(), {});
});

test("a save conflict stops the writing until it is over", async () => {
  writePolicySections(notify);
  await settle();
  blockPolicyWriting("Reload first.");
  assert.deepEqual(statuses(), {});
  assert.ok(calls.every((entry) => entry.aborted));
  writePolicySections(notify);
  await settle();
  assert.equal(calls.length, 4);
  assert.deepEqual(notes, ["Reload first."]);
  blockPolicyWriting(null);
  writePolicySections(notify);
  await answerAll();
  assert.equal(policy().declaration.scope, "AI scope.");
});

test("Stop keeps what is written and nothing half finished", async () => {
  writePolicySections(notify);
  await settle();
  call("preface").answer();
  await settle();
  stopPolicySection("scope");
  assert.equal(statuses().scope, undefined);
  stopPolicyWriting();
  await settle();
  assert.deepEqual(statuses(), {});
  assert.deepEqual(policy().declaration, { preface: "AI preface.", declaration: "", scope: "" });
  assert.deepEqual(usePolicyWriter.getState().reveals, {});
  const asked = calls.length;
  await settle();
  assert.equal(calls.length, asked, "nothing starts by itself");
});

test("a focus area renamed or removed, or a section switched off, drops the answer", async () => {
  edit({ declaration: { preface: "P", declaration: "D", scope: "S" } });
  writePolicySections(notify);
  await settle();
  assert.deepEqual(calls.map((entry) => entry.id), ["qualitative:Energy", "qualitative:Water", "quantitative:Energy", "quantitative:Water"]);
  edit({ focusAreas: ["Clean energy"] });
  assert.ok(calls.every((entry) => entry.aborted));
  edit({ sections: policy().sections!.map((section) => section.kind === "sdg" ? { ...section, enabled: false } : section) });
  await answerAll();
  const { statuses: now, ...writer } = usePolicyWriter.getState();
  assert.deepEqual(now, {});
  assert.deepEqual(policy().sdgs, []);
  assert.deepEqual(Object.values(policy().qualitative).flat(), []);
  assert.deepEqual(policy().quantitative.flatMap((entry) => entry.targets), []);
  assert.deepEqual(sectionsToWrite(policy(), { statuses: now, ...writer }).map((item) => item.id), ["qualitative:Clean energy", "quantitative:Clean energy"]);
  assert.deepEqual(notes, []);
});

test("no late answer lands in another policy", async () => {
  writePolicySections(notify);
  await settle();
  const late = [...calls];
  usePolicyCraftScope.getState().setScope(null);
  useBuilder.getState().setPolicy({ ...initialPolicy("environmental"), focusAreas: AREAS, focusAreaSelection: undefined });
  scope("draft-two");
  late.forEach((entry) => entry.answer());
  await settle();
  assert.equal(calls.length, late.length);
  assert.ok(late.every((entry) => entry.aborted));
  assert.equal(hasWrittenContent(policy()), false);
  assert.deepEqual(statuses(), {});
});

/** Stands in for the builder's way of making covers. `asked` holds the policy each paid request would have sent. */
function fakeCover() {
  const cover = {
    asked: [] as Policy[],
    done: () => {},
    fail: (() => {}) as (error: Error) => void,
    wanted: () => { const { policy: now, coverEditorOpened } = useBuilder.getState(); return !now.coverChosen && !now.aiCoverComposition && !coverEditorOpened; },
    make: async (turn: Promise<void>) => {
      await turn;
      cover.asked.push(policy());
      await new Promise<void>((resolve, reject) => { cover.done = resolve; cover.fail = reject; });
    },
  };
  return cover;
}
const coverStatus = () => usePolicyWriter.getState().cover;

test("the cover of a new policy starts once declaration and scope are there, and is no section", async () => {
  const cover = fakeCover();
  writePolicySections(notify, { cover });
  await settle();
  assert.equal(coverStatus(), "queued");
  call("declaration").answer();
  await settle();
  assert.equal(cover.asked.length, 0, "the scope is still being written");
  call("scope").fail(502);
  await settle();
  assert.equal(cover.asked.length, 0, "the automatic retry of the scope comes first");
  call("scope").answer();
  await settle();
  assert.equal(coverStatus(), "writing");
  assert.equal(cover.asked.length, 1);
  assert.deepEqual([cover.asked[0].declaration.declaration, cover.asked[0].declaration.scope], ["AI declaration.", "AI scope."]);
  assert.ok(!("ai-cover" in statuses()));
  await answerAll((entry) => { if (entry.id !== "declaration" && entry.id !== "scope") entry.answer(); });
  assert.equal(sectionsToWrite(policy(), usePolicyWriter.getState()).length, 0);
  assert.equal(coverStatus(), "writing", "the sections do not wait for it");
  cover.done();
  await settle();
  assert.equal(coverStatus(), null);
  assert.equal(cover.asked.length, 1);
});

test("the cover does not wait for a declaration or scope that failed, was typed or is switched off", async () => {
  const cover = fakeCover();
  edit({ sections: policy().sections!.map((section) => section.kind === "scope" ? { ...section, enabled: false } : section) });
  writePolicySections(notify, { cover });
  await settle();
  assert.equal(cover.asked.length, 0);
  edit({ declaration: { ...policy().declaration, declaration: "Mine." } });
  await settle();
  assert.equal(cover.asked[0].declaration.declaration, "Mine.");
  resetPolicyWriter();

  const second = fakeCover();
  edit({ declaration: { preface: "", declaration: "", scope: "S" } });
  writePolicySections(notify, { cover: second });
  await settle();
  call("declaration").fail(502);
  await settle();
  call("declaration").fail(502);
  await settle();
  assert.equal(statuses().declaration, "failed");
  assert.equal(second.asked.length, 1);
});

test("only a run that is told to makes a cover", async () => {
  writePolicySections(notify);
  assert.equal(coverStatus(), null);
  await answerAll();
  assert.equal(coverStatus(), null);
  // A policy whose text was loaded from a document has nothing to write, but still gets one.
  const cover = fakeCover();
  writePolicySections(notify, { cover });
  await settle();
  assert.equal(cover.asked.length, 1);
});

test("Stop, leaving and a save conflict before its turn pay for no cover", async () => {
  for (const end of [stopPolicyWriting, resetPolicyWriter, () => blockPolicyWriting("Reload first.")]) {
    const cover = fakeCover();
    writePolicySections(notify, { cover });
    await settle();
    end();
    await settle();
    assert.equal(cover.asked.length, 0);
    assert.equal(coverStatus(), end === resetPolicyWriter ? null : "idle");
    blockPolicyWriting(null);
    if (end === stopPolicyWriting) {
      writePolicySections(notify, { ids: ["monitoring"] });
      await answerAll();
      assert.equal(cover.asked.length, 0, "writing on does not start it");
      retryPolicyCover(notify);
      retryPolicyCover(notify);
      await settle();
      assert.equal(cover.asked.length, 1, "its own button does, once");
    }
    resetPolicyWriter();
  }
});

test("Stop while the cover is being made lets it finish", async () => {
  const cover = fakeCover();
  edit({ declaration: { preface: "", declaration: "D", scope: "S" } });
  writePolicySections(notify, { cover });
  await settle();
  assert.equal(coverStatus(), "writing");
  stopPolicyWriting();
  assert.equal(coverStatus(), "finishing");
  retryPolicyCover(notify);
  await settle();
  assert.equal(cover.asked.length, 1);
  cover.done();
  await settle();
  assert.equal(coverStatus(), null);
});

test("calling off a cover that joined one already being made leaves no rejection behind", async () => {
  const unhandled: unknown[] = [];
  const listen = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", listen);
  try {
    for (const end of [stopPolicyWriting, resetPolicyWriter]) {
      // Review & export makes one, so nobody waits for the turn.
      writePolicySections(notify, { cover: { wanted: () => true, make: () => new Promise(() => {}) } });
      await settle();
      assert.equal(coverStatus(), "queued");
      end();
      await settle();
      resetPolicyWriter();
    }
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", listen);
  }
});

test("a cover the user chose, or the opened cover editor, takes the cover out before its turn", async () => {
  for (const choose of [() => edit({ coverChosen: true }), () => useBuilder.setState({ coverEditorOpened: true })]) {
    const cover = fakeCover();
    writePolicySections(notify, { cover });
    await settle();
    choose();
    await settle();
    assert.equal(coverStatus(), null);
    await answerAll();
    assert.equal(cover.asked.length, 0);
    resetPolicyWriter();
    useBuilder.setState({ coverEditorOpened: false });
    useBuilder.getState().setPolicy({ ...initialPolicy("environmental"), focusAreas: AREAS, focusAreaSelection: undefined });
  }
});

test("a failed cover stays out of the way, and a missing key is said once", async () => {
  const cover = fakeCover();
  edit({ declaration: { preface: "", declaration: "D", scope: "S" } });
  writePolicySections(notify, { cover });
  await settle();
  cover.fail(new Error("No artwork."));
  await settle();
  assert.equal(coverStatus(), "failed");
  assert.deepEqual(notes, [], "the list says it");
  await answerAll();
  assert.equal(sectionsToWrite(policy(), usePolicyWriter.getState()).length, 0, "the sections go on");
  assert.equal(cover.asked.length, 1, "no second try by itself");
  retryPolicyCover(notify);
  await settle();
  cover.fail(new AIRequestError("No key.", 503));
  await settle();
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^AI covers are not available yet/);
});

test("when the AI stopped for everything, the cover adds no message of its own", async () => {
  const cover = fakeCover();
  writePolicySections(notify, { cover });
  await answerAll((entry) => entry.fail(503));
  assert.equal(cover.asked.length, 1, "there can still be a key for pictures");
  cover.fail(new AIRequestError("No key.", 503));
  await settle();
  assert.equal(coverStatus(), "failed");
  assert.deepEqual(notes, [FATAL_FAILURES[503]]);
  resetPolicyWriter();
  notes = [];
  const offline = fakeCover();
  writePolicySections(notify, { cover: offline });
  await answerAll((entry) => entry.disconnect());
  assert.equal(offline.asked.length, 0);
  assert.equal(coverStatus(), "failed");
  assert.deepEqual(notes, [FATAL_FAILURES[0]]);
});

test("the request for a new draft to be written is used once and only for that draft", () => {
  writeWhenOpened("draft-one");
  assert.equal(takeWriteWhenOpened("draft-two"), false);
  assert.equal(takeWriteWhenOpened("draft-one"), false, "another draft was opened in between");
  writeWhenOpened("draft-one");
  assert.equal(takeWriteWhenOpened("draft-one"), true);
  assert.equal(takeWriteWhenOpened("draft-one"), false);
});

test("a policy counts as written from its first own text on", () => {
  for (const type of ["environmental", "living-wage", "ethics"] as const) assert.equal(hasWrittenContent(initialPolicy(type)), false, type);
  assert.equal(hasWrittenContent({ ...initialPolicy(), monitoring: " " }), false);
  assert.equal(hasWrittenContent({ ...initialPolicy(), monitoring: "x" }), true);
  assert.equal(hasWrittenContent({ ...initialPolicy(), responsibilities: [{ role: "Owner", duty: "" }] }), true);
  assert.equal(hasWrittenContent(makeSamplePolicy()), true);
  const hidden = initialPolicy();
  assert.equal(hasWrittenContent({ ...hidden, sdgs: [7], sections: hidden.sections!.map((section) => ({ ...section, enabled: false })) }), true, "text in a hidden section counts");
});

test("targets find their focus area even when the stored list is out of step", () => {
  const stale = { ...policy(), quantitative: [{ area: "Old topic", targets: [] }, { area: "Water", targets: [] }] };
  const item = policySectionItems(stale).find((entry) => entry.id === "quantitative:Energy")!;
  const request = sectionRequest(stale, item);
  assert.equal(request.policy.quantitative[request.areaIndex!].area, "Energy");
  const written = writtenSection({ source: "claude", targets: [{ target: "Cut use by 5% by FY 2029-30.", baseline: "FY 2024-25", deadline: "FY 2029-30", reportingFrequency: "Target period" }] } as never, item, stale)!;
  assert.deepEqual(written.patch(stale)!.quantitative!.map(({ area, targets }) => [area, targets.length]), [["Energy", 1], ["Water", 0], ["Old topic", 0]]);
  assert.equal(written.patch({ ...stale, focusAreas: ["Water"] }), null);
});
