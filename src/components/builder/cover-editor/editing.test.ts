import assert from "node:assert/strict";
import test from "node:test";
import { createAICoverComposition, fallbackAICoverLayout } from "@/lib/ai/cover";
import { COVER_MAX_IMAGES } from "@/lib/cover-composition";
import { coverGallery } from "@/lib/cover-gallery";
import { pictureCover, pictureLayouts } from "@/lib/cover-gallery/on-picture";
import { makeSamplePolicy } from "@/lib/store";
import type { CoverComposition, CoverTextElement, Policy, PolicyType } from "@/lib/types";
import { toAuthoredCover } from "@/lib/authored-cover";
import { savedAICover } from "@/scripts/saved-ai-cover";
import { LOGO_PLATE_ID, logoOnPlate } from "@/lib/logo-mark";
import { chosenFields, coverFields, createCoverWriter, type CoverSnapshot } from "../cover-editor-state";
import { COVER_CLIPBOARD_TYPE, readClipboard, usableIn, writeClipboard } from "./clipboard";
import { clipboardMayDiffer, createCommands } from "./commands";
import { standardDoc } from "./documents";
import { createCoverEditor, currentComposition } from "./editor-store";
import { createJobs } from "./jobs";
import { newShape } from "./starters";
import { applyShownEdit, textLayout, wrapForEditing } from "./text-fit";
import { aiArtwork } from "./title-lettering";

const policy = makeSamplePolicy();
const TITLE = "cover-policy-title";

function open() {
  const editor = createCoverEditor({ doc: standardDoc(policy), policy });
  const commands = createCommands(editor, () => "one");
  const cover = (): CoverComposition => currentComposition(editor.get());
  const layer = (id: string) => cover().elements.find((element) => element.id === id);
  const steps = () => editor.get().history.past.length;
  return { editor, commands, cover, layer, steps };
}

/** What a copy event hands over. */
const clipboardData = () => {
  const held = new Map<string, string>();
  return { setData: (type: string, value: string) => held.set(type, value), getData: (type: string) => held.get(type) ?? "" } as unknown as DataTransfer;
};

test("a slider is one undo step however many times it moves", () => {
  const { editor, layer, steps } = open();
  for (const opacity of [0.9, 0.7, 0.4]) editor.adjust("opacity", (current) => ({ ...current, elements: current.elements.map((element) => element.id === TITLE ? { ...element, opacity } : element) }));
  assert.equal(steps(), 0);
  assert.equal(layer(TITLE)?.opacity, 0.4);
  editor.undo();
  assert.equal(layer(TITLE)?.opacity, 1);
  editor.redo();
  assert.equal(layer(TITLE)?.opacity, 0.4);
  assert.equal(steps(), 1);
});

test("undo keeps the selection as long as the layer exists", () => {
  const { editor, commands } = open();
  editor.select([TITLE]);
  commands.nudge({ x: 5, y: 0 });
  editor.undo();
  assert.deepEqual(editor.get().selection, [TITLE]);
  commands.addShape("ellipse");
  assert.equal(editor.get().selection.length, 1);
  editor.undo();
  assert.deepEqual(editor.get().selection, []);
});

test("untouched layers keep their identity, so they are not drawn again", () => {
  const { editor, commands, layer } = open();
  const other = layer("cover-effective-date");
  editor.select([TITLE]);
  commands.nudge({ x: 5, y: 0 });
  editor.settle();
  assert.equal(layer("cover-effective-date"), other);
});

test("typing is one undo step, Escape takes it back and empty text goes away", () => {
  const { editor, cover, commands, steps } = open();
  commands.addText("body");
  const { id } = editor.get().editing!;
  const type = (text: string) => editor.showLive({ ...cover(), elements: cover().elements.map((element) => element.id === id && element.type === "text" ? { ...element, content: { kind: "literal" as const, text } } : element) });
  const textOf = () => { const element = cover().elements.find((item) => item.id === id); return element?.type === "text" && element.content.kind === "literal" ? element.content.text : undefined; };
  type("H"); type("He"); type("Hello");
  editor.finishEditing(true);
  assert.equal(textOf(), "Hello");
  assert.equal(steps(), 2);
  editor.startEditing(id);
  type("Changed");
  editor.finishEditing(false);
  assert.equal(textOf(), "Hello");
  assert.equal(steps(), 2);
  editor.startEditing(id);
  type("  ");
  editor.finishEditing(true);
  assert.equal(textOf(), undefined);
});

