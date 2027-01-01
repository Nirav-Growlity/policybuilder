import assert from "node:assert/strict";
import { test } from "node:test";
import { COVER_GROUND_PX, coverTextGround, coverTextReadability, type CoverGround } from "../ai/cover-ground";
import { COVER_HEIGHT_MM, COVER_WIDTH_MM, coverTextValue, normalizeCoverComposition } from "../cover-composition";
import { coverGallery } from "../cover-gallery";
import { elementBounds } from "../cover-text-styles/kit";
import { makeSamplePolicyForType } from "../sample-policies";
import type { CoverComposition, CoverElement, CoverShapeElement, CoverTextElement, Policy } from "../types";
import { TEMPLATE_LAYOUT_ID, pictureCover, pictureGround, pictureLayouts, savedOnPicture } from "./on-picture";
import { measureText } from "./picture-stack";
import { quietPlaces } from "./quiet-places";

const LOGO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpS9gAAAABJRU5ErkJggg==";
const LONG_TITLE = "Prevention of Sexual Harassment at the Workplace and Grievance Redressal Policy";
const PICTURE = "/api/policycraft/cover-assets/picture-1";

/** A picture made of 4 mm tiles in clashing colours, with a plain part at `quiet`. */
function picture(plain: [number, number, number], quiet: (x: number, y: number) => boolean): CoverGround {
  const { width, height } = COVER_GROUND_PX;
  const pixels = new Uint8Array(width * height * 3);
  const tiles = [[24, 60, 48], [230, 205, 120], [200, 60, 40], [245, 245, 240], [20, 30, 70]];
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const colour = quiet(x / 4, y / 4) ? plain : tiles[(Math.floor(x / 16) * 7 + Math.floor(y / 16) * 3 + Math.floor(x / 16) * Math.floor(y / 16)) % 5];
    pixels.set(colour, (y * width + x) * 3);
  }
  return { width, height, pixels };
}

/** The same picture with someone's face in it. */
function withFace(ground: CoverGround, { x, y, width, height }: Area): CoverGround {
  const pixels = ground.pixels.slice();
  for (let row = Math.round(y * 4); row < (y + height) * 4; row += 1) for (let column = Math.round(x * 4); column < (x + width) * 4; column += 1) {
    if (((column / 4 - x) / width - 0.5) ** 2 + ((row / 4 - y) / height - 0.5) ** 2 <= 0.25) pixels.set([205, 150, 120], (row * ground.width + column) * 3);
  }
  return { ...ground, pixels };
}

const PICTURES: Record<string, CoverGround> = {
  "light at the top": picture([240, 244, 246], (_, y) => y < 170),
  "dark at the top": picture([16, 36, 44], (_, y) => y < 170),
  "quiet on the right": picture([238, 236, 228], (x) => x > 85),
  "quiet below": picture([20, 40, 90], (_, y) => y > 150),
  "busy all over": picture([0, 0, 0], () => false),
};

const base = makeSamplePolicyForType("environmental");
const withCompany = (company: Partial<Policy["company"]>): Policy => ({ ...base, company: { ...base.company, ...company } });

function aiCover(title?: string, extra: Partial<CoverComposition> = {}): CoverComposition {
  return normalizeCoverComposition({
    schemaVersion: 1, sourceTemplateId: "ai-generated", authored: true, madeFrom: { look: "x1", picture: "picture-1" },
    background: { color: "#123456", assetId: PICTURE, fit: "cover", focalPoint: { x: 30, y: 60 }, overlay: { color: "#000000", opacity: 0.1, from: "full" } },
    elements: [{ id: "cover-policy-title", type: "text", role: "title", x: 20, y: 60, width: 170, height: 40, rotation: 0, opacity: 1, zIndex: 0, visible: true, locked: false, aspectLocked: false, content: title ? { kind: "literal", text: title } : { kind: "binding", binding: "policyTitle" }, fontFamily: "Inter", fontSize: 40, color: "#FFFFFF", bold: true, italic: false, underline: false, align: "left", lineHeight: 1.1, letterSpacing: 0 }],
    ...extra,
  })!;
}

type Area = { x: number; y: number; width: number; height: number };
const isText = (element: CoverElement): element is CoverTextElement => element.type === "text";
const printed = (policy: Policy, composition: CoverComposition) => composition.elements.filter((element) => element.type === "logo" || (isText(element) && coverTextValue(policy, element)));

