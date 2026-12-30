import assert from "node:assert/strict";
import test from "node:test";
import { coverTitleBox, createAICoverComposition, fallbackAICoverLayout, type AICoverLetteringSuggestion } from "@/lib/ai/cover";
import { applyAICoverText, type AICoverTextSuggestion } from "@/lib/ai/cover-looks";
import { COVER_MAX_ELEMENTS } from "@/lib/cover-composition";
import { applyCoverTextLook, applyCoverTextSet, coverTextLooks, coverTextLooksFor } from "@/lib/cover-text-looks";
import { applyCoverTextStyle, coverTextColours, coverTextStyles } from "@/lib/cover-text-styles";
import { ALL_TEXT, TITLE_TEXT, type CoverTextTarget } from "@/lib/cover-text-target";
import { makeSamplePolicy } from "@/lib/store";
import type { CoverComposition, CoverTextElement, Policy } from "@/lib/types";
import { settledComposition, type CoverDoc } from "../cover-editor-state";
import { createCommands } from "./commands";
import { standardDoc } from "./documents";
import { createCoverEditor, currentComposition, shownComposition } from "./editor-store";
import { createLettering } from "./lettering";
import { keepStored } from "./storing";
import { styleSource, textTarget, titleParts } from "./title-lettering";
import { letteringKey } from "./lettering";

const policy = makeSamplePolicy();
const style = (id: string) => (at: Policy, composition: CoverComposition) => applyCoverTextStyle(at, composition, id);
const pictureCover = (assetId = "picture-1") => settledComposition(createAICoverComposition(policy, assetId, fallbackAICoverLayout()));

function open(doc: CoverDoc = standardDoc(policy)) {
  const editor = createCoverEditor({ doc, policy });
  return { editor, commands: createCommands(editor, () => "one"), cover: () => currentComposition(editor.get()), steps: () => editor.get().history.past.length };
}
const openPicture = () => open({ slot: "ai", standard: false, composition: pictureCover() });

test("a style is one undo step and leaves the title selected", () => {
  const { editor, commands, cover, steps } = open();
  const start = cover();
  editor.select(["cover-policy-title"]);
  commands.letterTitle(style("engraved"));
  assert.equal(steps(), 1);
  assert.deepEqual(new Set(editor.get().selection), new Set(titleParts(cover()).map(({ id }) => id)));
  const [last] = titleParts(cover()).filter((part) => part.role === "titleLast");
  editor.select([last.id]);
  commands.letterTitle(style("retro-shadow"));
  const { selection } = editor.get();
  assert.equal(selection.length, 1);
  assert.equal(cover().elements.find(({ id }) => id === selection[0])?.role, "titleLast");
  editor.undo();
  editor.undo();
  assert.deepEqual(cover(), start);
});

test("going through every style and back changes nothing, also on a picture cover", () => {
  for (const { commands, cover } of [open(), openPicture()]) {
    commands.letterTitle(style(coverTextStyles[0].id));
    const first = cover();
    for (let round = 0; round < 2; round += 1) for (const { id } of coverTextStyles) commands.letterTitle(style(id));
    commands.letterTitle(style(coverTextStyles[0].id));
    assert.deepEqual(titleParts(cover()), titleParts(first));
    assert.deepEqual(cover().elements.length, first.elements.length);
  }
});

test("trying a style out is shown but never stored", () => {
  const { editor, commands, cover, steps } = open();
  let writes = 0;
  const { flush, stop } = keepStored(editor, () => { writes += 1; });
  const before = cover();
  editor.tryOut(style("poster"));
  assert.notDeepEqual(shownComposition(editor.get()), before);
  assert.equal(cover(), before);
  flush();
  assert.equal(writes, 0);
  assert.equal(steps(), 0);
  editor.tryOut(null);
  assert.equal(shownComposition(editor.get()), before);
  editor.tryOut(style("poster"));
  commands.nudge({ x: 1, y: 0 });
  editor.select(["cover-company-name"]);
  assert.equal(editor.get().trial, null, "a try-out outlived the next action");
  editor.startEditing("cover-policy-title");
  editor.tryOut(style("poster"));
  assert.equal(editor.get().trial, null, "a try-out covered text being typed");
  stop();
});

