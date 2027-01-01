import assert from "node:assert/strict";
import { test } from "node:test";
import { createAICoverComposition, fallbackAICoverLayout } from "./ai/cover";
import { COVER_GROUND_PX, coverTextGround, coverTextReadability, type CoverGround } from "./ai/cover-ground";
import { toAuthoredCover } from "./authored-cover";
import { COVER_HEIGHT_MM, COVER_WIDTH_MM, coverFontHasBold, coverFontTakesOutline, coverTextValue, getCoverTextPresentation, normalizeCoverComposition } from "./cover-composition";
import { coverGallery } from "./cover-gallery";
import { coverContrast } from "./cover-gallery/palettes";
import { TALL_LINE, coverHighlightBands, coverLetterMetrics, coverTextLines, hasTallMarks, resolveCoverTextLayout } from "./cover-renderer";
import { applyCoverTextLook, applyCoverTextSet, coverTextLooks, coverTextLooksFor, isLookText } from "./cover-text-looks";
import { LOOK_FOR_STYLE } from "./cover-text-looks/looks";
import { applyCoverTextStyle, coverTextStyles } from "./cover-text-styles";
import { makeSamplePolicyForType } from "./sample-policies";
import type { CoverComposition, CoverElement, CoverTextElement, Policy } from "./types";

const MM = 25.4 / 72;
const policy = makeSamplePolicyForType("environmental");
const DETAILS = ["cover-effective-date", "cover-revision"];
const LONG = "Suppliers, contractors and visitors follow the same rules as our own people, at every site and in every country where we work. ".repeat(3).slice(0, 300);

const text = (id: string, value: string, extra: Partial<CoverTextElement> = {}): CoverElement => ({
  id, type: "text", x: 20, y: 230, width: 90, height: 6, rotation: 0, opacity: 1, zIndex: 50, visible: true, locked: false, aspectLocked: false,
  content: { kind: "literal", text: value }, fontFamily: "Arial", fontSize: 12, color: "#17241D", bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2, letterSpacing: 0, ...extra,
} as CoverElement);
const withLayers = (composition: CoverComposition, ...added: CoverElement[]) => normalizeCoverComposition({ ...composition, elements: [...composition.elements, ...added] })!;
const only = (background: string, ...elements: CoverElement[]) => normalizeCoverComposition({ schemaVersion: 1, authored: true, sourceTemplateId: "custom", background: { color: background, fit: "cover", focalPoint: { x: 50, y: 50 } }, elements })!;
const texts = (composition: CoverComposition) => composition.elements.filter(isLookText(composition));
const byId = (composition: CoverComposition, id: string) => composition.elements.find((element) => element.id === id) as CoverTextElement;
const layout = (element: CoverTextElement, at = policy) => resolveCoverTextLayout(coverTextValue(at, element), element, { authored: true, sourceTemplateId: "custom" });

const standard = toAuthoredCover(policy);
const COVERS: Record<string, CoverComposition> = {
  standard,
  ...Object.fromEntries(coverGallery(policy).map((design) => [design.id, design.build()])),
  ai: createAICoverComposition(policy, "artwork", fallbackAICoverLayout()),
  dark: normalizeCoverComposition({ ...standard, background: { ...standard.background, color: "#10242B" }, elements: standard.elements.map((element) => element.type === "text" ? { ...element, color: "#F5F3EC" } : element) })!,
  edited: withLayers(standard,
    text("note", "Draft for review", { groupId: "mine", name: "My note", opacity: 0.8 }), text("turned", "Site copy", { rotation: -90, x: 150, y: 200, width: 40 }),
    text("right", "Approved by the board of directors", { align: "right", x: 110, y: 240, width: 80 }), text("middle", "Second edition", { align: "center", x: 65, y: 260, width: 80, underline: true }), text("heading", "Working together", { y: 200, width: 140, height: 13, fontSize: 30 })),
};

/** Only the lettering may differ. */
const FIXED = ["id", "type", "content", "align", "verticalAlign", "rotation", "opacity", "groupId", "name", "role", "locked", "visible", "zIndex", "y", "height"] as const;

function area(element: CoverTextElement, at = policy) {
  const drawn = layout(element, at);
  const em = element.fontSize * MM;
  const { capital, bottom } = coverLetterMetrics(element.fontFamily);
  const bands = coverHighlightBands(element, drawn);
  const lines = coverTextLines(element, drawn).filter((line) => line.text.trim());
  const boxes = bands.length ? bands : lines.map((line) => ({ x: line.x, width: line.width, y: line.baseline - capital * em, height: capital * em + (line.text === line.text.toUpperCase() ? 0 : bottom * 0.7 * em) }));
  return boxes.map((box) => ({ x: element.x + box.x, right: element.x + box.x + box.width, y: element.y + box.y, bottom: element.y + box.y + box.height }));
}

