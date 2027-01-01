import assert from "node:assert/strict";
import { test } from "node:test";
import { getPolicyProfile } from "./constants";
import { COVER_DETAILS_GROUP_ID, COVER_HEIGHT_MM, COVER_WIDTH_MM, coverFontHasBold, coverFontTakesOutline, coverTextValue, getCoverTextPresentation, normalizeCoverComposition } from "./cover-composition";
import { coverGallery } from "./cover-gallery";
import { coverContrast } from "./cover-gallery/palettes";
import { CoverSheet } from "./cover-gallery/sheet";
import { coverElementAreaMm, coverLetterMetrics, coverTextLines, resolveCoverTextLayout } from "./cover-renderer";
import { applyCoverTextStyle, coverTextColours, coverTextStyles, type CoverTextBox } from "./cover-text-styles";
import { union } from "./cover-text-styles/kit";
import { makeSamplePolicyForType } from "./sample-policies";
import type { CoverComposition, CoverElement, CoverTextElement, Policy, PolicyType } from "./types";

const TYPES: PolicyType[] = ["environmental", "labour-human-rights", "living-wage", "ethics", "sustainable-procurement"];
const LONG_TYPED = "Prevention of Sexual Harassment at the Workplace, Grievance Redressal and Protection of Complainants and Witnesses Against Retaliation Policy";
const GROUNDS = { light: { page: "#F6F3EA", ink: "#17241D" }, dark: { page: "#10242B", ink: "#F5F3EC" } };
const ids = coverTextStyles.map((style) => style.id);
const MM = 25.4 / 72;

type Case = { name: string; type: PolicyType; label?: string; typed?: string };
const CASES: Case[] = [
  ...TYPES.map((type) => ({ name: getPolicyProfile(type).label, type })),
  { name: "one word", type: "ethics", label: "Anticorruption" },
  { name: "very long typed", type: "ethics", typed: LONG_TYPED },
];

/** Runs `check` with the case's policy. The linked title is the type's label, so a test title replaces it. */
function withPolicy(item: Case, check: (policy: Policy) => void) {
  const profile = getPolicyProfile(item.type);
  const label = profile.label;
  if (item.label) profile.label = item.label;
  try {
    check(makeSamplePolicyForType(item.type));
  } finally {
    profile.label = label;
  }
}

const own = (id: string, extra: object): CoverElement => ({
  id, x: 20, y: 225, width: 90, height: 10, rotation: 0, opacity: 1, zIndex: 20, visible: true, locked: false, aspectLocked: false, ...extra,
} as CoverElement);

function cover(policy: Policy, ground: keyof typeof GROUNDS, align: CoverTextElement["align"], typed?: string): CoverComposition {
  const { page, ink } = GROUNDS[ground];
  const sheet = new CoverSheet(policy, "custom", page);
  sheet.owner({ x: 18, y: 22, width: 174, height: 16 }, { font: "Source Sans 3", size: 15, color: ink });
  sheet.title({ font: "Source Serif 4", size: 60, color: ink, align, x: 18, width: 174, top: 84, maxHeight: 100 });
  sheet.details({ font: "Source Sans 3", size: 13, color: ink, x: 18, y: 258, width: 100 });
  const base = sheet.composition();
  return normalizeCoverComposition({
    ...base,
    elements: [
      ...base.elements.map((element) => element.id !== "cover-policy-title" || element.type !== "text" ? element : { ...element, height: 100, ...(typed ? { fontSize: 26, content: { kind: "literal", text: typed } } : {}) }),
      own("note", { type: "text", content: { kind: "literal", text: "Draft for review" }, fontFamily: "Arial", fontSize: 11, color: ink, bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2, letterSpacing: 0 }),
      own("mine", { type: "shape", shape: "rectangle", x: 150, y: 226, width: 30, height: 4, fill: "#C04040", stroke: null, strokeWidth: 1, cornerRadius: 0, locked: true }),
    ],
  })!;
}

const titles = (composition: CoverComposition) => composition.elements.filter((element): element is CoverTextElement => element.type === "text" && Boolean(element.role));
const contentHeight = (policy: Policy, element: CoverElement, composition: CoverComposition) => element.type === "text" ? resolveCoverTextLayout(coverTextValue(policy, element), element, composition).contentHeightMm : 0;