test("a locked title and a full cover say why nothing happens", () => {
  const { editor, commands, cover, steps } = open();
  commands.toggleLock(["cover-policy-title"]);
  commands.letterTitle(style("poster"));
  assert.match(editor.get().notice?.text ?? "", /locked/);
  assert.equal(steps(), 1);
  commands.unlock(["cover-policy-title"]);
  const filler = titleParts(cover())[0];
  editor.commit((current) => ({ ...current, elements: [...current.elements, ...Array.from({ length: COVER_MAX_ELEMENTS - current.elements.length }, (_, index) => ({ ...filler, id: `filler-${index}`, content: { kind: "literal" as const, text: "x" } }))] }));
  const full = cover();
  commands.letterTitle(style("engraved"));
  assert.match(editor.get().notice?.text ?? "", /no room/);
  assert.equal(cover(), full);
});

test("a copy of the title is ordinary text, a title that was cut comes back as the title", () => {
  const { editor, commands, cover } = open();
  commands.letterTitle(style("engraved"));
  const count = titleParts(cover()).length;
  commands.duplicate();
  assert.equal(titleParts(cover()).length, count);
  commands.remove();
  editor.select(titleParts(cover()).map(({ id }) => id));
  commands.cut({ setData: () => undefined } as unknown as DataTransfer);
  assert.equal(titleParts(cover()).length, 0);
  commands.paste();
  assert.equal(titleParts(cover()).length, count);
});

/* ── Lettering from the AI ──────────────────────────── */

const suggestion = (cover: CoverComposition, styleId: string): AICoverLetteringSuggestion => ({ styleId, colours: coverTextColours(policy, cover), box: coverTitleBox(policy, cover)!, shadow: false, source: "ai" });

function openLettering() {
  const session = openPicture();
  const sent: { body: { policy: Policy; assetId: string; seen: string[] }; signal: AbortSignal; answer: (body: unknown, status?: number) => void; fail: () => void }[] = [];
  const lettering = createLettering(session.editor, () => "one", (body, signal) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
    sent.push({ body: JSON.parse(body), signal, answer: (value, status = 200) => resolve(new Response(JSON.stringify(value), { status })), fail: () => reject(new TypeError("fetch failed")) });
  }));
  const unwatch = lettering.watch();
  return { ...session, lettering, sent, unwatch, state: () => lettering.read(lettering.keyOf(TITLE_TEXT)) };
}

test("an answer is offered and changes nothing by itself; asking again names the styles already seen", async () => {
  const { lettering, sent, state, cover, steps, commands } = openLettering();
  const before = cover();
  const asked = lettering.ask();
  assert.equal(state().status, "asking");
  assert.equal(sent[0].body.assetId, "picture-1");
  assert.deepEqual(sent[0].body.policy.aiCoverComposition?.elements.map(({ id }) => id), before.elements.map(({ id }) => id));
  sent[0].answer({ source: "ai", suggestions: [suggestion(before, "poster"), suggestion(before, "engraved")] });
  await asked;
  assert.equal(state().status, "idle");
  assert.equal(cover(), before);
  assert.equal(steps(), 0);
  const again = lettering.ask();
  assert.deepEqual(sent[1].body.seen, ["poster", "engraved"]);
  assert.equal(state().answer?.suggestions.length, 2, "the last answer went away while waiting");
  sent[1].answer({ source: "local", reason: "failed", suggestions: [suggestion(before, "poster")] });
  await again;
  const third = lettering.ask();
  assert.deepEqual(sent[2].body.seen, ["engraved", "poster"], "oldest first");
  lettering.stop();
  await third;
  const [first] = state().answer!.suggestions;
  commands.letterTitle((at, composition) => applyAICoverText(at, composition, TITLE_TEXT, first));
  assert.equal(steps(), 1);
  const locked = { ...cover(), elements: cover().elements.map((element) => ({ ...element, locked: true })) };
  assert.equal(applyAICoverText(policy, locked, TITLE_TEXT, { ...first, lettering: { ...first.lettering!, shadow: true } }), locked, "a suggestion changed a locked title");
});

test("a late answer for another picture is dropped, and so is one that was stopped", async () => {
  const { editor, lettering, sent, state, cover } = openLettering();
  const late = lettering.ask();
  editor.commit((current) => ({ ...current, background: { ...current.background, assetId: "picture-2" } }));
  assert.equal(sent[0].signal.aborted, true);
  sent[0].answer({ source: "ai", suggestions: [suggestion(cover(), "poster")] });
  await late;
  assert.deepEqual(state(), { status: "idle", answer: null, problem: null });
  const stopped = lettering.ask();
  lettering.stop();
  sent[1].answer({ source: "ai", suggestions: [suggestion(cover(), "poster")] });
  await stopped;
  assert.equal(state().answer, null);
  assert.equal(state().status, "idle");
});

