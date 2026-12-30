import assert from "node:assert/strict";
import test from "node:test";
import { createAICoverComposition, fallbackAICoverLayout } from "@/lib/ai/cover";
import { COVER_GROUND_PX, COVER_GROUND_PX_PER_MM, coverTextGround, coverTextReadability, type CoverGround } from "@/lib/ai/cover-ground";
import { applyCoverTextStyle } from "@/lib/cover-text-styles";
import { makeSamplePolicy } from "@/lib/store";
import type { CoverComposition, CoverTextElement } from "@/lib/types";
import { settledComposition } from "../cover-editor-state";
import { createCommands } from "./commands";
import { createCoverEditor, currentComposition } from "./editor-store";
import { titleParts } from "./title-lettering";

const policy = makeSamplePolicy();
/** Too long to stay in the title's place, so it still pushes the details. */
const LONG = Array.from({ length: 4 }, () => "Water, land and biodiversity stewardship for every site and all suppliers").join(" ");
const DATE = "cover-effective-date", REVISION = "cover-revision";
const text = (cover: CoverComposition, id: string) => cover.elements.find((element) => element.id === id) as CoverTextElement;

/** A picture that is light down to `edge` mm and dark under it. */
function halves(edge: number): CoverGround {
  const { width, height } = COVER_GROUND_PX;
  return { width, height, pixels: new Uint8Array(width * height * 3).fill(245).fill(20, Math.round(edge * COVER_GROUND_PX_PER_MM) * width * 3) };
}

/** An AI cover with dark details on the light part of its picture, which ends right under them. */
function open(change: (element: CoverTextElement) => Partial<CoverTextElement> = () => ({})) {
  const made = settledComposition(applyCoverTextStyle(policy, createAICoverComposition(policy, "picture-1", fallbackAICoverLayout()), "classic", { colours: { letters: "#17241D", behind: "#F5F5F5" } }));
  const composition = { ...made, elements: made.elements.map((element) => element.type === "text" && !element.role ? { ...element, color: "#17241D", shadow: false, ...change(element) } : element) };
  const editor = createCoverEditor({ doc: { slot: "ai", standard: false, composition }, policy });
  const bottom = Math.max(...[DATE, REVISION].map((id) => text(composition, id).y + text(composition, id).height));
  const ground = halves(bottom + 1);
  editor.setGround(ground);
  const cover = () => currentComposition(editor.get());
  const [title] = titleParts(composition).filter((part): part is CoverTextElement => part.type === "text").sort((a, b) => b.fontSize - a.fontSize);
  const reads = (id: string) => coverTextReadability(policy, cover(), coverTextGround(policy, cover(), text(cover(), id), ground)!) >= 1;
  return { editor, cover, composition, title, reads, commands: createCommands(editor, () => "one"), steps: () => editor.get().history.past.length };
}

test("text pushed onto a darker part of the picture gets a color that reads there, in the same undo step", () => {
  const { editor, cover, composition, title, reads, steps } = open();
  assert.ok(reads(DATE) && reads(REVISION));
  editor.startEditing(title.id);
  for (let end = 5; end <= LONG.length; end += 20) editor.typeText(title.id, LONG.slice(0, end));
  editor.typeText(title.id, LONG);
  assert.ok(text(cover(), REVISION).y > text(composition, REVISION).y + 5, "the details were not pushed, so this tests nothing");
  assert.equal(text(cover(), REVISION).color, "#17241D", "colors change while typing");
  editor.finishEditing(true);
  assert.ok(reads(DATE) && reads(REVISION));
  assert.notEqual(text(cover(), REVISION).color, "#17241D");
  assert.equal(text(cover(), DATE).color, text(cover(), REVISION).color);
  assert.equal(steps(), 1);
  editor.undo();
  assert.deepEqual(cover(), composition);
  editor.redo();
  assert.ok(reads(DATE) && reads(REVISION));
});

test("a color that still reads, locked text and text that could not be read before stay as they are", () => {
  // White was unreadable on the light part from the start.
  const { editor, cover, title } = open((element) => element.id === DATE ? { color: "#FFFFFF" } : element.id === REVISION ? { locked: true } : {});
  editor.commitText([title.id], (element) => ({ ...element, content: { kind: "literal", text: LONG } }));
  assert.equal(text(cover(), DATE).color, "#FFFFFF");
  assert.equal(text(cover(), REVISION).color, "#17241D");
  const band = { color: "#F4F2EC", padding: 1, radius: 0.6 };
  const banded = open(() => ({ highlight: band }));
  banded.editor.commitText([banded.title.id], (element) => ({ ...element, content: { kind: "literal", text: LONG } }));
  assert.ok(text(banded.cover(), DATE).y > text(banded.composition, DATE).y + 5);
  assert.deepEqual([text(banded.cover(), DATE).color, text(banded.cover(), DATE).highlight], ["#17241D", band]);
});

test("moving text by hand, or without pixels, never changes its color", () => {
  const moved = open();
  moved.editor.select([DATE, REVISION]);
  moved.commands.nudge({ x: 0, y: 40 });
  moved.editor.settle();
  assert.equal(text(moved.cover(), DATE).color, "#17241D");
  const blind = open();
  blind.editor.setGround(null);
  blind.editor.commitText([blind.title.id], (element) => ({ ...element, content: { kind: "literal", text: LONG } }));
  assert.equal(text(blind.cover(), DATE).color, "#17241D");
});

test("a new size for the title settles pushed text once, however often the value changes", () => {
  const { editor, reads, title, steps } = open();
  for (const fontSize of [title.fontSize + 4, title.fontSize + 12, title.fontSize + 24]) editor.adjustText("size", [title.id], (element) => ({ ...element, fontSize }));
  editor.settle();
  assert.ok(reads(DATE) && reads(REVISION));
  assert.equal(steps(), 1);
});

test("the thin edge of older AI covers stays on pushed text that only needs another color", () => {
  const { editor, cover, reads, title } = open(() => ({ shadow: "edge" }));
  editor.commitText([title.id], (element) => ({ ...element, content: { kind: "literal", text: LONG } }));
  assert.ok(reads(DATE) && reads(REVISION));
  assert.notEqual(text(cover(), DATE).color, "#17241D");
  assert.deepEqual([text(cover(), DATE).shadow, text(cover(), REVISION).shadow], ["edge", "edge"]);
});