/** What a layer covers when it is printed. */
function inked(policy: Policy, element: CoverElement): Area {
  if (!isText(element)) return elementBounds(element);
  const { width, height } = measureText(policy, element);
  const free = element.width - width;
  return { x: element.x + (element.align === "right" ? free : element.align === "center" ? free / 2 : 0), y: element.y, width, height };
}

function assertGood(policy: Policy, ground: CoverGround | null, composition: CoverComposition, source: CoverComposition, label: string) {
  assert.deepEqual(composition.background, source.background, `${label}: the picture changed`);
  assert.equal(composition.sourceTemplateId, "ai-generated", label);
  assert.equal(composition.authored, true, label);
  assert.deepEqual(composition.madeFrom, source.madeFrom, label);
  const layers = printed(policy, composition).map((element) => ({ element, area: inked(policy, element) }));
  for (const { element, area } of layers) {
    assert.ok(area.x >= 8 && area.y >= 8 && area.x + area.width <= COVER_WIDTH_MM - 8 && area.y + area.height <= COVER_HEIGHT_MM - 8, `${label}: ${element.id} leaves the margins ${JSON.stringify(area)}`);
  }
  const accents = composition.elements.filter((element) => element.role === "titleAccent" && element.name !== "Bar").map((element) => ({ element, area: elementBounds(element) }));
  layers.forEach((first, index) => [...layers.slice(index + 1), ...accents].forEach((second) => {
    const across = Math.min(first.area.x + first.area.width, second.area.x + second.area.width) - Math.max(first.area.x, second.area.x);
    const down = Math.min(first.area.y + first.area.height, second.area.y + second.area.height) - Math.max(first.area.y, second.area.y);
    assert.ok(across <= 0.1 || down <= 0.1, `${label}: ${first.element.id} and ${second.element.id} overlap`);
  }));
  const panel = composition.elements.find((element): element is CoverShapeElement => element.id === "cover-panel");
  if (panel) assert.ok(panel.width * panel.height <= 214 * 101 && panel.width * panel.height <= COVER_WIDTH_MM * COVER_HEIGHT_MM * 0.36, `${label}: the panel hides too much of the picture`);
  if (!ground) return;
  for (const element of composition.elements.filter(isText)) {
    const under = coverTextGround(policy, composition, element, ground);
    if (under) assert.ok(coverTextReadability(policy, composition, under) >= 0.99, `${label}: ${element.id} is hard to read`);
  }
}

const TITLES = { normal: undefined, "one word": "Ethics", long: LONG_TITLE };
const COMPANIES: Partial<Policy["company"]>[] = [{}, { companyLogo: LOGO }, { effectiveDate: "", reviewDate: "", docNum: "" }, { name: "Northern Coastal Speciality Chemicals Limited" }];

for (const [index, [name, ground]] of Object.entries(PICTURES).entries()) {
  test(`every layout keeps the picture and reads on it: ${name}`, () => {
    for (const [turn, [kind, title]] of Object.entries(TITLES).entries()) {
      const policy = withCompany(COMPANIES[(index + turn) % COMPANIES.length]);
      const cover = aiCover(title);
      const layouts = pictureLayouts(policy, pictureCover(policy, cover)!, ground, cover);
      assert.equal(layouts.length, 13);
      for (const [at, layout] of layouts.entries()) {
        const palette = layout.palettes[(at + turn) % layout.palettes.length].id;
        const composition = layout.build(palette);
        const label = `${name}, ${kind} title, ${layout.id}/${palette}`;
        assertGood(policy, ground, composition, cover, label);
        const [text] = composition.elements.filter((element) => element.role === "title");
        assert.ok(isText(text) && coverTextValue(policy, text) === (title ?? "Environmental Policy"), label);
        // The words are the policy's own until somebody types others.
        assert.equal(text.content.kind, title ? "literal" : "binding", label);
        assert.deepEqual(["cover-effective-date", "cover-revision"].filter((id) => !composition.elements.some((element) => element.id === id)), [], label);
        assert.equal(composition.elements.some((element) => element.id === (policy.company.companyLogo ? "cover-logo" : "cover-company-name")), true, label);
      }
    }
  });
}