test("applying a design is one step back to the cover before it", () => {
  const { editor, commands, cover } = open();
  const before = cover();
  const design = coverGallery(policy)[0].build();
  commands.applyDesign(design);
  assert.equal(cover().sourceTemplateId, design.sourceTemplateId);
  assert.equal(editor.get().history.present.standard, false);
  editor.undo();
  assert.deepEqual(cover(), before);
  assert.equal(editor.get().history.present.standard, true);
});

test("a layout on an AI cover is one step, and leaves it an AI cover made from the same picture", () => {
  const made: CoverComposition = { ...createAICoverComposition(policy, "artwork-1", fallbackAICoverLayout()), madeFrom: { look: "1a2b3c", picture: "artwork-1" } };
  const editor = createCoverEditor({ doc: { slot: "ai", standard: false, composition: made }, policy });
  const commands = createCommands(editor, () => "one");
  const present = () => editor.get().history.present;
  const before = present();
  const [template, design] = pictureLayouts(policy, pictureCover(policy, made)!, null, editor.opened);
  for (const item of [template, design]) {
    commands.applyLayout(item.build(), { designId: item.id });
    assert.deepEqual([present().slot, present().standard, present().layout], ["ai", false, { designId: item.id }]);
    const { sourceTemplateId, madeFrom, background } = present().composition;
    assert.deepEqual([sourceTemplateId, madeFrom, background.assetId], ["ai-generated", made.madeFrom, "artwork-1"]);
    assert.equal(aiArtwork(present().composition), "artwork-1");
  }
  editor.undo();
  assert.equal(present().layout?.designId, template.id);
  editor.undo();
  assert.deepEqual(present(), before);
});

/** The editor on an AI cover, with the way its changes are stored. */
function openAI(composition: CoverComposition = createAICoverComposition(policy, "artwork-1", fallbackAICoverLayout()), shown = policy) {
  const editor = createCoverEditor({ doc: { slot: "ai", standard: false, composition: { ...composition, madeFrom: { look: "1a2b3c", picture: "artwork-1" } } }, policy: shown });
  return { editor, commands: createCommands(editor, () => "one"), present: () => editor.get().history.present };
}

test("nothing in the editor of an AI cover touches the user's own cover, with or without the picture", () => {
  const { editor, commands, present } = openAI();
  const own = { ...coverGallery(policy)[0].build(), authored: true as const };
  const covers: CoverSnapshot = { coverComposition: own, aiCoverComposition: present().composition, activeCoverVariant: "ai", editedAICovers: undefined, coverChosen: true };
  const writer = createCoverWriter();
  const stored = () => ({ ...covers, ...writer.write(covers, { ...coverFields(present()), ...chosenFields(present()) }) });
  for (const picture of ["artwork-1", undefined]) {
    commands.changeBackground({ assetId: picture });
    commands.addText("body");
    editor.finishEditing(true);
    for (const use of [() => commands.useTemplateDefault(), () => commands.applyDesign(coverGallery(policy)[1].build())]) {
      use();
      assert.deepEqual([present().slot, present().standard, present().composition.madeFrom?.look], ["ai", false, "1a2b3c"]);
      const { coverComposition, aiCoverComposition, activeCoverVariant } = stored();
      assert.deepEqual([coverComposition, aiCoverComposition, activeCoverVariant], [own, present().composition, "ai"]);
    }
  }
  // Without any AI cover to open, the editor still stays off the user's own.
  assert.deepEqual(Object.keys(coverFields(standardDoc(policy, "ai"))), ["aiCoverComposition"]);
});

test("a design that takes layers the user added says so, and offers the way back", () => {
  for (const { editor, commands } of [open(), openAI()]) {
    const notice = () => editor.get().notice;
    const [first, second] = coverGallery(policy);
    commands.applyDesign(first.build());
    assert.equal(notice(), null, "nothing of the user's was there");
    commands.addShape("ellipse");
    commands.addText("body");
    editor.finishEditing(true);
    const mine = editor.get().history.present;
    commands.applyDesign(second.build());
    assert.equal(notice()?.text, "2 layers you added were removed.");
    assert.equal(notice()?.step, editor.get().history.present);
    editor.undo();
    assert.deepEqual(editor.get().history.present, mine);

    editor.dismissNotice(notice()!.id);
    // A saved cover brings such layers along. They were not added here.
    const saved = { ...first.build(), elements: [...first.build().elements, newShape(policy, first.build(), "ellipse")] };
    commands.applyDesign(saved);
    editor.dismissNotice(notice()!.id);
    commands.useTemplateDefault();
    assert.equal(notice(), null);
    commands.addShape("ellipse");
    commands.useTemplateDefault();
    assert.equal(notice()?.text, "1 layer you added was removed.");
  }
});

