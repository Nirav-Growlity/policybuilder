import assert from "node:assert/strict";
import { test } from "node:test";
import { getPolicyProfile } from "./constants";
import { COVER_FONT_FAMILIES, COVER_HEIGHT_MM, COVER_WIDTH_MM, coverTextValue, normalizeCoverComposition } from "./cover-composition";
import { coverGallery } from "./cover-gallery";
import { coverContrast, mixCoverColor } from "./cover-gallery/palettes";
import { DOCUMENT_THEMES, getDocumentThemePatch } from "./document-themes";
import { resolveCoverTextLayout } from "./cover-renderer";
import { makeSamplePolicyForType } from "./sample-policies";
import type { CoverComposition, CoverElement, CoverShapeElement, CoverTextElement, Policy, PolicyType } from "./types";

const LOGO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpS9gAAAABJRU5ErkJggg==";
const SAFE_MM = 8;

type Case = { name: string; type: PolicyType; company?: Partial<Policy["company"]>; title?: string };

const CASES: Case[] = [
  { name: "sample", type: "sustainable-procurement" },
  { name: "short title, short name", type: "ethics", company: { name: "Vertex" } },
  { name: "long name", type: "labour-human-rights", company: { name: "Northern Coastal Speciality Chemicals Limited" } },
  { name: "logo, empty document number", type: "environmental", company: { companyLogo: LOGO, docNum: "" } },
  { name: "one-word title", type: "living-wage", title: "Anticorruption" },
  { name: "very long title", type: "ethics", title: "Prevention of Sexual Harassment at the Workplace and Grievance Redressal Policy" },
  { name: "no effective date", type: "ethics", company: { effectiveDate: "" } },
  { name: "no revision, no dates", type: "ethics", company: { revNum: "", effectiveDate: "", reviewDate: "", docNum: "" } },
];

/** Runs `check` on every design and palette built for the case. The title comes from the policy type, so a test title replaces its label. */
function eachCover(item: Case, check: (composition: CoverComposition, policy: Policy, label: string, paletteId: string) => void) {
  const profile = getPolicyProfile(item.type);
  const label = profile.label;
  if (item.title) profile.label = item.title;
  try {
    const base = makeSamplePolicyForType(item.type);
    const policy: Policy = { ...base, company: { ...base.company, ...item.company } };
    for (const design of coverGallery(policy)) {
      for (const palette of design.palettes) check(design.build(palette.id), policy, `${item.name}: ${design.id}/${palette.id}`, palette.id);
    }
  } finally {
    profile.label = label;
  }
}

const texts = (composition: CoverComposition) => composition.elements.filter((element): element is CoverTextElement => element.type === "text");

function boxes(composition: CoverComposition, policy: Policy) {
  return composition.elements.filter((element) => element.type === "logo" || (element.type === "text" && coverTextValue(policy, element))).map((element) => ({
    element,
    x: element.x,
    y: element.y,
    width: element.width,
    height: element.type === "text" ? Math.max(element.height, resolveCoverTextLayout(coverTextValue(policy, element), element, composition).contentHeightMm) : element.height,
  }));
}

/** Whether a point of the page is painted by the shape. Shapes in the gallery are never rotated. */
function paints(shape: CoverShapeElement, x: number, y: number): boolean {
  assert.equal(shape.rotation, 0);
  const u = (x - shape.x) / shape.width;
  const v = (y - shape.y) / shape.height;
  if (u < 0 || u > 1 || v < 0 || v > 1) return false;
  const stroke = shape.strokeWidth * 25.4 / 72;
  if (shape.shape === "ellipse") {
    const radius = Math.hypot((u - 0.5) * 2, (v - 0.5) * 2);
    return radius <= 1 && (shape.fill !== null || radius >= 1 - (2 * stroke) / shape.width);
  }
  if (shape.shape === "triangle") return u <= v;
  if (shape.fill !== null) return true;
  return Math.min(x - shape.x, shape.x + shape.width - x, y - shape.y, shape.y + shape.height - y) <= stroke;
}

/** The colour showing at a point under the layers below `zIndex`. */
function colorAt(composition: CoverComposition, x: number, y: number, zIndex: number): string {
  let color = composition.background.color;
  for (const element of composition.elements) {
    if (element.type !== "shape" || element.zIndex >= zIndex || !paints(element, x, y)) continue;
    color = mixCoverColor(color, (element.fill ?? element.stroke)!, element.opacity);
  }
  return color;
}