function checkText(before: CoverTextElement, after: CoverTextElement, label: string, at = policy) {
  for (const key of FIXED) assert.deepEqual(after[key], before[key], `${label}: ${key} changed`);
  const [was, now] = [layout(before, at), layout(after, at)];
  assert.ok(now.lines.length <= was.lines.length, `${label}: takes more lines`);
  assert.ok(now.contentHeightMm <= Math.max(before.height, was.contentHeightMm) + 0.02, `${label}: grows to ${now.contentHeightMm}`);
  const words = (lines: string[]) => lines.join(" ").split(/\s+/).filter(Boolean).length;
  assert.equal(words(now.lines), words([coverTextValue(at, after)]), `${label}: a word is cut`);
  const prints = getCoverTextPresentation(after, { authored: true, sourceTemplateId: "custom" });
  assert.equal(after.bold, after.bold && coverFontHasBold(after.fontFamily), `${label}: fake bold`);
  if (after.outline) assert.ok(coverFontTakesOutline(after.fontFamily) && prints.hollow, `${label}: the outline does not print`);
  if (after.gradient || after.outline || after.offsetShadow) assert.ok(after.fontSize >= 24, `${label}: ${after.fontSize} pt is less than Word was seen to print`);
  assert.ok(after.fontSize >= Math.min(7.5, before.fontSize), `${label}: ${after.fontSize} pt`);
  if (!after.rotation) for (const box of area(after, at)) assert.ok(box.x >= 0 && box.right <= COVER_WIDTH_MM && box.y >= 0 && box.bottom <= COVER_HEIGHT_MM, `${label}: leaves the page`);
}

test("there are about twelve looks, and at least eight are for small text", () => {
  assert.ok(coverTextLooks.length >= 12 && coverTextLooks.length <= 16);
  assert.equal(new Set(coverTextLooks.map(({ id }) => id)).size, coverTextLooks.length);
  assert.equal(new Set(coverTextLooks.map(({ name }) => name)).size, coverTextLooks.length);
  for (const size of [9, 11, 14]) {
    const cover = only("#FFFFFF", text("one", "Effective date: 15-01-2025", { fontSize: size, lineHeight: 1.4, height: size * MM * 1.4 }));
    assert.ok(coverTextLooksFor(policy, cover, ["one"]).length >= 8, `${size} pt: ${coverTextLooksFor(policy, cover, ["one"]).map(({ id }) => id)}`);
  }
  const small = coverTextLooks.filter(({ minPt }) => !minPt).map(({ id }) => id);
  for (const { id } of coverTextStyles) assert.ok(small.includes(LOOK_FOR_STYLE[id]), `${id} has no look for small text`);
});

for (const [name, cover] of Object.entries(COVERS)) {
  test(`every look on every text of the ${name} cover`, () => {
    let used = 0;
    for (const before of texts(cover).filter((element) => element.visible)) for (const look of coverTextLooksFor(policy, cover, [before.id])) {
      used += 1;
      const label = `${before.id} / ${look.id}`;
      const after = applyCoverTextLook(policy, cover, [before.id], look.id);
      assert.deepEqual(normalizeCoverComposition(after), after, label);
      assert.deepEqual(after.elements.map(({ id }) => id), cover.elements.map(({ id }) => id), label);
      for (const element of cover.elements) if (element.id !== before.id) assert.deepEqual(byId(after, element.id), element, `${label}: ${element.id} changed`);
      const made = byId(after, before.id);
      checkText(before, made, label);
      assert.equal(made.fontFamily, look.face.font);
      if (made.highlight) assert.ok(coverContrast(made.color, made.highlight.color) >= 4.5, `${label}: ${made.color} on its band`);
    }
    assert.ok(used >= 8);
  });
}

test("on a plain ground every look reads, light or dark", () => {
  for (const ground of ["#FFFFFF", "#F6F3EA", "#10242B", "#808080", "#C04040", "#F2C14E"]) for (const fontSize of [9, 12, 30]) {
    const cover = only(ground, text("one", "Northstar Industries", { fontSize, height: fontSize * MM * 1.3, lineHeight: 1.3, width: 150 }));
    for (const look of coverTextLooksFor(policy, cover, ["one"])) {
      const made = byId(applyCoverTextLook(policy, cover, ["one"], look.id), "one");
      const under = made.highlight?.color ?? ground;
      for (const ink of made.outline ? [made.outline.color] : made.gradient ? [made.gradient.from, made.gradient.to] : [made.color]) {
        assert.ok(coverContrast(ink, under) >= (made.fontSize >= 18 ? 3 : 4.5), `${look.id} at ${made.fontSize} pt: ${ink} on ${under}`);
      }
    }
  }
});

