import assert from "node:assert/strict";
import { test } from "node:test";
import { settledComposition } from "../components/builder/cover-editor-state";
import { createCommands } from "../components/builder/cover-editor/commands";
import { createCoverEditor, currentComposition } from "../components/builder/cover-editor/editor-store";
import { TITLE_READABLE_PT, inkOf } from "../components/builder/cover-editor/follow-title";
import { textLayout } from "../components/builder/cover-editor/text-fit";
import { createAICoverComposition, fallbackAICoverLayout } from "./ai/cover";
import { toAuthoredCover } from "./authored-cover";
import { COVER_WIDTH_MM, coverTextValue, getCoverBindingValue } from "./cover-composition";
import { coverGallery } from "./cover-gallery";
import { applyCoverTextStyle, coverTextStyles } from "./cover-text-styles";
import { buildDocumentRenderModel } from "./document-render-model";
import { makeSamplePolicyForType } from "./sample-policies";
import { withTitleInPlace } from "./stored-cover-title";
import type { CoverComposition, CoverTextElement, Policy, PolicyType } from "./types";

const TYPES: PolicyType[] = ["environmental", "labour-human-rights", "living-wage", "ethics", "sustainable-procurement"];
const policies = new Map(TYPES.map((type) => [type, makeSamplePolicyForType(type)]));
const INK = "#17241D";

/** The reviewer's cover: an AI cover with its title in one of the styles. */
function styled(policy: Policy, style: string, picture = true): CoverComposition {
  const layout = fallbackAICoverLayout();
  const elements = layout.elements.map((element) => element.role === "policyTitle" ? { ...element, x: 20, y: 78, width: 128, height: 54 } : element);
  const made = settledComposition(applyCoverTextStyle(policy, createAICoverComposition(policy, "picture-1", { ...layout, elements }), style, { colours: { letters: INK, accent: INK, second: INK, behind: "#F5F5F5" } }));
  return picture ? made : { ...made, background: { ...made.background, assetId: undefined } };
}

const texts = (cover: CoverComposition) => cover.elements.filter((element): element is CoverTextElement => element.type === "text" && element.visible);
/** The most any two texts print over each other, mm. */
function overlap(policy: Policy, cover: CoverComposition): number {
  const inks = texts(cover).filter((text) => !text.rotation).map((text) => inkOf(policy, text));
  return Math.max(0, ...inks.flatMap((a, index) => inks.slice(index + 1).map((b) => a.x < b.x + b.width && b.x < a.x + a.width ? Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) : 0)));
}
/** Titles with a word cut in two that a smaller size could hold. */
function cut(policy: Policy, cover: CoverComposition): string[] {
  const cuts = (text: CoverTextElement) => textLayout(policy, text).lines.some((line) => line.split(/\s+/).some((word) => word && !coverTextValue(policy, text).split(/\s+/).includes(word)));
  return texts(cover).filter((text) => text.role && cuts(text) && !cuts({ ...text, fontSize: Math.min(text.fontSize, TITLE_READABLE_PT), letterSpacing: 0 })).map((text) => text.id);
}
const printed = (policy: Policy, composition: CoverComposition) => buildDocumentRenderModel({ ...policy, aiCoverComposition: composition, activeCoverVariant: "ai" }).cover.composition!;
const places = (cover: CoverComposition) => texts(cover).map(({ id, x, y, width, fontSize }) => ({ id, x, y, width, fontSize }));
/** A click on the card of a saved cover, for a policy that uses its AI cover or the standard one. */
function used(policy: Policy, slot: "ai" | "manual", saved: CoverComposition) {
  const card = toAuthoredCover(policy, saved);
  const editor = createCoverEditor({ doc: { slot, standard: false, composition: styled(policy, "classic") }, policy });
  const commands = createCommands(editor, () => "one");
  if (slot === "ai") commands.applyLayout(card);
  else commands.applyDesign(card);
  return { card, page: currentComposition(editor.get()) };
}