function samples(composition: CoverComposition, box: ReturnType<typeof boxes>[number]) {
  const colors = new Set<string>();
  for (let column = 0; column <= 24; column += 1) {
    for (let row = 0; row <= 8; row += 1) colors.add(colorAt(composition, box.x + box.width * column / 24, box.y + box.height * row / 8, box.element.zIndex));
  }
  return [...colors];
}

test("twelve designs with unique ids, the theme palette first and six curated ones", () => {
  const designs = coverGallery(makeSamplePolicyForType("ethics"));
  assert.equal(designs.length, 12);
  assert.equal(new Set(designs.map((design) => design.id)).size, 12);
  assert.equal(new Set(designs.map((design) => design.name)).size, 12);
  for (const design of designs) {
    assert.equal(design.palettes.length, 7);
    assert.equal(design.palettes[0].id, "theme");
    assert.equal(new Set(design.palettes.map((palette) => palette.id)).size, 7);
    assert.deepEqual(design.build(), design.build("theme"));
  }
});

test("covers are authored, survive normalisation unchanged and hold no asset ids", () => {
  for (const item of CASES) {
    eachCover(item, (composition, _policy, label) => {
      assert.equal(composition.authored, true, label);
      assert.match(composition.sourceTemplateId, /^design:/, label);
      assert.deepEqual(normalizeCoverComposition(composition), composition, label);
      assert.doesNotMatch(JSON.stringify(composition), /assetId|data:/, label);
      assert.equal(new Set(composition.elements.map((element) => element.id)).size, composition.elements.length, label);
      assert.ok(composition.elements.every((element) => element.name), label);
      assert.ok(texts(composition).every((element) => COVER_FONT_FAMILIES.includes(element.fontFamily)), label);
    });
  }
});

test("title, owner, effective date and revision are linked, once each, with the shared wording", () => {
  for (const item of CASES) {
    eachCover(item, (composition, policy, label) => {
      const bound = (binding: string) => texts(composition).filter((element) => element.content.kind === "binding" && element.content.binding === binding);
      assert.ok(texts(composition).every((element) => element.content.kind === "binding"), label);
      assert.equal(bound("policyTitle").length, 1, label);
      const logos = composition.elements.filter((element) => element.type === "logo").length;
      assert.deepEqual([logos, bound("companyName").length], policy.company.companyLogo ? [1, 0] : [0, 1], label);
      assert.equal(bound("effectiveDate").length, 1, label);
      assert.equal(bound("revision").length, 1, label);
      assert.equal(coverTextValue(policy, bound("effectiveDate")[0]), policy.company.effectiveDate ? "Effective date: 15-01-2025" : "", label);
      assert.equal(coverTextValue(policy, bound("revision")[0]), policy.company.revNum ? "Revision no.: 01" : "", label);
      // The optional details are never repeated, and are left out when empty.
      assert.ok(bound("documentNumber").length <= (policy.company.docNum ? 1 : 0), label);
      assert.ok(bound("nextReview").length <= (policy.company.reviewDate ? 1 : 0), label);
    });
  }
});

test("small print is large enough", () => {
  for (const item of CASES) {
    eachCover(item, (composition, _policy, label) => {
      for (const element of texts(composition)) {
        const detail = element.id === "cover-effective-date" || element.id === "cover-revision";
        assert.ok(element.fontSize >= (detail ? 10.5 : 9), `${label}: ${element.id} is ${element.fontSize}pt`);
      }
    });
  }
});

test("every text reads at 4.5:1 on what is behind it, and logos sit on a pale ground", () => {
  for (const item of CASES) {
    eachCover(item, (composition, policy, label) => {
      for (const box of boxes(composition, policy)) {
        const { element } = box;
        for (const ground of samples(composition, box)) {
          if (element.type === "text") assert.ok(coverContrast(element.color, ground) >= 4.5, `${label}: ${element.id} ${element.color} on ${ground}`);
          else assert.ok(coverContrast("#000000", ground) >= 15, `${label}: logo on ${ground}`);
        }
      }
    });
  }
});