test("a failure is explained and asking again works", async () => {
  const { lettering, sent, state, cover } = openLettering();
  for (const [status, words] of [[401, /signed out/], [429, /already being made/], [500, /Try again/]] as const) {
    const asked = lettering.ask();
    sent.at(-1)!.answer({ error: "internal words" }, status);
    await asked;
    assert.equal(state().status, "failed");
    assert.match(state().problem ?? "", words);
  }
  const broken = lettering.ask();
  sent.at(-1)!.fail();
  await broken;
  assert.match(state().problem ?? "", /could not be reached/);
  const empty = lettering.ask();
  sent.at(-1)!.answer({ source: "ai", suggestions: [] });
  await empty;
  assert.equal(state().status, "failed");
  const good = lettering.ask();
  assert.equal(state().problem, null);
  sent.at(-1)!.answer({ source: "ai", suggestions: [suggestion(cover(), "poster")] });
  await good;
  assert.equal(state().answer?.suggestions.length, 1);
});

/* ── Any text ───────────────────────────────────────── */

const REVISION: CoverTextTarget = { title: false, ids: ["cover-revision"] };
const DETAILS: CoverTextTarget = { title: false, ids: ["cover-effective-date", "cover-revision"] };
const look = (target: CoverTextTarget, id: string) => (at: Policy, composition: CoverComposition) => applyCoverTextLook(at, composition, target.ids!, id);
const layer = (composition: CoverComposition, id: string) => composition.elements.find((element) => element.id === id) as CoverTextElement;

test("the target is the selected text, and the whole title when a part of it is selected", () => {
  const { commands, cover } = open();
  commands.letterTitle(style("engraved"));
  const [part] = titleParts(cover());
  const accent = titleParts(cover()).find((item) => item.role === "titleAccent")!;
  const shape = cover().elements.find((element) => element.type !== "text" && !element.role)?.id ?? "none";
  assert.equal(textTarget(cover(), []), null);
  assert.equal(textTarget(cover(), [shape]), null);
  assert.deepEqual(textTarget(cover(), [part.id]), TITLE_TEXT);
  assert.deepEqual(textTarget(cover(), [accent.id]), TITLE_TEXT);
  assert.deepEqual(textTarget(cover(), ["cover-revision", shape]), REVISION);
  assert.deepEqual(textTarget(cover(), ["cover-revision", part.id]), { title: true, ids: ["cover-revision"] });
});

test("a look is one undo step, keeps the selection, and fifty rounds end where the first one did", () => {
  const { editor, commands, cover, steps } = open();
  const start = cover();
  editor.select([...DETAILS.ids!]);
  const looks = coverTextLooksFor(policy, start, DETAILS.ids!);
  const first = looks.map(({ id }) => look(DETAILS, id)(policy, start));
  for (let round = 0; round < 50; round += 1) {
    const index = round * 7 % looks.length;
    commands.styleText(DETAILS, look(DETAILS, looks[index].id));
    for (const id of DETAILS.ids!) assert.deepEqual(layer(cover(), id), layer(first[index], id), `round ${round}, ${looks[index].id}`);
  }
  assert.deepEqual(editor.get().selection, DETAILS.ids);
  while (steps()) editor.undo();
  assert.deepEqual(cover(), start);
  commands.styleText(DETAILS, look(DETAILS, "wide"));
  assert.equal(steps(), 1);
  editor.undo();
  assert.deepEqual(cover(), start);
  editor.redo();
  assert.equal(styleSource(editor.get(), DETAILS), start, "after redo the next look starts from the look");
});

test("one text after the other in changing looks does not grow, shrink or wander", () => {
  const { commands, cover } = open();
  const ids = ["cover-effective-date", "cover-revision", "cover-company-name"];
  const visit = (id: string, name: string) => commands.styleText({ title: false, ids: [id] }, look({ title: false, ids: [id] }, name));
  const small = coverTextLooks.filter(({ minPt }) => !minPt).map(({ id }) => id);
  const round = () => { for (const name of small) for (const id of ids) visit(id, name); };
  round();
  const after = ids.map((id) => layer(cover(), id));
  for (let count = 0; count < 5; count += 1) round();
  assert.deepEqual(ids.map((id) => layer(cover(), id)), after);
});

