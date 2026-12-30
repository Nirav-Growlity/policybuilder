import assert from "node:assert/strict";
import test from "node:test";
import { arrivingAICover, chosenFields, coverFields, createCoverWriter, settledComposition, type CoverDoc, type CoverSnapshot } from "../components/builder/cover-editor-state";
import { toAuthoredCover } from "./authored-cover";
import { KEPT_AI_COVERS, MADE_AI_COVERS, normalizeCoverComposition, normalizePolicyCovers, withoutKeptCovers } from "./cover-composition";
import { aiCoverCards, cardChange, coverOrigin, deletedCardChange, isEditedAICover, keepingOwnCovers, madeCoversChange, originalCardChange, ownCoverPictures, splitCoverCards, withAICover } from "./kept-ai-covers";
import { makeSamplePolicy } from "./store";
import type { CoverComposition, CoverLibraryItem, Policy } from "./types";

const base = { ...makeSamplePolicy(), activeCoverVariant: "ai" as const, coverChosen: true as const };
/** What the AI made: new covers are marked as such, old ones have no marks at all. */
const made = (picture: string, marks: Partial<CoverComposition> = { authored: true, generated: true }): CoverComposition => normalizeCoverComposition({
  schemaVersion: 1, sourceTemplateId: "ai-generated", ...marks, background: { color: "#FFFFFF", assetId: picture, fit: "cover", focalPoint: { x: 50, y: 50 } },
  elements: [{ id: "ai-cover-policyTitle", type: "text", x: 20, y: 90, width: 120, height: 40, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, content: { kind: "binding", binding: "policyTitle" }, fontFamily: "Inter", fontSize: 32, color: "#102030", bold: true, italic: false, underline: false, align: "left", lineHeight: 1.1, letterSpacing: 0 }],
})!;
/** The editor's way with a cover: opened, then changed. */
const opened = (composition: CoverComposition): CoverComposition => settledComposition({ ...toAuthoredCover(base, composition), madeFrom: coverOrigin(composition) });
const edited = (composition: CoverComposition, words = "Edited"): CoverComposition => {
  const cover = opened(composition);
  return settledComposition({ ...cover, elements: cover.elements.map((element) => element.type === "text" && !element.groupId ? { ...element, content: { kind: "literal", text: words } } : element) });
};
const card = (id: string, composition: CoverComposition): CoverLibraryItem => ({ id, name: id, policyType: "environmental", source: "ai", composition, previewAssetId: null, lockVersion: 1, createdByUserId: 1, createdAt: "2026-12-29T10:30:00.000Z", updatedAt: "2026-12-29T10:30:00.000Z", canDelete: true });
const [A, B] = [made("picture-a"), made("picture-b")];
const items = [card("a", A), card("b", B)];
const withCovers = (covers: Partial<Policy>): Policy => normalizePolicyCovers({ ...base, ...covers });
const apply = (policy: Policy, change: Partial<Policy>): Policy => normalizePolicyCovers({ ...policy, ...change });
const cardOf = (policy: Policy, id: string, from = items) => aiCoverCards(from, policy).find((item) => item.id === id)!;
const click = (policy: Policy, id: string, from = items) => apply(policy, cardChange(policy, cardOf(policy, id, from)));
const words = (composition?: CoverComposition) => JSON.stringify(composition?.elements);
const doc = (composition: CoverComposition): CoverDoc => ({ slot: "ai", standard: false, composition });

test("an edited cover comes back after another card was used, also after a reload", () => {
  const mine = edited(A, "My own words");
  let policy = withCovers({ aiCoverComposition: mine });
  assert.deepEqual([cardOf(policy, "a").edited, cardOf(policy, "a").current], [true, true]);
  policy = click(policy, "b");
  assert.equal(words(policy.aiCoverComposition), words(B));
  policy = normalizePolicyCovers(JSON.parse(JSON.stringify(policy)) as Policy);
  assert.equal(words(cardOf(policy, "a").composition), words(mine), "the card shows the edited version");
  assert.deepEqual([cardOf(policy, "a").edited, cardOf(policy, "a").current, cardOf(policy, "b").edited], [true, false, false]);
  policy = click(policy, "a");
  assert.equal(words(policy.aiCoverComposition), words(mine));
  assert.equal(policy.editedAICovers, undefined, "it is not kept twice");
});

