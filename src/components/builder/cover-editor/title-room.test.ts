import assert from "node:assert/strict";
import test from "node:test";
import { createAICoverComposition, fallbackAICoverLayout } from "@/lib/ai/cover";
import { COVER_GROUND_PX, COVER_GROUND_PX_PER_MM, coverTextGround, coverTextReadability, type CoverGround } from "@/lib/ai/cover-ground";
import { applyCoverTextStyle } from "@/lib/cover-text-styles";
import { findTitle } from "@/lib/cover-text-styles/title";
import { makeSamplePolicy } from "@/lib/store";
import type { CoverComposition, CoverTextElement } from "@/lib/types";
import { settledComposition } from "../cover-editor-state";
import { createCommands } from "./commands";
import { createCoverEditor, currentComposition } from "./editor-store";
import { changeText, inkOf } from "./follow-title";
import { textLayout } from "./text-fit";
import { withTitleInPlace } from "@/lib/stored-cover-title";

const policy = makeSamplePolicy();
const LONG = "Water, Land and Biodiversity Stewardship at Sites";
const DATE = "cover-effective-date", REVISION = "cover-revision", INK = "#17241D";
const text = (cover: CoverComposition, id: string) => cover.elements.find((element) => element.id === id) as CoverTextElement;
const say = (words: string) => (element: CoverTextElement): CoverTextElement => ({ ...element, content: { kind: "literal", text: words } });
const bottom = (cover: CoverComposition, id: string) => { const { y, height } = inkOf(policy, text(cover, id)); return y + height; };
const look = ({ x, y, width, height, fontSize, letterSpacing, color }: CoverTextElement) => ({ x, y, width, height, fontSize, letterSpacing, color });
const looks = (cover: CoverComposition) => cover.elements.map((element) => element.type === "text" ? look(element) : { x: element.x, y: element.y, width: element.width, height: element.height });

/** Light down to `edge` mm and dark under it. */
function halves(edge: number): CoverGround {
  const { width, height } = COVER_GROUND_PX;
  return { width, height, pixels: new Uint8Array(width * height * 3).fill(245).fill(20, Math.round(edge * COVER_GROUND_PX_PER_MM) * width * 3) };
}

/** An AI cover with dark text; its picture turns dark right under the details. */
function open(style = "poster", edge?: number) {
  const made = settledComposition(applyCoverTextStyle(policy, createAICoverComposition(policy, "picture-1", fallbackAICoverLayout()), style, { colours: { letters: INK, accent: INK, second: INK, behind: "#F5F5F5" } }));
  const composition = { ...made, elements: made.elements.map((element) => element.type === "text" && !element.role ? { ...element, color: INK, shadow: false } : element) };
  const editor = createCoverEditor({ doc: { slot: "ai", standard: false, composition }, policy });
  const ground = halves(edge ?? bottom(composition, REVISION) + 1);
  editor.setGround(ground);
  const cover = () => currentComposition(editor.get());
  const { texts } = findTitle(composition);
  const title = texts.find((item) => item.role === "titleLead") ?? texts[0];
  const last = texts.find((item) => item.role === "titleLast")!;
  const reads = (id: string) => coverTextReadability(policy, cover(), coverTextGround(policy, cover(), text(cover(), id), ground)!) >= 1;
  return { editor, cover, composition, title, last, reads, commands: createCommands(editor, () => "one"), steps: () => editor.get().history.past.length, type: (words: string) => editor.commitText([title.id], say(words)) };
}

for (const style of ["poster", "classic"]) test(`a longer title that would run onto the dark part stays near its place (${style})`, () => {
  const { editor, cover, composition, title, last, steps } = open(style);
  const grown = changeText(policy, composition, [title.id], say(LONG));
  assert.ok(bottom(grown, REVISION) > bottom(composition, REVISION) + 10, "it would not have reached the dark part");
  editor.startEditing(title.id);
  for (let end = 1; end <= LONG.length; end += 1) editor.typeText(title.id, LONG.slice(0, end));
  const typed = text(cover(), title.id);
  assert.ok(typed.fontSize < title.fontSize && typed.fontSize >= title.fontSize / 2, `${typed.fontSize} of ${title.fontSize} pt`);
  editor.finishEditing(true);
  assert.deepEqual(look(text(cover(), title.id)), look(typed), "it moved after typing");
  for (const id of [last.id, DATE, REVISION]) assert.ok(Math.abs(bottom(cover(), id) - bottom(composition, id)) < 0.1, `${id} moved`);
  for (const id of [title.id, last.id, DATE, REVISION]) assert.deepEqual([text(cover(), id).color, text(cover(), id).highlight], [text(composition, id).color, text(composition, id).highlight]);
  assert.equal(steps(), 1);
  editor.undo();
  assert.deepEqual(cover(), composition);
});

