import assert from "node:assert/strict";
import test from "node:test";
import { COVER_DETAILS_GROUP_ID } from "@/lib/cover-composition";
import { coverGallery } from "@/lib/cover-gallery";
import { applyCoverTextStyle, coverTextStyles } from "@/lib/cover-text-styles";
import { findTitle } from "@/lib/cover-text-styles/title";
import { makeSamplePolicy } from "@/lib/store";
import type { CoverComposition, CoverElement, CoverTextElement } from "@/lib/types";
import { standardDoc } from "./documents";
import { changeText, inkOf, TITLE_READABLE_PT } from "./follow-title";
import { textLayout } from "./text-fit";

const policy = makeSamplePolicy();
const LONG = "Environmental, water and land stewardship policy for every site and supplier";
const say = (text: string) => (element: CoverTextElement): CoverTextElement => ({ ...element, content: { kind: "literal", text } });
const texts = (composition: CoverComposition) => findTitle(composition).texts;
const biggest = (composition: CoverComposition) => [...texts(composition)].sort((a, b) => b.fontSize - a.fontSize)[0];
const details = (composition: CoverComposition) => composition.elements.filter((element) => element.groupId === COVER_DETAILS_GROUP_ID && element.visible);
const areaOf = (element: CoverElement) => element.type === "text" ? inkOf(policy, element) : element;
const covers: [string, CoverComposition][] = [
  ["standard", standardDoc(policy).composition],
  ...coverGallery(policy).map((design) => [design.id, design.build()] as [string, CoverComposition]),
];

function overlap(left: CoverElement, right: CoverElement): boolean {
  if (left.rotation || right.rotation) return false;
  const a = areaOf(left), b = areaOf(right);
  return a.x < b.x + b.width - 0.2 && b.x < a.x + a.width - 0.2 && a.y < b.y + b.height - 0.2 && b.y < a.y + a.height - 0.2;
}

test("a longer title never runs over the rest of the title or the detail lines, in any style on any cover", () => {
  const wrong: string[] = [];
  for (const [name, cover] of covers) for (const style of coverTextStyles) {
    const before = applyCoverTextStyle(policy, cover, style.id);
    const title = biggest(before);
    const after = changeText(policy, before, [title.id], say(LONG));
    const typed = after.elements.find((element) => element.id === title.id) as CoverTextElement;
    const others = [...texts(after), ...details(after)].filter((element) => element.id !== title.id);
    for (const other of others) {
      const was = before.elements.find((element) => element.id === other.id)!;
      if (overlap(typed, other) && !overlap(title, was)) wrong.push(`${name}/${style.id}: over ${other.id}`);
    }
    const bottom = (element: CoverElement) => areaOf(element).y + areaOf(element).height;
    const allowed = Math.max(291, ...before.elements.filter((e) => e.visible).map(bottom));
    for (const element of [typed, ...others]) if (!element.rotation && bottom(element) > allowed + 0.2) wrong.push(`${name}/${style.id}: ${element.id} off the page (${bottom(element).toFixed(0)})`);
    if (typed.fontSize < Math.min(title.fontSize, TITLE_READABLE_PT)) wrong.push(`${name}/${style.id}: ${typed.fontSize} pt`);
  }
  assert.deepEqual(wrong, []);
});

test("typing there and back leaves every layer where it was", () => {
  const drifted: string[] = [];
  for (const [name, cover] of covers) for (const style of coverTextStyles) {
    const before = applyCoverTextStyle(policy, cover, style.id);
    for (const title of texts(before)) if (JSON.stringify(changeText(policy, before, [title.id], (element) => element)) !== JSON.stringify(before)) drifted.push(`${name}/${style.id}/${title.id}`);
  }
  assert.deepEqual(drifted, []);
});

test("layers placed elsewhere and locked layers stay put", () => {
  const standard = standardDoc(policy).composition;
  const [title] = texts(standard);
  const mine: CoverElement = { id: "mine", name: "Mine", type: "shape", shape: "rectangle", x: 150, y: 270, width: 20, height: 5, rotation: 0, opacity: 1, visible: true, locked: false, fill: "#000000" } as CoverElement;
  const locked = details(standard)[0];
  const before = { ...standard, elements: [...standard.elements.map((element) => element === locked ? { ...element, locked: true } : element), mine] };
  const after = changeText(policy, before, [title.id], say(LONG));
  const place = (composition: CoverComposition, id: string) => { const { x, y } = composition.elements.find((element) => element.id === id)!; return [x, y]; };
  assert.deepEqual(place(after, "mine"), place(before, "mine"));
  assert.deepEqual(place(after, locked.id), place(before, locked.id));
});

test("a title that no longer has room gets smaller, but stays readable", () => {
  const standard = standardDoc(policy).composition;
  const [title] = texts(standard);
  const low = { ...standard, elements: standard.elements.map((element) => element.id === title.id ? { ...element, y: 240 } : element) };
  const typed = changeText(policy, low, [title.id], say(LONG)).elements.find((element) => element.id === title.id) as CoverTextElement;
  assert.ok(typed.fontSize < title.fontSize && typed.fontSize >= TITLE_READABLE_PT, `${typed.fontSize}`);
  assert.ok(typed.y + textLayout(policy, typed).contentHeightMm <= 285.1);
});