test("clicking the card in use changes nothing", () => {
  const policy = withCovers({ aiCoverComposition: edited(A) });
  assert.deepEqual(cardChange(policy, cardOf(policy, "a")), {});
});

test("covers from before the editor, and covers edited before they had a mark, are found by their picture", () => {
  const old = made("picture-a", {});
  const from = [card("a", old), card("b", B)];
  const { madeFrom, ...unmarked } = edited(old);
  void madeFrom;
  for (const mine of [edited(old), unmarked]) {
    let policy = click(withCovers({ aiCoverComposition: mine }), "b", from);
    assert.equal(cardOf(policy, "a", from).edited, true);
    policy = click(policy, "a", from);
    assert.equal(words(policy.aiCoverComposition), words(mine));
  }
});

test("a replaced or removed picture and another design do not break the link to the card", () => {
  const mine = edited(A);
  for (const background of [{ ...mine.background, assetId: "another-picture" }, { ...mine.background, assetId: undefined }]) {
    const policy = click(withCovers({ aiCoverComposition: settledComposition({ ...mine, background }) }), "b");
    assert.equal(cardOf(policy, "a").composition.background.assetId, background.assetId);
    assert.equal(cardOf(policy, "a").edited, true);
    assert.equal(aiCoverCards(items, policy).length, 2);
  }
});

test("a new AI cover puts the edited one away, wherever it comes from", () => {
  const mine = edited(A);
  const policy = withCovers({ aiCoverComposition: mine });
  const fresh = made("picture-c");
  assert.equal(words(withAICover(policy, fresh).editedAICovers?.[0]), words(mine));
  assert.equal(words(arrivingAICover({ policy, coverEditorRequest: null }, fresh).editedAICovers?.[0]), words(mine));
  assert.deepEqual(arrivingAICover({ policy, coverEditorRequest: { variant: "ai" } }, fresh), {}, "the open cover stays");
  const untouched = withCovers({ aiCoverComposition: A });
  assert.deepEqual(withAICover(untouched, fresh), { aiCoverComposition: fresh }, "the library has the untouched one");
});

test("saving another cover from the editor keeps the edited one, and discarding puts everything back", () => {
  const mine = edited(A);
  const earlier = edited(B, "Earlier");
  const start = withCovers({ aiCoverComposition: mine, editedAICovers: [earlier] });
  const writer = createCoverWriter();
  let policy = start;
  const write = (fields: Partial<CoverSnapshot>) => { policy = apply(policy, writer.write(policy, fields)); };
  write(coverFields(doc(edited(B, "One"))));
  write(coverFields(doc(edited(B, "Two"))));
  assert.match(words(policy.aiCoverComposition), /Two/);
  assert.deepEqual(policy.editedAICovers?.map(words), [words(mine)], "only the cover that was replaced is kept");
  write({});
  assert.deepEqual([policy.aiCoverComposition, policy.editedAICovers], [start.aiCoverComposition, start.editedAICovers], "discard");
  write({ ...coverFields(doc(edited(B, "Three"))), ...chosenFields(doc(B)) });
  writer.keep();
  write(coverFields(doc(edited(B, "Four"))));
  assert.deepEqual(policy.editedAICovers?.map(words), [words(mine)]);
  write({});
  assert.match(words(policy.aiCoverComposition), /Three/, "discard after a save goes back to the save");
  assert.deepEqual(policy.editedAICovers?.map(words), [words(mine)]);
});

test("editing a cover further keeps one version of it", () => {
  const policy = withCovers({ aiCoverComposition: edited(A, "One") });
  assert.deepEqual(Object.keys(withAICover(policy, edited(A, "Two"))), ["aiCoverComposition"]);
});