test("after a change to that text the next look starts from what is there", () => {
  const { editor, commands, cover } = open();
  commands.styleText(REVISION, look(REVISION, "wide"));
  assert.notEqual(styleSource(editor.get(), REVISION), cover());
  assert.equal(styleSource(editor.get(), DETAILS), cover(), "another target started from an older cover");
  commands.styleText({ title: false, ids: ["cover-company-name"] }, look({ title: false, ids: ["cover-company-name"] }, "wide"));
  assert.notEqual(layer(styleSource(editor.get(), REVISION), "cover-revision").fontFamily, "Lato", "another text ended it");
  assert.equal(layer(styleSource(editor.get(), REVISION), "cover-company-name").fontFamily, "Lato");
  editor.select(["cover-revision"]);
  commands.nudge({ x: 3, y: 0 });
  editor.settle();
  assert.equal(styleSource(editor.get(), REVISION), cover());
  const { x } = layer(cover(), "cover-revision");
  commands.styleText(REVISION, look(REVISION, "serif"));
  assert.equal(layer(cover(), "cover-revision").x, x);
});

test("a set is one step, and the next set starts from before it", () => {
  const { editor, commands, cover, steps } = open();
  const start = cover();
  const set = (id: string) => (at: Policy, composition: CoverComposition) => applyCoverTextSet(at, composition, id);
  editor.select(["cover-policy-title", "cover-revision"]);
  for (const { id } of coverTextStyles) commands.styleText(ALL_TEXT, set(id));
  commands.styleText(ALL_TEXT, set("poster"));
  const plain = (composition: CoverComposition) => settledComposition(composition).elements.map((element) => ({ ...element, id: element.role ?? element.id, groupId: undefined }));
  assert.deepEqual(plain(cover()), plain(set("poster")(policy, start)));
  assert.equal(steps(), coverTextStyles.length + 1);
  assert.ok(editor.get().selection.includes("cover-revision"));
  assert.ok(titleParts(cover()).some(({ id }) => editor.get().selection.includes(id)));
});

test("locked text stays as it is and a notice says so", () => {
  const { editor, commands, cover } = open();
  commands.toggleLock(["cover-revision"]);
  const before = cover();
  commands.styleText(REVISION, look(REVISION, "wide"));
  assert.equal(cover(), before);
  assert.match(editor.get().notice?.text ?? "", /Unlock/);
  commands.unlock(["cover-revision"]);
  commands.styleText(REVISION, look(REVISION, "wide"));
  assert.equal(layer(cover(), "cover-revision").fontFamily, "Lato");
});

test("each text has answers of its own, which come back while nothing under it changed", async () => {
  const { editor, lettering, sent, commands } = openLettering();
  const read = (target: CoverTextTarget) => lettering.read(lettering.keyOf(target));
  const answer = (...ids: string[]) => ({ source: "ai", suggestions: ids.map((lookId): AICoverTextSuggestion => ({ lookId, colours: {}, source: "ai" })) });
  const asked = lettering.ask(REVISION);
  const { body } = sent[0] as unknown as { body: { target: CoverTextTarget; policy: Policy; seen: string[]; assetId?: string } };
  assert.deepEqual(body.target, REVISION);
  assert.equal(body.assetId, undefined);
  sent[0].answer(answer("wide", "serif", "italic"));
  await asked;
  assert.equal(read(REVISION).answer?.suggestions.length, 3);
  assert.equal(read(DETAILS).answer, null, "the answer for one text was shown for another");
  assert.equal(read(ALL_TEXT).answer, null);

  // Putting one on the cover keeps the others on offer, and so does going elsewhere and back.
  commands.styleText(REVISION, (at, composition) => applyAICoverText(at, composition, REVISION, read(REVISION).answer!.suggestions[0]));
  assert.equal(read(REVISION).answer?.suggestions.length, 3);
  commands.styleText({ title: false, ids: ["cover-company-name"] }, look({ title: false, ids: ["cover-company-name"] }, "wide"));
  assert.equal(read(REVISION).answer?.suggestions.length, 3);

  const again = lettering.ask(REVISION);
  assert.deepEqual(sent[1].body.seen, ["wide", "serif", "italic"]);
  const other = lettering.ask(DETAILS);
  assert.equal(sent[1].signal.aborted, true, "two requests ran at once");
  await again;
  assert.equal(read(REVISION).status, "idle");
  editor.select(["cover-revision"]);
  commands.nudge({ x: 0, y: -9 });
  editor.settle();
  assert.equal(sent[2].signal.aborted, true, "the text moved and the old question went on");
  await other;
  assert.equal(read(REVISION).answer, null);
  editor.undo();
  assert.equal(read(REVISION).answer?.suggestions.length, 3);
  editor.commit((current) => ({ ...current, background: { ...current.background, color: "#123456" } }));
  assert.equal(read(REVISION).answer, null);
});

