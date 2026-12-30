import assert from "node:assert/strict";
import test from "node:test";
import { normalizeCoverComposition } from "@/lib/cover-composition";
import { coverGallery } from "@/lib/cover-gallery";
import { makeSamplePolicy } from "@/lib/store";
import type { CoverComposition, CoverElement } from "@/lib/types";
import { boundsOf, draggedSize, HANDLES, handleAnchor, limitMove, normalizeAngle, resizeAround, rotateAround, centreOf, type RotatedBox } from "./geometry";
import { addLayers, alignTogether, alignToPage, copyLayers, distribute, findLayer, groupLayers, groupName, layerAt, layersIn, moveAbove, moveInStack, removeLayers, roomProblem, stackOf, toggleSelection, ungroupLayers } from "./layers";
import { snapMove, snapResize } from "./snapping";
import { resizeLayer, rotateLayers, scaleLayers } from "./transforms";

const policy = makeSamplePolicy();
const base = { rotation: 0, opacity: 1, visible: true, locked: false };
const shape = (id: string, x: number, y: number, width = 20, height = 20, extra: Partial<CoverElement> = {}) =>
  ({ ...base, id, type: "shape", shape: "rectangle", x, y, width, height, zIndex: 0, fill: "#000000", stroke: null, strokeWidth: 0, cornerRadius: 0, ...extra }) as CoverElement;
const text = (id: string, extra: Partial<CoverElement> = {}) =>
  ({ ...base, id, type: "text", x: 20, y: 20, width: 100, height: 12, zIndex: 0, content: { kind: "literal", text: "A cover title that takes two lines" }, fontFamily: "Arial", fontSize: 24, color: "#000000", bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2, letterSpacing: 0, ...extra }) as CoverElement;
const cover = (...elements: CoverElement[]): CoverComposition =>
  normalizeCoverComposition({ schemaVersion: 1, authored: true, sourceTemplateId: "test", background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } }, elements: elements.map((element, zIndex) => ({ ...element, zIndex })) })!;