for (const picture of [true, false]) test(`the 320 pairs of style and title, ${picture ? "with" : "without"} a picture: no text over another, no word cut`, () => {
  let pairs = 0;
  for (const { id } of coverTextStyles) for (const from of TYPES) {
    const saved = styled(policies.get(from)!, id, picture);
    const own = overlap(policies.get(from)!, saved);
    for (const to of TYPES) if (to !== from) {
      pairs += 1;
      const policy = policies.get(to)!;
      const pages = { export: printed(policy, saved) } as Record<string, CoverComposition>;
      for (const slot of ["ai", "manual"] as const) {
        const { card, page } = used(policy, slot, saved);
        pages[slot] = page;
        assert.deepEqual(places(card), places(page), `${id} ${from} to ${to}: the card shows something else than the ${slot} slot gets`);
      }
      for (const [where, page] of Object.entries(pages)) {
        const label = `${id} ${from} to ${to}, ${where}`;
        // Some styles set their two lines a little into each other by design.
        assert.ok(overlap(policy, page) <= Math.max(own, 0.5) + 0.5, `${label}: ${overlap(policy, page).toFixed(1)} mm over each other, was ${own.toFixed(1)}`);
        assert.deepEqual(cut(policy, page), [], label);
        for (const text of texts(page).filter((item) => item.role && !item.rotation)) {
          const ink = inkOf(policy, text);
          assert.ok(ink.x >= 0 && ink.x + ink.width <= COVER_WIDTH_MM && ink.y >= 10 && ink.y + ink.height <= 290, `${label}: ${text.id} leaves the page`);
        }
      }
    }
  }
  assert.equal(pairs, 320);
});

test("ready-made, template and untouched AI covers take another title too", () => {
  for (const from of TYPES) {
    const policy = policies.get(from)!;
    const covers = [...coverGallery(policy).map((design) => design.build()), toAuthoredCover(policy), createAICoverComposition(policy, "picture-1", fallbackAICoverLayout())];
    for (const cover of covers) for (const to of TYPES) {
      const at = policies.get(to)!;
      const page = printed(at, cover);
      assert.ok(overlap(at, page) <= Math.max(overlap(policy, printed(policy, cover)), 0.5) + 0.5, `${cover.sourceTemplateId} ${from} to ${to}`);
      assert.deepEqual(cut(at, page), []);
    }
  }
});

test("a cover whose title fits comes out untouched, and one that was fitted is not fitted again", () => {
  for (const type of TYPES) {
    const policy = policies.get(type)!;
    const own = [...coverTextStyles.map(({ id }) => styled(policy, id)), ...coverGallery(policy).map((design) => design.build()), toAuthoredCover(policy), createAICoverComposition(policy, "picture-1", fallbackAICoverLayout())];
    for (const cover of own) assert.equal(withTitleInPlace(policy, cover), cover);
  }
  const other = policies.get("environmental")!;
  const fitted = withTitleInPlace(other, styled(policies.get("ethics")!, "poster"));
  assert.equal(withTitleInPlace(other, fitted), fitted);
  assert.equal(withTitleInPlace(other, { ...fitted, titled: undefined }).elements, fitted.elements);
});

test("a title the user set in the editor prints as it was left, also with a word cut", () => {
  const policy = policies.get("environmental")!;
  const editor = createCoverEditor({ doc: { slot: "manual", standard: false, composition: styled(policy, "poster") }, policy });
  createCommands(editor, () => "one").applyDesign(styled(policy, "poster"));
  const page = currentComposition(editor.get());
  assert.equal(page.titled, getCoverBindingValue(policy, "policyTitle"));
  const narrow = { ...page, elements: page.elements.map((element) => element.role === "titleLead" ? { ...element, width: 40 } : element) };
  assert.deepEqual(places(printed(policy, narrow)), places(narrow));
  const at = policies.get("ethics")!;
  assert.deepEqual(cut(at, printed(at, narrow)), []);
});

test("a locked title is fitted and stays locked, a turned one gets smaller where it is", () => {
  const policy = policies.get("environmental")!;
  const saved = styled(policies.get("ethics")!, "poster");
  const change = (extra: Partial<CoverTextElement>) => ({ ...saved, elements: saved.elements.map((element) => element.role === "titleLead" ? { ...element, ...extra } as CoverTextElement : element) });
  const lead = (cover: CoverComposition) => texts(cover).find((text) => text.role === "titleLead")!;
  const locked = withTitleInPlace(policy, change({ locked: true }));
  assert.ok(lead(locked).locked && overlap(policy, locked) < 1);
  assert.deepEqual(cut(policy, locked), []);
  const turned = withTitleInPlace(policy, change({ rotation: 90 }));
  assert.ok(lead(turned).fontSize < lead(saved).fontSize && lead(turned).x === lead(saved).x && lead(turned).y === lead(saved).y);
  assert.deepEqual(cut(policy, turned), []);
});