test("picking a set does not end its answer, and the title of a cover without an AI picture is asked about too", async () => {
  const { editor, commands } = open();
  const bodies: { target?: CoverTextTarget; assetId?: string }[] = [];
  const lettering = createLettering(editor, () => "one", async (body) => {
    bodies.push(JSON.parse(body) as typeof bodies[number]);
    return Response.json({ source: "ai", suggestions: [{ lettering: suggestion(currentComposition(editor.get()), "poster"), lookId: "condensed", colours: {}, source: "ai" }] });
  });
  const unwatch = lettering.watch();
  await lettering.ask(ALL_TEXT);
  const [first] = lettering.read(lettering.keyOf(ALL_TEXT)).answer!.suggestions;
  commands.styleText(ALL_TEXT, (at, composition) => applyAICoverText(at, composition, ALL_TEXT, first));
  assert.equal(layer(currentComposition(editor.get()), "cover-revision").fontFamily, "Oswald");
  assert.equal(lettering.read(lettering.keyOf(ALL_TEXT)).answer?.suggestions.length, 1);
  await lettering.ask();
  assert.deepEqual(bodies.map(({ target, assetId }) => [target, assetId]), [[ALL_TEXT, undefined], [TITLE_TEXT, undefined]]);
  unwatch();
});

test("a suggestion for the title is only offered while the title stands where it was made for", async () => {
  const withDate: CoverTextTarget = { title: true, ids: ["cover-effective-date"] };
  for (const [name, target, start] of [["all text", ALL_TEXT, open], ["title", TITLE_TEXT, open], ["title and date", withDate, open], ["title on artwork", TITLE_TEXT, openPicture]] as const) {
    const { editor, cover, commands } = start();
    const lettering = createLettering(editor, () => "one", async () => Response.json({ source: "ai", suggestions: [{ lettering: suggestion(cover(), "poster"), lookId: "condensed", colours: {}, source: "ai" }] }));
    await lettering.ask(target);
    const offered = () => lettering.read(lettering.keyOf(target)).answer?.suggestions.length ?? 0;
    assert.equal(offered(), 1, name);
    editor.select(titleParts(cover()).map(({ id }) => id));
    commands.nudge({ x: 0, y: 40 });
    editor.settle();
    assert.equal(offered(), 0, `${name}: still offered after the title moved`);
    editor.undo();
    assert.equal(offered(), 1, `${name}: gone after undo`);
  }
});

test("no title style ends the answer it was picked from", () => {
  const ended: string[] = [];
  for (const [name, cover] of [["standard", standardDoc(policy).composition], ["picture", pictureCover()]] as const) for (const { id } of coverTextStyles) for (const band of [undefined, { color: "#10242B", roles: ["titleLast" as const] }]) {
    const lettered = applyAICoverText(policy, cover, TITLE_TEXT, { lettering: { ...suggestion(cover, id), band }, source: "ai" });
    if (letteringKey(policy, lettered, TITLE_TEXT) !== letteringKey(policy, cover, TITLE_TEXT)) ended.push(`${name}/${id}${band ? "/band" : ""}`);
  }
  assert.deepEqual(ended, []);
});

test("all text leaves a hidden title hidden and as it was, for ready-made and AI styles", () => {
  const { editor, commands, cover } = open();
  commands.toggleVisible(["cover-policy-title"]);
  const hidden = titleParts(cover());
  for (const make of [
    (at: Policy, composition: CoverComposition) => applyCoverTextSet(at, composition, "poster"),
    (at: Policy, composition: CoverComposition) => applyAICoverText(at, composition, ALL_TEXT, { lettering: suggestion(composition, "engraved"), lookId: "wide", colours: {}, source: "ai" }),
  ]) {
    commands.styleText(ALL_TEXT, make);
    assert.deepEqual(titleParts(cover()).map((part) => ({ ...part, zIndex: 0 })), hidden.map((part) => ({ ...part, zIndex: 0 })));
    assert.notEqual(layer(cover(), "cover-revision").fontFamily, layer(editor.opened, "cover-revision").fontFamily);
  }
  // Styled by itself it takes the style, and still does not show.
  commands.letterTitle(style("poster"));
  assert.ok(titleParts(cover()).length > 1 && titleParts(cover()).every((part) => !part.visible));
});