test("the date and the revision never touch, not with bands and not in any line height", () => {
  for (const lineHeight of [1.2, 1.35, 1.5]) for (const [name, cover] of Object.entries(COVERS)) {
    const [date, revision] = DETAILS.map((id) => byId(cover, id));
    if (!date?.visible || !revision?.visible) continue;
    const row = Math.ceil(date.fontSize * MM * lineHeight * 100 + 1) / 100;
    const stacked = { ...cover, elements: cover.elements.map((element) => element === date ? { ...date, lineHeight, height: row } : element === revision ? { ...revision, lineHeight, height: row, x: date.x, y: date.y + row } : element) } as CoverComposition;
    for (const look of coverTextLooksFor(policy, stacked, DETAILS)) {
      const after = applyCoverTextLook(policy, stacked, DETAILS, look.id);
      const [first, second] = DETAILS.map((id) => byId(after, id));
      assert.ok(area(second)[0].y - area(first)[0].bottom > 0, `${name} / ${look.id} / ${lineHeight}: they touch`);
      assert.equal(first.color, second.color, `${look.id}: two colours`);
      assert.equal(first.fontSize, second.fontSize);
    }
  }
});

test("several texts keep their sizes relative to each other, and a locked one stays", () => {
  const cover = only("#FFFFFF", text("a", "Northstar Industries and Partners International Holding Limited", { fontSize: 24, height: 12, width: 175 }), text("b", "Annual edition", { y: 250, fontSize: 12 }), text("c", "Do not touch", { y: 262, locked: true }));
  for (const look of coverTextLooksFor(policy, cover, ["a", "b", "c"])) {
    const after = applyCoverTextLook(policy, cover, ["a", "b", "c"], look.id);
    const share = byId(after, "a").fontSize / byId(after, "b").fontSize;
    assert.ok(Math.abs(share - 2) < 0.16, `${look.id}: ${share}`);
    assert.deepEqual(byId(after, "c"), byId(cover, "c"));
    checkText(byId(cover, "a"), byId(after, "a"), look.id);
  }
  assert.equal(applyCoverTextLook(policy, cover, ["c"], "wide"), cover);
  assert.deepEqual(coverTextLooksFor(policy, cover, ["c"]), []);
});

test("long, empty and typed-in-capitals texts", () => {
  const cover = only("#FFFFFF", text("long", LONG, { width: 100, height: 40, fontSize: 11 }), text("empty", "", { y: 100 }), text("caps", "ACME LTD", { y: 60, fontSize: 40, height: 18, width: 150 }), text("word", "Donaudampfschifffahrtsgesellschaftskapitaen", { y: 120, width: 60 }));
  const looks = coverTextLooksFor(policy, cover, ["long"]);
  assert.ok(looks.length >= 5, looks.map(({ id }) => id).join());
  for (const look of looks) checkText(byId(cover, "long"), byId(applyCoverTextLook(policy, cover, ["long"], look.id), "long"), look.id);
  for (const look of coverTextLooksFor(policy, cover, ["empty"])) assert.equal(byId(applyCoverTextLook(policy, cover, ["empty"], look.id), "empty").fontFamily, look.face.font);
  assert.ok(!coverTextLooksFor(policy, cover, ["caps"]).some(({ id }) => id === "script"), "joined letters in capitals");
  for (const look of coverTextLooksFor(policy, cover, ["word"])) applyCoverTextLook(policy, cover, ["word"], look.id);
});

test("text does not grow into what stands beside it, or out of the panel it is on", () => {
  const panel = { ...text("panel", ""), type: "shape", shape: "rectangle", x: 18, y: 58, width: 62, height: 14, fill: "#1F5140", stroke: null, strokeWidth: 0, cornerRadius: 0, zIndex: 1 } as unknown as CoverElement;
  const cover = only("#FFFFFF", panel, text("left", "Effective date: 15-01-2025", { x: 20, y: 100, width: 47 }), text("beside", "Revision no.: 01", { x: 72, y: 100, width: 40 }), text("on", "Effective date: 15-01-2025", { x: 22, y: 62, width: 47, color: "#FFFFFF" }));
  for (const look of coverTextLooksFor(policy, cover, ["left"])) assert.ok(Math.max(...area(byId(applyCoverTextLook(policy, cover, ["left"], look.id), "left")).map((box) => box.right)) < 72, look.id);
  for (const look of coverTextLooksFor(policy, cover, ["on"])) {
    const made = byId(applyCoverTextLook(policy, cover, ["on"], look.id), "on");
    assert.ok(Math.max(...area(made).map((box) => box.right)) <= 80, look.id);
    if (!made.highlight) assert.ok(coverContrast(made.color, "#1F5140") >= 4.5, `${look.id}: ${made.color} on the panel`);
  }
});