type Rect = { x: number; y: number; right: number; bottom: number };
const overlap = (a: Rect, b: Rect) => a.x < b.right - 0.2 && b.x < a.right - 0.2 && a.y < b.bottom - 0.2 && b.y < a.bottom - 0.2;
const inside = (a: Rect, b: Rect) => a.x >= b.x - 0.2 && a.right <= b.right + 0.2 && a.y >= b.y - 0.2 && a.bottom <= b.bottom + 0.2;

function turned(element: CoverElement, local: Rect): Rect {
  const angle = element.rotation * Math.PI / 180;
  const cx = element.width / 2;
  const cy = element.height / 2;
  const points = [[local.x, local.y], [local.right, local.y], [local.x, local.bottom], [local.right, local.bottom]].map(([x, y]) => [
    element.x + cx + (x - cx) * Math.cos(angle) - (y - cy) * Math.sin(angle),
    element.y + cy + (x - cx) * Math.sin(angle) + (y - cy) * Math.cos(angle),
  ]);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return { x: Math.min(...xs), y: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

/** Where the letters of each printed line are: capitals down to the baseline, and tails where there are any. */
function ink(policy: Policy, element: CoverTextElement, composition: CoverComposition): Rect[] {
  const layout = resolveCoverTextLayout(coverTextValue(policy, element), element, composition);
  const em = layout.presentation.fontSize * MM;
  const { capital } = coverLetterMetrics(element.fontFamily);
  return coverTextLines(element, layout).filter((line) => line.text.trim()).map((line) => turned(element, {
    x: line.x, right: line.x + line.width, y: line.baseline - capital * em, bottom: line.baseline + (/[gjpqy]/.test(line.text) ? 0.18 * em : 0),
  }));
}

const bounds = (element: CoverElement): Rect => {
  // A line paints its stroke only, not the height of its box.
  const thin = element.type === "shape" && element.shape === "line";
  const y = thin ? element.height / 2 - element.strokeWidth * MM / 2 : 0;
  return turned(element, { x: 0, y, right: element.width, bottom: thin ? element.height - y : element.height });
};

function check(policy: Policy, before: CoverComposition, after: CoverComposition, behind: string, label: string) {
  assert.deepStrictEqual(normalizeCoverComposition(after), after, `${label}: the normaliser changes it`);
  const texts = titles(after);
  const made = after.elements.filter((element) => element.role);
  const accents = made.filter((element) => element.type === "shape");
  assert.ok(texts.length >= 1 && texts.length <= 2, label);
  assert.equal(after.elements.filter((element) => element.type === "text" && element.content.kind === "binding" && element.content.binding === "policyTitle" && !element.role).length, 0, `${label}: an old title is left`);

  for (const element of made) {
    assert.equal(element.groupId, "cover-title", label);
    const area = coverElementAreaMm(element, contentHeight(policy, element, after));
    assert.ok(area.x >= 0 && area.y >= 0 && area.x + area.width <= COVER_WIDTH_MM && area.y + area.height <= COVER_HEIGHT_MM, `${label}: ${element.id} leaves the page ${JSON.stringify(area)}`);
  }

  const lines = texts.map((element) => ink(policy, element, after));
  const others = after.elements.filter((element) => !element.role && element.visible && element.type !== "shape").map(bounds);
  texts.forEach((element, index) => {
    const value = coverTextValue(policy, element);
    const layout = resolveCoverTextLayout(value, element, after);
    const words = (text: string) => text.split(/\s+/).filter(Boolean);
    assert.deepEqual(words(layout.lines.join(" ")), words(value), `${label}: a word of "${value}" is cut`);

    for (const rect of lines[index]) {
      lines.slice(index + 1).flat().forEach((other) => assert.ok(!overlap(rect, other), `${label}: title parts overlap`));
      others.forEach((other) => assert.ok(!overlap(rect, other), `${label}: the title runs into another layer`));
      for (const accent of accents) {
        const shape = bounds(accent);
        const filled = accent.type === "shape" && accent.fill && inside(rect, shape);
        assert.ok(filled || !overlap(rect, shape), `${label}: ${accent.name} crosses "${value}"`);
      }
    }

    const prints = getCoverTextPresentation(element, after);
    if (element.outline || element.hollow) assert.ok(coverFontTakesOutline(element.fontFamily) && prints.outline, `${label}: outline does not print`);
    if (element.bold) assert.ok(coverFontHasBold(element.fontFamily), `${label}: fake bold in ${element.fontFamily}`);
    assert.equal(Boolean(prints.gradient), Boolean(element.gradient), label);
    assert.equal(Boolean(prints.offsetShadow), Boolean(element.offsetShadow), label);
    assert.ok(!(element.gradient && (element.offsetShadow || element.shadow)), `${label}: gradient with a shadow`);

    if (element.offsetShadow) assert.ok(coverContrast(element.color, element.offsetShadow.color) >= 2.5, `${label}: ${element.color} runs into its shadow ${element.offsetShadow.color}`);

    const middle = lines[index][0];
    const fill = accents.find((accent) => accent.type === "shape" && accent.fill && middle && inside(middle, bounds(accent)));
    const ground = element.highlight?.color ?? (fill?.type === "shape" ? fill.fill! : behind);
    const minimum = element.fontSize >= 18 ? 3 : 4.5;
    const paints = element.hollow ? [element.outline!.color] : element.gradient ? [element.gradient.from, element.gradient.to] : [element.color];
    for (const color of paints) assert.ok(coverContrast(color, ground) >= minimum, `${label}: ${color} on ${ground} is ${coverContrast(color, ground).toFixed(2)}`);
    assert.ok(element.fontSize >= 8, `${label}: ${element.fontSize}pt is too small to read`);
  });

  // The user's own layers are as they were.
  for (const element of before.elements) {
    if (element.role || element.id === "cover-policy-title" || element.groupId === COVER_DETAILS_GROUP_ID) continue;
    assert.deepStrictEqual(after.elements.find((item) => item.id === element.id), element, `${label}: ${element.id} changed`);
  }
}

test("there are 14 to 16 styles with their own ids and names", () => {
  assert.ok(ids.length >= 14 && ids.length <= 16);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(coverTextStyles.map((style) => style.name)).size, ids.length);
  for (const style of coverTextStyles) assert.ok(style.suits.length > 20 && !style.suits.includes("\n"), style.id);
});

for (const item of CASES) {
  test(`every style sets "${item.name}" on light and dark`, () => withPolicy(item, (policy) => {
    for (const [index, id] of ids.entries()) {
      for (const ground of ["light", "dark"] as const) {
        const align = (["left", "center", "right"] as const)[(index + (ground === "dark" ? 1 : 0)) % 3];
        const label = `${item.name} / ${id} / ${ground} / ${align}`;
        const base = cover(policy, ground, align, item.typed);
        const first = applyCoverTextStyle(policy, base, id);
        check(policy, base, first, GROUNDS[ground].page, label);
        assert.ok(titles(first).every((element) => element.align === align), `${label}: alignment changed`);
        assert.deepStrictEqual(applyCoverTextStyle(policy, first, id), first, `${label}: applying again changes it`);
        const other = ids[(index + 1) % ids.length];
        assert.deepStrictEqual(applyCoverTextStyle(policy, applyCoverTextStyle(policy, first, other), id), first, `${label}: ${other} and back drifts`);
        const printed = titles(first).map((element) => coverTextValue(policy, { content: element.content })).join(" ");
        assert.equal(printed.split(/\s+/).join(" "), item.typed ?? getPolicyProfile(item.type).label, `${label}: words lost`);
        for (const element of titles(first)) assert.equal(element.content.kind, item.typed && element.role === "titleLead" ? "literal" : "binding", `${label}: ${element.role}`);
      }
    }
  }));
}

test("every style fills its box exactly, so the next one finds the same place", () => {
  const box = { x: 18, y: 84, width: 174, height: 100 };
  for (const item of CASES) {
    withPolicy(item, (policy) => {
      for (const align of ["left", "center", "right"] as const) {
        for (const id of ids) {
          const made = applyCoverTextStyle(policy, cover(policy, "light", align, item.typed), id, { box }).elements.filter((element) => element.role);
          const taken = union(made);
          for (const side of ["x", "y", "width", "height"] as const) assert.ok(Math.abs(taken[side] - box[side]) < 0.04, `${item.name} / ${id} / ${align}: ${side} is ${taken[side]}`);
        }
      }
    });
  }
});

test("letters stand clear of their hard shadow in any colours", () => {
  const policy = makeSamplePolicyForType("environmental");
  const colours = ["#F2C14E", "#E4572E", "#0F766E", "#808080", "#FFFFFF", "#0B2233", "#1F4D3D"];
  for (const ground of ["light", "dark"] as const) for (const accent of colours) for (const second of colours) {
    const base = cover(policy, ground, "left");
    check(policy, base, applyCoverTextStyle(policy, base, "retro-shadow", { colours: { letters: accent, accent, second } }), GROUNDS[ground].page, `${ground} / ${accent} / ${second}`);
  }
});

test("the last word lines up with the panel's own edge", () => {
  const policy = makeSamplePolicyForType("environmental");
  for (const align of ["left", "center", "right"] as const) {
    const after = applyCoverTextStyle(policy, cover(policy, "light", align), "panel");
    const panel = bounds(after.elements.find((element) => element.name === "Title panel")!);
    const last = ink(policy, titles(after).find((element) => element.role === "titleLast")!, after)[0];
    const middle = (rect: Rect) => (rect.x + rect.right) / 2;
    const off = align === "left" ? last.x - panel.x : align === "right" ? last.right - panel.right : middle(last) - middle(panel);
    assert.ok(Math.abs(off) < 0.3, `${align}: ${off.toFixed(2)} mm off`);
  }
});

test("one style after another never drifts, shrinks or leaves parts behind", () => withPolicy({ name: "", type: "sustainable-procurement" }, (policy) => {
  const base = cover(policy, "light", "left");
  for (const a of ids) {
    const once = applyCoverTextStyle(policy, base, a);
    let chain = once;
    for (const b of ids) chain = applyCoverTextStyle(policy, chain, b);
    assert.deepStrictEqual(applyCoverTextStyle(policy, chain, a), once, a);
  }
}));

test("every style replaces the title of every ready-made cover", () => {
  for (const type of ["ethics", "sustainable-procurement"] as const) {
    const policy = makeSamplePolicyForType(type);
    for (const design of coverGallery(policy)) {
      const base = design.build();
      for (const [index, id] of ids.entries()) {
        const label = `${type} / ${design.id} / ${id}`;
        const first = applyCoverTextStyle(policy, base, id);
        const texts = titles(first);
        assert.ok(texts.length, label);
        check(policy, base, first, coverTextColours(policy, base).behind, label);
        const other = ids[(index + 3) % ids.length];
        assert.deepStrictEqual(applyCoverTextStyle(policy, applyCoverTextStyle(policy, first, other), id), first, `${label}: drifts`);
      }
    }
  }
});

test("a one-word title is all in the last part", () => withPolicy({ name: "", type: "ethics", label: "Anticorruption" }, (policy) => {
  for (const id of ids) {
    const texts = titles(applyCoverTextStyle(policy, cover(policy, "light", "left"), id));
    assert.deepEqual(texts.map((element) => [element.role, element.content]), [["titleLast", { kind: "binding", binding: "policyTitle", part: "last" }]], id);
  }
}));

test("words typed over one half stay, and the other half stays linked", () => {
  const policy = makeSamplePolicyForType("environmental");
  const styled = applyCoverTextStyle(policy, cover(policy, "light", "left"), "classic");
  const typed = { ...styled, elements: styled.elements.map((element) => element.type === "text" && element.role === "titleLead" ? { ...element, content: { kind: "literal" as const, text: "Our Green" } } : element) };
  const next = titles(applyCoverTextStyle(policy, typed, "poster"));
  assert.deepEqual(next.map((element) => element.content), [{ kind: "literal", text: "Our Green" }, { kind: "binding", binding: "policyTitle", part: "last" }]);
});

test("a shadow or lettering left by another step goes with the old title", () => {
  const policy = makeSamplePolicyForType("ethics");
  const base = cover(policy, "dark", "left");
  const styled = applyCoverTextStyle(policy, base, "classic");
  const shadowed = { ...styled, elements: styled.elements.map((element) => element.role && element.type === "text" ? { ...element, shadow: true } : element) };
  assert.deepStrictEqual(applyCoverTextStyle(policy, shadowed, "classic"), styled);
});

test("unknown styles, covers that are not authored and locked titles come back unchanged", () => {
  const policy = makeSamplePolicyForType("ethics");
  const base = cover(policy, "light", "left");
  assert.equal(applyCoverTextStyle(policy, base, "nope"), base);
  const legacy = { ...base, authored: undefined };
  assert.equal(applyCoverTextStyle(policy, legacy, ids[0]), legacy);
  const locked = { ...base, elements: base.elements.map((element) => element.id === "cover-policy-title" ? { ...element, locked: true } : element) };
  assert.equal(applyCoverTextStyle(policy, locked, ids[0]), locked);
});

test("detail lines move only as far as the title needs", () => {
  const policy = makeSamplePolicyForType("ethics");
  const base = cover(policy, "light", "left");
  const box: CoverTextBox = { x: 18, y: 200, width: 174, height: 70 };
  const after = applyCoverTextStyle(policy, base, "classic", { box });
  const details = after.elements.filter((element) => element.groupId === COVER_DETAILS_GROUP_ID);
  assert.equal(Math.min(...details.map((element) => element.y)), box.y + box.height + 2);
  assert.deepStrictEqual(after.elements.find((element) => element.id === "note"), base.elements.find((element) => element.id === "note"));
});

test("on a picture the lines right under the dates go along with them", () => {
  const policy = makeSamplePolicyForType("ethics");
  const base = cover(policy, "light", "left");
  const under = base.elements.find((element) => element.id === "note")!;
  const dates = union(base.elements.filter((element) => element.groupId === COVER_DETAILS_GROUP_ID));
  const lined: CoverComposition = { ...base, elements: base.elements.map((element) => element === under ? { ...under, x: dates.x, y: dates.y + dates.height + 1, height: 5 } : element) };
  const box: CoverTextBox = { x: 18, y: 190, width: 174, height: 70 };
  const moved = (composition: CoverComposition) => {
    const after = applyCoverTextStyle(policy, composition, "classic", { box });
    const down = (match: (element: CoverElement) => boolean) => after.elements.find(match)!.y - composition.elements.find(match)!.y;
    return { dates: down((element) => element.groupId === COVER_DETAILS_GROUP_ID), under: down((element) => element.id === "note") };
  };
  const plain = moved(lined);
  assert.ok(plain.dates > 0.5);
  assert.equal(plain.under, 0);
  const picture = moved({ ...lined, background: { ...lined.background, assetId: "picture" } });
  assert.ok(picture.dates > 0.5);
  assert.ok(Math.abs(picture.under - picture.dates) < 0.011);
});

test("the caller's colours and box are used, and weak colours are corrected", () => {
  const policy = makeSamplePolicyForType("environmental");
  const base = cover(policy, "light", "left");
  const box = { x: 30, y: 100, width: 140, height: 90 };
  for (const id of ids) {
    const after = applyCoverTextStyle(policy, base, id, { box, colours: { letters: "#FFFFFF", accent: "#FDFDFD", second: "#FEFEFE" } });
    check(policy, base, after, GROUNDS.light.page, id);
    for (const element of after.elements.filter((item) => item.role)) {
      assert.ok(element.x >= box.x - 0.05 && element.x + element.width <= box.x + box.width + 0.05 || element.rotation !== 0, `${id}: ${element.id} leaves the box`);
    }
  }
});

test("colours follow the ground, and a picture is judged by the lettering on it", () => {
  const policy = makeSamplePolicyForType("environmental");
  assert.equal(coverTextColours(policy, cover(policy, "dark", "left")).behind, GROUNDS.dark.page);
  for (const [ground, expected] of [["light", "light"], ["dark", "dark"]] as const) {
    const base = cover(policy, ground, "left");
    const picture = { ...base, background: { ...base.background, color: "#888888", assetId: "asset" } };
    const { behind, letters } = coverTextColours(policy, picture);
    assert.equal(coverContrast(behind, "#000000") > coverContrast(behind, "#FFFFFF") ? "light" : "dark", expected);
    assert.ok(coverContrast(letters, behind) >= 4.5);
    // Styling the title does not change what the next style sees.
    for (const id of ids) assert.deepStrictEqual(coverTextColours(policy, applyCoverTextStyle(policy, picture, id)), { ...coverTextColours(policy, picture) }, id);
  }
});