test("the plate made for a logo takes the shape of another picture, one the user changed does not", () => {
  const mark = { aspect: 4, inset: [0, 0, 0, 0] as [number, number, number, number], onWhite: 0, onBlack: 1 };
  const shown = { ...policy, company: { ...policy.company, companyLogo: "logo-wide", logoPalette: { ...policy.company.logoPalette!, mark } } };
  const cover = createAICoverComposition(shown, "artwork-1", fallbackAICoverLayout());
  const logo = cover.elements.find((element) => element.type === "logo")!;
  const elements = [...cover.elements.filter((element) => element !== logo && element.id !== LOGO_PLATE_ID), ...logoOnPlate(logo, mark, "#FFFFFF")];
  const { editor, commands, present } = openAI({ ...cover, elements }, shown);
  const plate = () => present().composition.elements.find((element) => element.id === LOGO_PLATE_ID)!;
  const wide = plate();
  const swap = () => commands.changeLogo(logo.id, { assetId: "logo-square", name: "square.png", width: 200, height: 200 });
  swap();
  assert.ok(Math.abs(plate().width - plate().height) < 0.01, "as square as the picture");
  assert.ok(plate().width < wide.width);
  assert.equal(editor.get().history.past.length, 1, "one step");
  commands.changeLogo(logo.id);
  assert.ok(Math.abs(plate().width - wide.width) < 0.01 && Math.abs(plate().x - wide.x) < 0.01, "and back again with the company logo");

  commands.change([LOGO_PLATE_ID], { width: wide.width + 20 });
  const changed = plate();
  swap();
  assert.deepEqual(plate(), changed);
});

test("a background photo hides the drawing that stood in for it, in the same step", () => {
  const { editor, commands, cover, steps } = open();
  commands.applyDesign(coverGallery(policy).find((design) => design.id === "photo")!.build());
  const frieze = () => cover().elements.filter((element) => element.groupId === "cover-frieze");
  assert.ok(frieze().length > 0 && frieze().every((element) => element.visible));
  const before = steps();
  commands.changeBackground({ assetId: "asset-1" });
  assert.equal(cover().background.assetId, "asset-1");
  assert.ok(frieze().every((element) => !element.visible));
  assert.equal(steps(), before + 1);
  editor.undo();
  assert.ok(frieze().every((element) => element.visible));
});

test("copy and paste makes new layers a little further on each time", () => {
  const { editor, commands, cover, layer } = open();
  editor.select([TITLE]);
  commands.copy(clipboardData());
  commands.paste();
  commands.paste();
  const copies = cover().elements.filter((element) => element.type === "text" && element.content.kind === "binding" && element.content.binding === "policyTitle" && element.id !== TITLE);
  const title = layer(TITLE)!;
  assert.deepEqual(copies.map((copy) => Math.round(copy.x - title.x)), [5, 10]);
});

test("pictures of one workspace are not pasted into another", () => {
  const { cover } = open();
  const [first] = cover().elements;
  const image = { ...first, id: "picture", type: "image" as const, assetId: "asset-1", fit: "cover" as const, focalPoint: { x: 50, y: 50 }, altText: "" };
  const read = readClipboard(writeClipboard({ scope: "one", elements: [first, image as never] }))!;
  assert.equal(read.elements.length, 2);
  assert.equal(usableIn(read, "one").length, 2);
  assert.equal(usableIn(read, "two").length, 1);
  assert.equal(readClipboard("not a cover"), null);
});

test("the image limit is explained instead of failing quietly", () => {
  const { editor, commands, cover } = open();
  for (let index = 0; index <= COVER_MAX_IMAGES; index += 1) commands.addImage({ assetId: `asset-${index}`, name: "a.png", width: 100, height: 50 });
  assert.equal(cover().elements.filter((element) => element.type === "image").length, COVER_MAX_IMAGES);
  assert.equal(editor.get().notice?.tone, "error");
  assert.match(editor.get().notice?.text ?? "", /images/);
});