test("the original comes back on request, in use or not", () => {
  const inUse = withCovers({ aiCoverComposition: edited(A), editedAICovers: [edited(B)] });
  const first = apply(inUse, originalCardChange(inUse, items, "a"));
  assert.equal(words(first.aiCoverComposition), words(A));
  assert.deepEqual([cardOf(first, "a").edited, cardOf(first, "b").edited], [false, true]);
  const second = apply(first, originalCardChange(first, items, "b"));
  assert.equal(cardOf(second, "b").edited, false);
  assert.equal(second.editedAICovers, undefined);
  assert.equal(words(second.aiCoverComposition), words(A), "the cover in use stays");
});

test("a question asked before a new cover arrived is still about the same card", () => {
  const asked = withCovers({ aiCoverComposition: edited(A), editedAICovers: [edited(B)] });
  const arrived = apply(asked, withAICover(asked, made("new")));
  for (const change of [originalCardChange, deletedCardChange]) {
    const after = apply(arrived, change(arrived, items, "a"));
    assert.equal(after.aiCoverComposition?.background.assetId, "new", "the new cover stays");
    assert.deepEqual(after.editedAICovers?.map(words), [words(edited(B))], "only the asked one is forgotten");
  }
  // Any other change gives the policy's covers a new identity.
  const later = structuredClone(asked);
  assert.equal(apply(later, originalCardChange(later, items, "b")).editedAICovers, undefined);
  assert.equal(apply(later, deletedCardChange(later, items, "a")).aiCoverComposition, undefined);
  assert.deepEqual(originalCardChange(later, items, "gone"), {});
});

test("an edited cover without a card in the library has one of its own", () => {
  const policy = click(withCovers({ aiCoverComposition: edited(A) }), "b");
  const cards = aiCoverCards([items[1]], policy);
  assert.deepEqual(cards.map(({ item, edited: changed, current }) => [item?.id, changed, current]), [[undefined, true, false], ["b", false, true]]);
  assert.equal(aiCoverCards([], withCovers({ aiCoverComposition: A })).length, 0, "an untouched one is put back in the library instead");
});

test("a cover saved from the editor is a card of its own, although it shares the picture", () => {
  const mine = edited(A, "Shared");
  const { madeFrom, ...saved } = mine;
  void madeFrom;
  const from = [card("saved", saved), ...items];
  let policy = withCovers({ aiCoverComposition: edited(A, "Later") });
  assert.deepEqual([cardOf(policy, "a", from).edited, cardOf(policy, "saved", from).edited], [true, false]);
  policy = click(policy, "saved", from);
  assert.deepEqual([cardOf(policy, "saved", from).current, cardOf(policy, "saved", from).edited], [true, false]);
  assert.equal(isEditedAICover(policy.aiCoverComposition!), false);
  policy = click(policy, "b", from);
  assert.equal(policy.editedAICovers?.length, 1, "the library still has the saved cover");
  assert.match(words(click(policy, "a", from).aiCoverComposition), /Later/);
});

test("the kept covers are cleaned, limited, and stay out of exports and AI requests", () => {
  const many = Array.from({ length: KEPT_AI_COVERS + 5 }, (_, index) => edited(made(`picture-${index}`)));
  const policy = withCovers({ editedAICovers: [{ schemaVersion: 9 } as unknown as CoverComposition, ...many] });
  assert.equal(policy.editedAICovers?.length, KEPT_AI_COVERS - 1);
  assert.equal(withoutKeptCovers(policy).editedAICovers, undefined);
  const full = withCovers({ aiCoverComposition: edited(A), editedAICovers: many });
  const next = apply(full, withAICover(full, B));
  assert.equal(next.editedAICovers?.length, KEPT_AI_COVERS);
  assert.equal(next.editedAICovers?.[0].background.assetId, "picture-a", "the newest is first, the oldest goes");
  assert.equal("editedAICovers" in withCovers({}), false);
});

const groups = (policy: Policy, from = items) => {
  const { own, others } = splitCoverCards(aiCoverCards(from, policy), ownCoverPictures(policy));
  return [own.map(({ id }) => id), others.map(({ id }) => id)];
};
/** What the panel does when a card is picked. */
const pick = (policy: Policy, id: string, from = items) => apply(policy, keepingOwnCovers(policy, cardChange(policy, cardOf(policy, id, from))));