test("on a quiet picture only the designs that are about a panel have one, and on a busy one all do", () => {
  const cover = aiCover();
  const panels = (ground: CoverGround) => pictureLayouts(base, pictureCover(base, cover)!, ground, cover).filter((layout) => layout.build().elements.some((element) => element.id === "cover-panel")).map(({ id }) => id);
  assert.deepEqual(panels(PICTURES["light at the top"]), ["framed", "dark", "photo"]);
  assert.equal(panels(PICTURES["busy all over"]).length, 13);
});

test("the text goes where the picture is quiet", () => {
  const cover = aiCover();
  const centre = (ground: CoverGround, id: string) => {
    const title = pictureLayouts(base, pictureCover(base, cover)!, ground, cover).find((layout) => layout.id === id)!.build().elements.find((element) => element.role === "title")!;
    return inked(base, title);
  };
  for (const id of [TEMPLATE_LAYOUT_ID, "swiss", "horizon"]) {
    assert.ok(centre(PICTURES["quiet on the right"], id).x >= 85, id);
    assert.ok(centre(PICTURES["quiet below"], id).y >= 150, id);
    const title = centre(PICTURES["light at the top"], id);
    assert.ok(title.y + title.height <= 170, id);
  }
});

test("a layout is the same whatever was applied before it", () => {
  const cover = aiCover();
  const ground = PICTURES["light at the top"];
  const build = (from: CoverComposition, id: string) => pictureLayouts(base, pictureCover(base, from)!, ground, cover).find((layout) => layout.id === id)!.build("harbour");
  const first = build(cover, "swiss");
  assert.deepEqual(build(build(cover, "framed"), "swiss"), first);
  const typed = build(aiCover(LONG_TITLE), "editorial");
  assert.equal(pictureCover(base, typed)!.title.kind, "literal");
});

test("without pixels every layout has a panel, close to where the cover had its text", () => {
  const opened = aiCover();
  const low = { ...opened, elements: opened.elements.map((element) => ({ ...element, y: 220 })) };
  const middleOf = (cover: CoverComposition, id: string) => {
    const composition = pictureLayouts(base, pictureCover(base, cover)!, null, cover).find((layout) => layout.id === id)!.build();
    const panel = composition.elements.find((element) => element.id === "cover-panel")!;
    return panel.y + panel.height / 2;
  };
  for (const layout of pictureLayouts(base, pictureCover(base, opened)!, null, opened)) {
    const composition = layout.build();
    assertGood(base, null, composition, opened, layout.id);
    assert.ok(composition.elements.some((element) => element.id === "cover-panel"), layout.id);
    assert.ok(middleOf(opened, layout.id) < 150 && middleOf(low, layout.id) > 150, layout.id);
  }
});

test("a title as long as a paragraph still gives a cover", () => {
  const cover = aiCover("Responsible sourcing of raw materials and services ".repeat(12).trim());
  for (const ground of [PICTURES["busy all over"], null]) for (const layout of pictureLayouts(base, pictureCover(base, cover)!, ground, cover)) assert.ok(layout.build().elements.length >= 4, layout.id);
});

test("a picture that was turned into a layer stays, with its tint", () => {
  const layer = { rotation: 0, visible: true, locked: false, aspectLocked: false };
  const cover = aiCover(undefined, {
    background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [
      { ...layer, id: "image-1", type: "image", assetId: PICTURE, x: -0.4, y: -0.6, width: 210.8, height: 298.2, opacity: 1, zIndex: 0, fit: "cover", focalPoint: { x: 30, y: 60 }, altText: "" },
      { ...layer, id: "shape-1", type: "shape", shape: "rectangle", x: 0, y: 0, width: 210, height: 297, opacity: 0.3, zIndex: 1, fill: "#102030", stroke: null, strokeWidth: 0, cornerRadius: 0 },
      { ...aiCover().elements[0], zIndex: 2 },
    ],
  });
  const source = pictureCover(base, cover)!;
  assert.deepEqual(pictureGround(source).background, { color: "#FFFFFF", assetId: PICTURE, fit: "cover", focalPoint: { x: 30, y: 60 }, overlay: { color: "#102030", opacity: 0.3, from: "full" } });
  const [layout] = pictureLayouts(base, source, PICTURES["light at the top"], cover);
  const composition = layout.build();
  assert.deepEqual(composition.elements.slice(0, 2), cover.elements.slice(0, 2));
  assert.deepEqual(pictureCover(base, composition), source);
  assert.equal(pictureCover(base, { ...cover, elements: cover.elements.slice(2) }), undefined);
});