test("the theme palette of every document theme reads", () => {
  for (const theme of DOCUMENT_THEMES) {
    const policy: Policy = { ...makeSamplePolicyForType("ethics"), ...getDocumentThemePatch(theme.id), brandColorSource: "template" };
    for (const design of coverGallery(policy)) {
      const composition = design.build("theme");
      for (const box of boxes(composition, policy)) {
        const { element } = box;
        if (element.type !== "text") continue;
        for (const ground of samples(composition, box)) assert.ok(coverContrast(element.color, ground) >= 4.5, `${theme.id}: ${design.id} ${element.id} ${element.color} on ${ground}`);
      }
    }
  }
});

test("theme colours from a pale logo still read", () => {
  eachCover({ name: "pale logo colours", type: "ethics", company: { logoPalette: { primary: "#FFF27A", primaryDark: "#F4E04D", soft: "#FFFCE0", accent: "#A8F0E0" } as Policy["company"]["logoPalette"] } }, (composition, policy, label) => {
    for (const box of boxes(composition, policy)) {
      const { element } = box;
      if (element.type !== "text") continue;
      for (const ground of samples(composition, box)) assert.ok(coverContrast(element.color, ground) >= 4.5, `${label}: ${element.id} ${element.color} on ${ground}`);
    }
  });
});

test("nothing is within 8 mm of the edge and no text or logo boxes overlap", () => {
  for (const item of CASES) {
    eachCover(item, (composition, policy, label) => {
      const placed = boxes(composition, policy);
      placed.forEach((box, index) => {
        const id = `${label}: ${box.element.id}`;
        assert.ok(box.x >= SAFE_MM && box.y >= SAFE_MM, id);
        assert.ok(box.x + box.width <= COVER_WIDTH_MM - SAFE_MM, `${id} reaches ${box.x + box.width} across`);
        assert.ok(box.y + box.height <= COVER_HEIGHT_MM - SAFE_MM, `${id} reaches ${box.y + box.height} down`);
        for (const other of placed.slice(index + 1)) {
          const apart = box.x + box.width <= other.x || other.x + other.width <= box.x || box.y + box.height <= other.y + 0.01 || other.y + other.height <= box.y + 0.01;
          assert.ok(apart, `${id} overlaps ${other.element.id}`);
        }
      });
    });
  }
});

test("no word of a title or company name is broken", () => {
  const words = (value: string) => value.split(/\s+/).filter(Boolean);
  for (const item of CASES) {
    eachCover(item, (composition, policy, label) => {
      for (const element of texts(composition)) {
        const value = coverTextValue(policy, element);
        assert.deepEqual(words(resolveCoverTextLayout(value, element, composition).lines.join(" ")), words(value), `${label}: ${element.id}`);
      }
    });
  }
});

test("a shape that meets the page edge runs past it", () => {
  eachCover(CASES[0], (composition, _policy, label) => {
    for (const element of composition.elements.filter((item: CoverElement): item is CoverShapeElement => item.type === "shape" && item.shape === "rectangle")) {
      for (const [edge, limit] of [[element.x, 0], [element.y, 0]]) if (edge <= limit) assert.ok(edge < limit, `${label}: ${element.name}`);
      for (const [edge, limit] of [[element.x + element.width, COVER_WIDTH_MM], [element.y + element.height, COVER_HEIGHT_MM]]) if (edge >= limit) assert.ok(edge > limit, `${label}: ${element.name}`);
    }
  });
});

test("the photo design shows the policy's feature image and drops its placeholder shapes", () => {
  const policy = makeSamplePolicyForType("ethics");
  const photo = (item: Policy) => coverGallery(item).find((design) => design.id === "photo")!.build();
  assert.ok(photo(policy).elements.some((element) => element.groupId === "cover-frieze"));
  const withImage = photo({ ...policy, featureImage: { dataUrl: LOGO, mimeType: "image/png", width: 1, height: 1, placement: "cover", focalPosition: { x: 30, y: 70 }, altText: "" } });
  assert.equal(withImage.background.assetId, LOGO);
  assert.deepEqual(withImage.background.focalPoint, { x: 30, y: 70 });
  assert.ok(!withImage.elements.some((element) => element.groupId === "cover-frieze"));
});

test("a company name never ends in one short word on its own line", () => {
  eachCover({ name: "sample", type: "ethics" }, (composition, policy, label) => {
    const name = texts(composition).find((element) => element.id === "cover-company-name")!;
    const { lines } = resolveCoverTextLayout(coverTextValue(policy, name), name, composition);
    if (lines.length > 1) assert.notEqual(lines.at(-1), "Ltd.", label);
  });
});