test("the effective date and revision can be added back once", () => {
  const { editor, commands, cover } = open();
  const shown = () => cover().elements.flatMap((element) => element.type === "text" && element.content.kind === "binding" ? [element.content.binding] : []);
  editor.select(cover().elements.filter((element) => element.type === "text" && element.content.kind === "binding" && ["effectiveDate", "revision"].includes(element.content.binding)).map((element) => element.id));
  commands.remove();
  assert.equal(shown().includes("effectiveDate"), false);
  commands.addMissingDetails();
  commands.addMissingDetails();
  assert.equal(shown().filter((binding) => binding === "effectiveDate").length, 1);
  assert.equal(shown().filter((binding) => binding === "revision").length, 1);
});

test("a locked layer cannot be deleted or moved", () => {
  const { editor, commands, layer } = open();
  editor.select([TITLE]);
  commands.toggleLock();
  const { x } = layer(TITLE)!;
  commands.nudge({ x: 5, y: 0 });
  commands.remove();
  assert.equal(layer(TITLE)?.x, x);
  assert.match(editor.get().notice?.text ?? "", /locked/);
});

test("changing type size lets the box follow its lines", () => {
  const { editor, layer } = open();
  const before = layer(TITLE)!;
  editor.commitText([TITLE], (element) => ({ ...element, fontSize: element.fontSize / 2 }));
  const after = layer(TITLE)!;
  assert.ok(after.type === "text" && after.height < before.height);
  assert.ok(Math.abs(after.height - textLayout(policy, after).contentHeightMm) < 0.05);
});

test("capitals widen a box rather than cut a word in two", () => {
  const { editor, layer } = open();
  const words = (id: string) => { const element = layer(id)!; return element.type === "text" ? textLayout(policy, element).lines.join(" ") : ""; };
  editor.commitText([TITLE], (element) => ({ ...element, uppercase: true }));
  assert.equal(words(TITLE), "ENVIRONMENTAL POLICY");
  assert.equal(layer(TITLE)!.x, open().layer(TITLE)!.x);
  // A width the user drags is theirs, even where it cuts a word.
  editor.commitText([TITLE], (element) => ({ ...element, width: 40 }));
  assert.equal(layer(TITLE)!.width, 40);
});

test("typed text and the text shown with printed line breaks map onto each other", () => {
  const raw = "Environmental Policy\nfor all sites";
  const shown = wrapForEditing(raw, ["Environ", "mental", "Policy", "for all", "sites"]);
  assert.equal(shown.text, "Environ\nmental\nPolicy\nfor all\nsites");
  const typed = shown.text.replace("Policy", "Policyx");
  assert.deepEqual(applyShownEdit(raw, shown, typed, shown.text.indexOf("Policy") + 7), { raw: "Environmental Policyx\nfor all sites", caret: 21 });
  const joined = shown.text.replace("Environ\n", "Environ");
  assert.equal(applyShownEdit(raw, shown, joined, 7).raw, "Enviromental Policy\nfor all sites");
  assert.equal(wrapForEditing("one  two ", ["one", "two"]).text.replace("\n", " "), "one  two ");
});

test("one visit to the text field is one step, and the size comes back with the words", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { editor, commands, layer, steps } = open();
  commands.link(TITLE, { kind: "literal", text: "Environmental Policy" });
  const size = () => { const title = layer(TITLE); return title?.type === "text" ? title.fontSize : 0; };
  const type = (text: string) => {
    editor.adjustText(`text:${TITLE}`, [TITLE], (element) => ({ ...element, content: { kind: "literal", text } }), true);
    context.mock.timers.tick(1000);
  };
  const [before, full] = [steps(), size()];
  type("Environmental Policy for water");
  type(`Environmental Policy for water${", land, air and responsible operations everywhere".repeat(8)}`);
  assert.ok(size() < full, "a long title gets smaller");
  type("Environmental Policy for water");
  editor.settle();
  assert.equal(steps(), before + 1);
  assert.equal(size(), full);
  type("Environmental Policy and more");
  type("Environmental Policy for water");
  editor.settle();
  assert.equal(steps(), before + 1, "a visit that changes nothing is not a step");
});