test("a look clears what the last one drew", () => {
  const cover = COVERS.edited;
  for (const first of ["outline", "gradient", "retro", "label", "marker"]) {
    const after = byId(applyCoverTextLook(policy, applyCoverTextLook(policy, cover, ["heading"], first), ["heading"], "clean"), "heading");
    for (const effect of ["gradient", "outline", "hollow", "offsetShadow", "shadow", "highlight", "uppercase"] as const) assert.equal(after[effect], undefined, `${first}: ${effect}`);
  }
});

test("over a picture layer the text keeps its light or dark tone", () => {
  const picture = { ...text("picture", ""), type: "image", assetId: "photo", fit: "cover", focalPoint: { x: 50, y: 50 }, altText: "", x: 10, y: 50, width: 120, height: 80, zIndex: 1 } as unknown as CoverElement;
  for (const [color, dark] of [["#FFFFFF", false], ["#101418", true]] as const) {
    const cover = only("#FFFFFF", picture, text("on", "Effective date: 15-01-2025", { x: 20, y: 80, color }));
    for (const look of coverTextLooksFor(policy, cover, ["on"])) {
      const made = byId(applyCoverTextLook(policy, cover, ["on"], look.id), "on");
      if (!made.highlight) assert.equal(coverContrast(made.color, "#FFFFFF") > coverContrast(made.color, "#000000"), dark, `${look.id}: ${made.color}`);
    }
  }
});

/** A page of pixels, by the colour at each millimetre. */
function pixels(colour: (x: number, y: number) => readonly [number, number, number]): CoverGround {
  const { width, height } = COVER_GROUND_PX;
  const data = new Uint8Array(width * height * 3);
  for (let row = 0; row < height; row += 1) for (let column = 0; column < width; column += 1) data.set(colour(column / 4, row / 4), (row * width + column) * 3);
  return { width, height, pixels: data };
}
const GROUNDS = {
  "half dark": pixels((x) => x < 45 ? [16, 36, 43] : [238, 236, 226]),
  middle: pixels(() => [128, 132, 126]),
  checks: pixels((x, y) => (Math.floor(x / 4) + Math.floor(y / 4)) % 2 ? [244, 241, 232] : [18, 50, 74]),
  dark: pixels((x, y) => [10, 24 + Math.round(y / 12), 40]),
};

test("with the real pixels every look reads on them, whatever the layers suggest", () => {
  const cover = COVERS.ai;
  let bands = 0;
  for (const [name, ground] of Object.entries(GROUNDS)) for (const look of coverTextLooksFor(policy, cover, DETAILS)) for (const colours of [undefined, { letters: "#808080", accent: "#7A8A80", second: "#FFFFFF" }]) {
    const after = applyCoverTextLook(policy, cover, DETAILS, look.id, { ground, colours });
    for (const id of DETAILS) {
      const made = byId(after, id);
      assert.ok(coverTextReadability(policy, after, coverTextGround(policy, after, made, ground)!) >= 1, `${name} / ${look.id} / ${id}: ${made.color}`);
      if (made.highlight && !["marker", "label"].includes(look.id)) bands += 1;
    }
    assert.ok(area(byId(after, DETAILS[1]))[0].y > area(byId(after, DETAILS[0]))[0].bottom, `${name} / ${look.id}: bands touch`);
  }
  assert.ok(bands > 0, "nothing needed the calm band");
});

test("a set styles the title and every other text that shows and is free", () => {
  for (const [name, cover] of Object.entries(COVERS)) for (const { id } of coverTextStyles) {
    const label = `${name} / ${id}`;
    const alone = applyCoverTextStyle(policy, cover, id);
    const after = applyCoverTextSet(policy, cover, id);
    const title = (composition: CoverComposition) => composition.elements.filter((element) => element.role).map((element) => ({ ...element, zIndex: 0 }));
    assert.deepEqual(title(after), title(alone), `${label}: another title`);
    for (const before of texts(alone).filter((element) => element.visible)) {
      const made = byId(after, before.id);
      checkText(before, made, `${label} / ${before.id}`);
      assert.ok([coverTextLooks.find((look) => look.id === LOOK_FOR_STYLE[id])!.face.font, "Public Sans"].includes(made.fontFamily), `${label} / ${before.id}: ${made.fontFamily}`);
    }
  }
});