test("the covers made for a policy are apart from those of other policies", () => {
  const policy = withCovers({ madeAICovers: ["picture-b"], aiCoverComposition: edited(A), editedAICovers: [] });
  assert.deepEqual(groups(policy), [["b"], ["a"]], "an edited version of another policy's cover stays with the others");
  const gone = groups(policy, [items[1]]);
  assert.deepEqual([gone[0].length, gone[1]], [2, []], "a cover only this policy has is its own");
  assert.deepEqual(groups(withCovers({ madeAICovers: [], aiCoverComposition: A })), [[], ["a", "b"]], "an empty list is not an old policy");
});

test("an old policy has the covers it holds, and no card moves because another one was picked", () => {
  const start = withCovers({ aiCoverComposition: A });
  assert.deepEqual([start.madeAICovers, "madeAICovers" in start, groups(start)], [undefined, false, [["a"], ["b"]]]);
  const picked = pick(start, "b");
  assert.deepEqual([picked.madeAICovers, groups(picked)], [["picture-a"], [["a"], ["b"]]]);
  assert.deepEqual(groups(pick(picked, "a")), [["a"], ["b"]]);

  const none = withCovers({});
  const chosen = pick(none, "a");
  assert.deepEqual([chosen.madeAICovers, groups(chosen)], [[], [[], ["a", "b"]]]);
  assert.deepEqual(groups(normalizePolicyCovers(JSON.parse(JSON.stringify(chosen)) as Policy)), [[], ["a", "b"]], "also after a reload");

  const both = withCovers({ aiCoverComposition: edited(A), editedAICovers: [edited(B)] });
  const original = apply(both, keepingOwnCovers(both, originalCardChange(both, items, "b")));
  assert.deepEqual(groups(original), [["a", "b"], []]);
});

test("a new cover is added to the ones made before, once", () => {
  const old = withCovers({ aiCoverComposition: A });
  const change = madeCoversChange(old, ["picture-c"]);
  assert.deepEqual(change, { madeAICovers: ["picture-c", "picture-a"] });
  assert.equal(madeCoversChange(apply(old, change!), ["picture-c"]), undefined);
  assert.equal(madeCoversChange(old, []), undefined);
});

test("editing another card from the editor writes down what an old policy had, and discarding keeps it", () => {
  const start = withCovers({ aiCoverComposition: A });
  const writer = createCoverWriter();
  let policy = start;
  const write = (fields: Partial<CoverSnapshot>) => { policy = apply(policy, writer.write(policy, fields)); };
  write(coverFields(doc(edited(B))));
  write(coverFields(doc(edited(B, "Again"))));
  assert.deepEqual([policy.madeAICovers, groups(policy)], [["picture-a"], [["a"], ["b"]]]);
  write({});
  assert.deepEqual([policy.aiCoverComposition, policy.madeAICovers], [start.aiCoverComposition, ["picture-a"]]);

  const same = createCoverWriter();
  assert.equal("madeAICovers" in same.write(start, coverFields(doc(edited(A)))), false, "editing its own cover needs no note");
});

test("the list of made covers is cleaned, limited, and stays out of exports and AI requests", () => {
  const many = Array.from({ length: MADE_AI_COVERS + 5 }, (_, index) => `picture-${index}`);
  const policy = withCovers({ madeAICovers: ["", "data:image/png;base64,AA", 7 as unknown as string, "new", "new", ...many] });
  assert.equal(policy.madeAICovers?.length, MADE_AI_COVERS);
  assert.deepEqual(policy.madeAICovers?.slice(0, 2), ["new", "picture-0"], "the newest are kept");
  assert.equal("madeAICovers" in withoutKeptCovers(policy), false);
  assert.equal(withCovers({ madeAICovers: "no" as unknown as string[] }).madeAICovers, undefined);
  assert.equal("madeAICovers" in withCovers({}), false);
});