test("the template's cover stays the template's cover when a change is taken back while it is made", () => {
  const { editor, commands, steps } = open();
  editor.startEditing(TITLE);
  editor.typeText(TITLE, "Environmental Policyx");
  editor.typeText(TITLE, null);
  editor.finishEditing(true);
  assert.deepEqual([steps(), editor.get().history.present.standard], [0, true]);
  editor.select([TITLE]);
  commands.nudge({ x: 5, y: 0 });
  commands.nudge({ x: -5, y: 0 });
  editor.settle();
  assert.deepEqual([steps(), editor.get().history.present.standard], [0, true]);
  commands.nudge({ x: 5, y: 0 });
  editor.settle();
  assert.deepEqual([steps(), editor.get().history.present.standard], [1, false]);
});

test("the menu's Paste gives what was copied last, wherever that was", async (context) => {
  const { editor, commands, cover } = open();
  const system = { text: "", allowed: true };
  context.mock.getter(globalThis, "navigator", () => ({ clipboard: { read: async () => {
    if (!system.allowed) throw new Error("NotAllowedError");
    return [{ types: ["text/plain"], getType: async () => new Blob([system.text]) }];
  } } }));
  const count = () => cover().elements.length;
  const last = () => { const element = cover().elements.at(-1); return element?.type === "text" && element.content.kind === "literal" ? element.content.text : element?.type; };
  const before = count();
  commands.addShape("ellipse");
  const data = clipboardData();
  commands.copy(data);
  assert.equal(readClipboard(data.getData(COVER_CLIPBOARD_TYPE))?.elements[0].type, "shape");
  system.text = "Copied somewhere else";
  await commands.pasteLatest(() => undefined);
  assert.equal(last(), "shape", "nothing else can have been copied yet");
  clipboardMayDiffer();
  await commands.pasteLatest(() => undefined);
  assert.equal(last(), "Copied somewhere else");
  assert.equal(count(), before + 3);
  system.allowed = false;
  await commands.pasteLatest(() => undefined);
  assert.equal(count(), before + 3, "older layers are not passed off as the clipboard");
  assert.match(editor.get().notice?.text ?? "", /Ctrl V/);
});

test("waiting for uploads covers the ones added meanwhile, and says when one failed", async () => {
  const jobs = createJobs();
  assert.equal(await jobs.finished(), true);
  let second: (fine: boolean) => void = () => undefined;
  void jobs.add(Promise.resolve(true).then((fine) => { void jobs.add(new Promise((resolve) => { second = resolve; })); return fine; }));
  let ended: boolean | null = null;
  const waiting = jobs.finished().then((fine) => { ended = fine; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([ended, jobs.busy()], [null, true]);
  second(false);
  await waiting;
  assert.deepEqual([ended, jobs.busy()], [false, false]);
});

/** An AI cover from before the editor, opened in it, with a title in lines no box width gives. */
function openOlder() {
  const older: Policy = { ...policy, policyType: "labour-human-rights" as PolicyType };
  const saved = savedAICover("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL3zgAAAABJRU5ErkJggg==", { titleFont: "Archivo" });
  const editor = createCoverEditor({ doc: { slot: "ai", standard: false, composition: toAuthoredCover(older, saved) }, policy: older });
  const text = (id: string) => currentComposition(editor.get()).elements.find((element) => element.id === id) as CoverTextElement;
  return { editor, commands: createCommands(editor, () => "one"), text, lines: () => textLayout(older, text("ai-cover-policyTitle")).lines };
}

test("new and copied text on an older AI cover gets the thin edge of the text around it", () => {
  const { editor, commands, text } = openOlder();
  editor.select(["ai-cover-companyName"]);
  commands.duplicate();
  assert.equal(text(editor.get().selection[0]).shadow, "edge");
  commands.addText("body");
  editor.settle();
  assert.equal(text(editor.get().selection[0]).shadow, "edge");
});

test("an older title keeps its lines when it is moved, and wraps as usual once its box or words change", () => {
  const { editor, commands, lines } = openOlder();
  const kept = ["Labour & Human", "Rights", "Policy"];
  const id = "ai-cover-policyTitle";
  assert.deepEqual(lines(), kept);
  editor.select([id]);
  commands.nudge({ x: 5, y: 0 });
  editor.settle();
  assert.deepEqual(lines(), kept);
  editor.commitText([id], (element) => ({ ...element, width: 125 }));
  assert.deepEqual(lines(), ["Labour & Human", "Rights Policy"]);
  editor.undo();
  assert.deepEqual(lines(), kept);
  editor.commitText([id], (element) => ({ ...element, content: { kind: "literal", text: "Labour & Human Rights Rules" } }));
  assert.deepEqual(lines(), ["Labour & Human", "Rights Rules"]);
});