const order = (composition: CoverComposition) => stackOf(composition).map((element) => element.id).join("");
const at = (composition: CoverComposition, id: string) => findLayer(composition, id)!;
const near = (actual: number, expected: number, message?: string) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message ?? ""} ${actual} is not ${expected}`);

/** Where a point of a box (0 to 1 on each side) is on the page. */
function pagePoint(box: RotatedBox, anchor: { x: number; y: number }) {
  return rotateAround({ x: box.x + anchor.x * box.width, y: box.y + anchor.y * box.height }, centreOf(box), box.rotation);
}

test("resizing a rotated box keeps the opposite corner still", () => {
  for (const rotation of [0, 30, 90, -145]) {
    for (const handle of HANDLES) {
      const start = { x: 60, y: 80, width: 50, height: 30, rotation };
      const size = draggedSize(start, handle, { x: 9, y: 14 }, false);
      const box = { ...resizeAround(start, size, handleAnchor(handle)), rotation };
      const before = pagePoint(start, handleAnchor(handle));
      const after = pagePoint(box, handleAnchor(handle));
      near(after.x, before.x, `${handle} at ${rotation}`);
      near(after.y, before.y, `${handle} at ${rotation}`);
    }
  }
});

test("a locked ratio survives a drag, and a box never collapses", () => {
  const start = { x: 10, y: 10, width: 60, height: 20, rotation: 20 };
  const size = draggedSize(start, "se", { x: 30, y: 2 }, true);
  near(size.width / size.height, 3);
  assert.deepEqual(draggedSize({ ...start, rotation: 0 }, "se", { x: -500, y: -500 }, false), { width: 1, height: 1 });
});

test("the centre of a moved layer stays on the page", () => {
  assert.deepEqual(limitMove([{ x: 0, y: 0, width: 20, height: 20 }], { x: -50, y: 400 }), { x: -10, y: 287 });
  assert.equal(normalizeAngle(270), -90);
  assert.equal(normalizeAngle(-180), 180);
});

test("moving snaps to the page centre, the margin and other layers", () => {
  const options = { others: [], threshold: 2, margin: 20 };
  const centred = snapMove({ x: 94.2, y: 60.3, width: 20, height: 20 }, options);
  near(centred.x, 0.8);
  assert.equal(centred.y, 0);
  assert.deepEqual(centred.guides.map(({ axis, at: line }) => [axis, line]), [["x", 105]]);
  near(snapMove({ x: 21.5, y: 60, width: 17, height: 21 }, options).x, -1.5);
  const beside = snapMove({ x: 60, y: 101, width: 17, height: 9 }, { ...options, others: [{ x: 30, y: 100, width: 13, height: 41 }] });
  near(beside.y, -1);
});

test("a layer between two others snaps to equal space", () => {
  const others = [{ x: 10, y: 60, width: 20, height: 20 }, { x: 130, y: 60, width: 20, height: 20 }];
  const snapped = snapMove({ x: 70.7, y: 63, width: 18, height: 11 }, { others, threshold: 1, margin: 7 });
  near(snapped.x, 0.3);
  assert.equal(snapped.gaps.filter((gap) => gap.axis === "x").length, 2);
});

test("resizing snaps only the dragged edge", () => {
  const snapped = snapResize({ x: 40, y: 40, width: 64.2, height: 33 }, "e", { others: [], threshold: 2, margin: 20 });
  near(snapped.x, 0.8);
  assert.equal(snapped.y, 0);
});

test("dragging a corner of text scales the type and keeps its line breaks", () => {
  const element = at(cover(text("t")), "t");
  const bigger = resizeLayer(policy, element, "se", { x: 40, y: 10 }, false);
  assert.ok(bigger.type === "text" && element.type === "text");
  assert.ok(bigger.fontSize > element.fontSize);
  near(Math.round(bigger.width / bigger.fontSize * 100), Math.round(element.width / element.fontSize * 100));
  assert.equal(bigger.x, element.x);
  const narrower = resizeLayer(policy, element, "e", { x: -50, y: 0 }, false);
  assert.ok(narrower.type === "text");
  assert.equal(narrower.fontSize, element.fontSize);
  assert.ok(narrower.height > element.height, "the box grows with its lines");
});

test("pictures keep their ratio on a corner unless Shift is held; shapes the other way round", () => {
  const image = { ...shape("i", 20, 20, 60, 30), type: "image", assetId: "a", fit: "cover", focalPoint: { x: 50, y: 50 }, altText: "", aspectLocked: true } as unknown as CoverElement;
  const kept = resizeLayer(policy, image, "se", { x: 20, y: 0 }, false);
  near(kept.width / kept.height, 2);
  assert.equal(resizeLayer(policy, image, "se", { x: 20, y: 0 }, true).height, 30);
  assert.equal(resizeLayer(policy, shape("s", 20, 20, 60, 30), "se", { x: 20, y: 0 }, false).height, 30);
});

test("several layers scale and turn as one", () => {
  const composition = cover(shape("a", 20, 20), shape("b", 60, 20));
  const scaled = scaleLayers(policy, composition, ["a", "b"], { x: 20, y: 20, width: 60, height: 20 }, { x: 20, y: 20, width: 120, height: 40 });
  assert.deepEqual([at(scaled, "b").x, at(scaled, "b").width], [100, 40]);
  const turned = rotateLayers(composition, ["a", "b"], 90, { x: 50, y: 30 });
  near(at(turned, "a").x, 40);
  near(at(turned, "a").y, 0);
  assert.equal(at(turned, "a").rotation, 90);
});

test("the stack moves by one layer at a time and treats a group as one", () => {
  const composition = cover(shape("a", 0, 0), shape("b", 0, 0, 20, 20, { groupId: "g" }), shape("c", 0, 0, 20, 20, { groupId: "g" }), shape("d", 0, 0));
  assert.equal(order(moveInStack(composition, ["a"], "forward")), "bcad");
  assert.equal(order(moveInStack(composition, ["d"], "backward")), "adbc");
  assert.equal(order(moveInStack(composition, ["a"], "front")), "bcda");
  assert.equal(order(moveInStack(composition, ["d"], "back")), "dabc");
  assert.equal(moveInStack(composition, ["d"], "forward"), composition);
});

test("the layer list moves layers in and out of groups", () => {
  const composition = cover(shape("a", 0, 0), shape("b", 0, 0, 20, 20, { groupId: "g" }), shape("c", 0, 0, 20, 20, { groupId: "g" }), shape("d", 0, 0, 20, 20, { groupId: "g" }));
  const joined = moveAbove(composition, ["a"], "b");
  assert.equal(order(joined), "bacd");
  assert.equal(at(joined, "a").groupId, "g");
  const left = moveAbove(composition, ["d"], null);
  assert.equal(order(left), "dabc");
  assert.equal(at(left, "d").groupId, undefined);
});

test("grouping gathers layers and a group of one falls apart", () => {
  const grouped = groupLayers(cover(shape("a", 0, 0), shape("b", 0, 0), shape("c", 0, 0)), ["a", "c"]);
  assert.equal(order(grouped), "bac");
  assert.deepEqual(toggleSelection(grouped, ["b"], "a").sort(), ["a", "b", "c"]);
  assert.equal(at(removeLayers(grouped, ["a"]), "c").groupId, undefined);
  assert.equal("groupId" in at(ungroupLayers(grouped, ["a"]), "a"), false);
});

test("the pointer and the marquee skip hidden and locked layers", () => {
  const composition = cover(shape("a", 20, 20), shape("b", 20, 20, 20, 20, { locked: true }), shape("c", 20, 20, 20, 20, { visible: false }));
  assert.equal(layerAt(composition, { x: 25, y: 25 }, 0)?.id, "a");
  assert.deepEqual(layersIn(composition, { x: 0, y: 0, width: 30, height: 30 }), ["a"]);
  const turned = cover(shape("line", 40, 60, 60, 1, { rotation: 45 }));
  assert.equal(layerAt(turned, { x: 45, y: 60 }, 0), undefined);
});

test("copies are new layers in new groups", () => {
  const composition = groupLayers(cover(shape("a", 20, 20), shape("b", 60, 20)), ["a", "b"]);
  const copies = copyLayers(composition.elements, { x: 5, y: 5 });
  assert.equal(new Set([...copies, ...composition.elements].map((element) => element.id)).size, 4);
  assert.equal(copies[0].groupId, copies[1].groupId);
  assert.notEqual(copies[0].groupId, at(composition, "a").groupId);
  assert.equal(copies[0].x, 25);
  assert.equal(order(addLayers(composition, copies)).startsWith("ab"), true);
});

test("a full cover says why nothing more fits", () => {
  const full = { ...cover(), elements: Array.from({ length: 80 }, (_, index) => shape(`s${index}`, 0, 0)) };
  assert.match(roomProblem(full, [shape("x", 0, 0)]) ?? "", /can hold \d+ layers/);
  assert.equal(roomProblem(cover(), [shape("x", 0, 0)]), null);
});

test("alignment uses the page for one thing and the selection for several", () => {
  const composition = cover(shape("a", 20, 20), shape("b", 60, 50, 40, 20), shape("c", 150, 90));
  assert.equal(at(alignToPage(composition, ["a"], "centre"), "a").x, 95);
  assert.equal(at(alignTogether(composition, ["a", "b"], "right"), "a").x, 80);
  assert.equal(at(alignTogether(composition, ["a", "b"], "right"), "a").y, 20);
  const spread = distribute(composition, ["a", "b", "c"], "x");
  assert.equal(at(spread, "b").x - 40, 150 - at(spread, "b").x - 40);
  const turned = cover(shape("r", 60, 60, 40, 20, { rotation: 90 }));
  near(boundsOf(at(alignToPage(turned, ["r"], "left"), "r")).x, 0);
});

test("groups are named by what is in them", () => {
  const names = (composition: CoverComposition) => [...new Set(composition.elements.map((element) => element.groupId).filter(Boolean))]
    .map((id) => groupName(composition.elements.filter((element) => element.groupId === id)));
  for (const design of coverGallery(policy)) {
    const found = names(design.build());
    assert.ok(found.includes("Document details"), design.id);
    assert.ok(!found.includes("Group"), design.id);
  }
  const own = groupLayers(cover(shape("a", 20, 20), shape("b", 60, 20)), ["a", "b"]);
  assert.deepEqual(names(own), ["Group"]);
  const linked = (id: string, binding: string) => text(id, { groupId: "group-1", content: { kind: "binding", binding } } as Partial<CoverElement>);
  assert.equal(groupName([linked("a", "documentNumber"), linked("b", "effectiveDate"), linked("c", "revision")]), "Document details");
  assert.equal(groupName([linked("a", "documentNumber"), linked("b", "nextReview")]), "Reference details");
  assert.equal(groupName([linked("a", "policyTitle"), linked("b", "effectiveDate")]), "Group");
});