test("shorter again brings back the size and place it had, however often, also after the title was moved and recolored", () => {
  const { editor, cover, composition, title, commands, type } = open();
  for (const words of [LONG, "Water and Biodiversity", `${LONG} and for Suppliers`, LONG]) type(words);
  const long = looks(cover());
  type("Environmental");
  assert.deepEqual(looks(cover()), looks(composition));
  type(LONG);
  assert.deepEqual(looks(cover()), long);

  editor.commitText([title.id], (element) => ({ ...element, color: "#5A1E10" }));
  editor.select(cover().elements.map(({ id }) => id));
  commands.nudge({ x: 3, y: -10 });
  editor.settle();
  type("Environmental");
  const { x, y, fontSize, color } = text(cover(), title.id);
  assert.deepEqual([x, y, fontSize, color].map((value) => typeof value === "number" ? Math.round(value * 100) / 100 : value), [Math.round((title.x + 3) * 100) / 100, Math.round((title.y - 10) * 100) / 100, title.fontSize, "#5A1E10"]);
});

test("a longer title that can be read where it lands only grows down, as on a cover without a picture", () => {
  const { cover, composition, title, type } = open("poster", 297);
  type(LONG);
  assert.deepEqual(cover(), settledComposition(changeText(policy, composition, [title.id], say(LONG))));
  const plain = settledComposition({ ...composition, background: { ...composition.background, assetId: undefined } });
  const editor = createCoverEditor({ doc: { slot: "manual", standard: false, composition: plain }, policy });
  editor.setGround(halves(bottom(plain, REVISION) + 1));
  editor.commitText([title.id], say(LONG));
  assert.equal(text(currentComposition(editor.get()), title.id).fontSize, title.fontSize);
});

test("a size the user chose is kept, by slider or by handle, and only the colors change", () => {
  for (const way of ["slider", "handle"]) {
    const { editor, cover, title, reads, steps, type } = open();
    const fontSize = title.fontSize - 4;
    if (way === "slider") editor.commitText([title.id], (element) => ({ ...element, fontSize }));
    else {
      editor.showLive({ ...cover(), elements: cover().elements.map((element) => element.id === title.id ? { ...element, fontSize } as CoverTextElement : element) });
      editor.commitLive();
    }
    type(`${LONG} and for Suppliers`);
    assert.equal(text(cover(), title.id).fontSize, fontSize, way);
    assert.ok(reads(DATE) && reads(REVISION), way);
    assert.equal(steps(), 2);
  }
});

test("a new style forgets the size the user chose", () => {
  const { editor, cover, title, commands, type } = open();
  editor.commitText([title.id], (element) => ({ ...element, fontSize: title.fontSize - 4 }));
  commands.letterTitle((at, composition) => applyCoverTextStyle(at, composition, "classic", { colours: { letters: INK, accent: INK, second: INK, behind: "#F5F5F5" } }));
  const styled = text(cover(), title.id).fontSize;
  type(`${LONG} and for Suppliers`);
  assert.ok(text(cover(), title.id).fontSize < styled);
});

test("a title too long to stay grows down from there, in colors that read, never on a band", () => {
  const { cover, composition, title, last, reads, type } = open();
  type(Array.from({ length: 5 }, () => LONG).join(" "));
  assert.ok(bottom(cover(), last.id) > bottom(composition, last.id) + 10);
  assert.ok(reads(last.id) && reads(DATE) && reads(REVISION));
  assert.notEqual(text(cover(), last.id).color, text(composition, last.id).color);
  for (const id of [title.id, last.id]) assert.equal(text(cover(), id).highlight, undefined);
  type("Environmental");
  assert.deepEqual(looks(cover()), looks(composition));
});

test("lines right under the dates make room too, on a cover with a picture", () => {
  const { composition, title } = open();
  const revision = text(composition, REVISION);
  const number: CoverTextElement = { ...revision, id: "number", groupId: undefined, y: revision.y + revision.height + 1, content: { kind: "binding", binding: "documentNumber" } };
  const footer: CoverTextElement = { ...number, id: "footer", y: 280 };
  const cover = { ...composition, elements: [...composition.elements, number, footer] };
  const grown = changeText(policy, cover, [title.id], say(LONG));
  const by = text(grown, REVISION).y - revision.y;
  assert.ok(by > 10);
  assert.ok(Math.abs(text(grown, "number").y - number.y - by) < 0.01);
  assert.equal(text(grown, "footer").y, footer.y);
});

test("a cover made for a shorter title takes this one in its place", () => {
  const { composition, title, last } = open();
  assert.equal(withTitleInPlace(policy, composition), composition);
  const other = { ...composition, elements: composition.elements.map((element) => element.id === title.id ? say(LONG)(title) : element) };
  const placed = withTitleInPlace(policy, other);
  const after = text(placed, title.id);
  assert.ok(after.fontSize < title.fontSize && textLayout(policy, after).contentHeightMm <= after.height + 0.1);
  assert.ok(bottom(placed, title.id) <= text(placed, last.id).y + 2);
  assert.ok(Math.abs(bottom(placed, REVISION) - bottom(composition, REVISION)) < 0.1);
});