test("a saved cover brings its words, type and small accents, not its large shapes or picture", () => {
  const cover = aiCover();
  const source = pictureCover(base, cover)!;
  for (const [index, [name, ground]] of [...Object.entries(PICTURES), ["unreadable", null] as const].entries()) {
    const policy = index % 2 ? withCompany({ companyLogo: LOGO }) : base;
    for (const design of coverGallery(policy)) {
      const saved = design.build();
      if (design.id === "photo") saved.background.assetId = "/api/policycraft/cover-assets/another";
      const composition = savedOnPicture(policy, source, ground, cover, saved);
      const label = `${name}, saved ${design.id}`;
      assertGood(policy, ground, composition, cover, label);
      const texts = (item: CoverComposition) => item.elements.filter(isText).filter((element) => coverTextValue(policy, element));
      const words = (item: CoverComposition) => texts(item).map((element) => coverTextValue(policy, element)).sort();
      assert.deepEqual(words(composition), words(saved), label);
      const title = (item: CoverComposition) => texts(item).find((element) => element.id === "cover-policy-title")!;
      assert.equal(title(composition).fontFamily, title(saved).fontFamily, label);
    }
  }
});

test("a saved cover keeps typed words, own texts and capitals, and comes without a logo or name when it had none", () => {
  const cover = aiCover();
  const [title] = cover.elements as CoverTextElement[];
  const saved = normalizeCoverComposition({
    schemaVersion: 1, sourceTemplateId: "custom", authored: true, background: { color: "#102A43", fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [
      { ...title, id: "lead", role: "titleLead", content: { kind: "literal", text: "Water" }, fontSize: 30, y: 80 },
      { ...title, id: "last", role: "titleLast", content: { kind: "literal", text: "stewardship" }, fontSize: 60, y: 100, uppercase: true, fontFamily: "Poppins" },
      { ...title, id: "note", role: undefined, content: { kind: "literal", text: "For all sites" }, fontSize: 14, y: 200 },
    ],
  })!;
  for (const ground of Object.values(PICTURES)) {
    const composition = savedOnPicture(base, pictureCover(base, cover)!, ground, cover, saved);
    const texts = composition.elements.filter(isText);
    assert.deepEqual(texts.map((element) => coverTextValue(base, element)), ["WATER STEWARDSHIP", "For all sites"]);
    assert.equal(texts[0].fontFamily, "Poppins");
    assertGood(base, ground, composition, cover, "typed");
  }
});

test("quiet places know an even part from a restless one", () => {
  const places = quietPlaces(PICTURES["quiet on the right"]);
  assert.ok(places.unrest({ x: 100, y: 40, width: 80, height: 80 }) < 0.02);
  assert.ok(places.unrest({ x: 10, y: 40, width: 60, height: 80 }) > 0.6);
  assert.ok(places.unrest({ x: 60, y: 40, width: 60, height: 80 }) > 0.25);
});

test("no panel cuts into a face while there is another place for it", () => {
  const face = { x: 80, y: 45, width: 30, height: 40 };
  const ground = withFace(PICTURES["busy all over"], face);
  assert.equal(quietPlaces(ground).faces(face), 1);
  assert.equal(quietPlaces(ground).faces({ x: 0, y: 150, width: 210, height: 100 }), 0);
  assert.equal(quietPlaces(PICTURES["busy all over"]).faces({ x: 0, y: 0, width: 210, height: 297 }), 0);
  for (const title of [undefined, LONG_TITLE]) {
    const cover = aiCover(title);
    for (const layout of pictureLayouts(base, pictureCover(base, cover)!, ground, cover)) {
      const panel = layout.build().elements.find((element) => element.id === "cover-panel");
      assert.ok(panel, layout.name);
      const down = Math.min(panel.y + panel.height, face.y + face.height) - Math.max(panel.y, face.y), across = Math.min(panel.x + panel.width, face.x + face.width) - Math.max(panel.x, face.x);
      assert.ok(down <= 0 || across <= 0, `${layout.name} with ${title ?? "its own title"} covers the face`);
    }
  }
});