test("a set leaves locked text alone, works without a title and can take a few texts only", () => {
  const lock = (id: string) => ({ ...standard, elements: standard.elements.map((element) => element.id === id ? { ...element, locked: true } : element) });
  const lockedTitle = applyCoverTextSet(policy, lock("cover-policy-title"), "poster");
  assert.deepEqual(byId(lockedTitle, "cover-policy-title"), byId(lock("cover-policy-title"), "cover-policy-title"));
  assert.equal(byId(lockedTitle, "cover-revision").fontFamily, "Oswald");
  assert.equal(byId(applyCoverTextSet(policy, lock("cover-revision"), "poster"), "cover-revision").fontFamily, byId(standard, "cover-revision").fontFamily);
  const untitled = { ...standard, elements: standard.elements.filter(({ id }) => id !== "cover-policy-title") };
  const set = applyCoverTextSet(policy, untitled, "poster");
  assert.equal(set.elements.length, untitled.elements.length);
  assert.equal(byId(set, "cover-effective-date").fontFamily, "Oswald");
  const some = applyCoverTextSet(policy, standard, "poster", { ids: ["cover-revision"] });
  assert.equal(byId(some, "cover-revision").fontFamily, "Oswald");
  assert.deepEqual(byId(some, "cover-company-name"), byId(standard, "cover-company-name"));
});

test("an unknown look, a cover that is not authored and the title itself come back unchanged", () => {
  assert.equal(applyCoverTextLook(policy, standard, DETAILS, "nope"), standard);
  const legacy = { ...standard, authored: undefined };
  assert.equal(applyCoverTextLook(policy, legacy, DETAILS, "wide"), legacy);
  assert.equal(applyCoverTextLook(policy, standard, ["cover-policy-title"], "wide"), standard);
  const elsewhere: Policy = { ...policy, company: { ...policy.company, revNum: "" } };
  assert.equal(byId(applyCoverTextLook(elsewhere, standard, DETAILS, "wide"), "cover-revision").fontFamily, "Lato", "an empty line follows, for when it is filled in");
});

const HINDI = "\u092A\u0930\u094D\u092F\u093E\u0935\u0930\u0923 \u0928\u0940\u0924\u093F", GUJARATI = "\u0AA4\u0ABE\u0AB0\u0AC0\u0A96 \u0AB8\u0ACD\u0AB5\u0AC0\u0A95\u0AC3\u0AA4\u0ABF";

test("Hindi and Gujarati keep their size, and rows as tall as their marks and no space between letters, in every look and set", () => {
  for (const value of [HINDI, GUJARATI]) for (const look of coverTextLooks) {
    const cover = only("#FFFFFF", text("a", value, { fontSize: 30, lineHeight: 1.4, height: 15, width: 150 }), text("b", value, { y: 100, fontSize: 14, lineHeight: 1.4, height: 7 }));
    for (const id of ["a", "b"]) {
      const after = applyCoverTextLook(policy, cover, [id], look.id);
      if (after === cover) continue;
      const { fontSize, lineHeight, letterSpacing } = byId(after, id);
      assert.ok(Math.abs(fontSize - byId(cover, id).fontSize) <= 0.5, `${look.id}: ${fontSize} pt`);
      assert.ok(lineHeight >= TALL_LINE, `${look.id}: line height ${lineHeight}`);
      assert.equal(letterSpacing, 0, look.id);
    }
  }
  const typed = { ...standard, elements: standard.elements.map((element) => element.id === "cover-policy-title" ? { ...element, content: { kind: "literal", text: HINDI } } as CoverElement : element) };
  for (const { id } of coverTextStyles) for (const element of applyCoverTextSet(policy, typed, id).elements) {
    if (element.type !== "text" || !hasTallMarks(coverTextValue(policy, element))) continue;
    assert.ok(element.lineHeight >= TALL_LINE, `${id}: line height ${element.lineHeight}`);
    assert.equal(element.letterSpacing, 0, id);
  }
});

test("letters a font borrows are measured in the font that draws them", () => {
  const sizeOf = (value: string) => byId(applyCoverTextLook(policy, only("#FFFFFF", text("a", value, { fontSize: 20, lineHeight: 1.6, height: 12, width: 170 })), ["a"], "handwritten"), "a").fontSize;
  assert.ok(sizeOf("Working together") > sizeOf(`Working ${HINDI}`));
  assert.ok(sizeOf(`Working ${HINDI}`) > sizeOf(HINDI));
});
