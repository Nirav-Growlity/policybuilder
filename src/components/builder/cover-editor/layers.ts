import { COVER_DETAILS_GROUP_ID, COVER_HEIGHT_MM, COVER_MAX_ELEMENTS, COVER_MAX_IMAGES, COVER_WIDTH_MM, getCoverBindingValue } from "@/lib/cover-composition";
import type { CoverBinding, CoverComposition, CoverElement, Policy } from "@/lib/types";
import { boundsOf, boxesOverlap, containsPoint, limitMove, unionOf, type Box, type Point } from "./geometry";

export const BINDING_LABELS: Record<CoverBinding, string> = {
  policyTitle: "Policy title",
  companyName: "Company name",
  documentNumber: "Document number",
  effectiveDate: "Effective date",
  revision: "Revision number",
  nextReview: "Next review",
};

const SHAPE_LABELS = { rectangle: "Rectangle", ellipse: "Ellipse", triangle: "Triangle", line: "Line" } as const;

export function newLayerId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 13)}`;
}

/** Whether the layer was added in the editor. Those of templates, designs and AI covers have names for ids. */
export const isAddedLayer = (id: string): boolean => /^(?:text|image|logo|shape)-[0-9a-f]{8}-[0-9a-f]{4}$/.test(id);

/** Bottom to top. */
export function stackOf(composition: CoverComposition): CoverElement[] {
  return [...composition.elements].sort((left, right) => left.zIndex - right.zIndex);
}

function restack(composition: CoverComposition, elements: readonly CoverElement[]): CoverComposition {
  return { ...composition, elements: elements.map((element, zIndex) => element.zIndex === zIndex ? element : { ...element, zIndex }) };
}

export function findLayer(composition: CoverComposition, id: string | undefined): CoverElement | undefined {
  return id === undefined ? undefined : composition.elements.find((element) => element.id === id);
}

export function findLayers(composition: CoverComposition, ids: readonly string[]): CoverElement[] {
  const wanted = new Set(ids);
  return composition.elements.filter((element) => wanted.has(element.id));
}

/** Changes some layers; the others keep their identity, so they are not drawn again. */
export function mapLayers(composition: CoverComposition, ids: readonly string[], change: (element: CoverElement) => CoverElement): CoverComposition {
  const wanted = new Set(ids);
  return { ...composition, elements: composition.elements.map((element) => wanted.has(element.id) ? change(element) : element) };
}

export function removeLayers(composition: CoverComposition, ids: readonly string[]): CoverComposition {
  const gone = new Set(ids);
  return dropLonelyGroups({ ...composition, elements: composition.elements.filter((element) => !gone.has(element.id)) });
}

export function layerName(element: CoverElement, policy: Policy): string {
  if (element.name) return element.name;
  if (element.type === "logo") return "Company logo";
  if (element.type === "shape") return SHAPE_LABELS[element.shape];
  if (element.type === "image") return element.altText.trim() || "Image";
  if (element.content.kind === "binding") return BINDING_LABELS[element.content.binding];
  const text = element.content.text.replace(/\s+/g, " ").trim();
  return text === getCoverBindingValue(policy, "policyTitle") ? "Title" : text.slice(0, 60) || "Empty text";
}

const USER_GROUP = "group";
/** The details every document must show; the others are for reference. */
const DOCUMENT_DETAILS = new Set<CoverBinding>(["effectiveDate", "revision"]);
const REFERENCE_DETAILS = new Set<CoverBinding>(["documentNumber", "nextReview"]);

/** What a group is. Groups have no name of their own in a saved cover, so it comes from the layers in it. */
export function groupName(members: readonly CoverElement[]): string {
  const id = members[0]?.groupId;
  const bindings = members.map((element) => element.type === "text" && element.content.kind === "binding" ? element.content.binding : null);
  const all = (wanted: (binding: CoverBinding) => boolean) => bindings.every((binding) => binding !== null && wanted(binding));
  if (members.length && members.every((element) => element.role)) return "Title";
  if (id === COVER_DETAILS_GROUP_ID) return "Document details";
  if (id === "cover-extras" || all((binding) => REFERENCE_DETAILS.has(binding))) return "Reference details";
  if (all((binding) => DOCUMENT_DETAILS.has(binding) || REFERENCE_DETAILS.has(binding))) return "Document details";
  // Shapes a ready-made design puts together; the user's own groups get another kind of id.
  return id && !id.startsWith(`${USER_GROUP}-`) && members.every((element) => element.type === "shape") ? "Shapes" : "Group";
}

/* ── Limits ─────────────────────────────────────────── */

/** Why these layers cannot be added, or null when they fit. */
export function roomProblem(composition: CoverComposition, added: readonly CoverElement[]): string | null {
  const images = (elements: readonly CoverElement[]) => elements.filter((element) => element.type === "image").length;
  if (composition.elements.length + added.length > COVER_MAX_ELEMENTS) return `A cover can hold ${COVER_MAX_ELEMENTS} layers. Delete some before adding more.`;
  if (images(added) && images(composition.elements) + images(added) > COVER_MAX_IMAGES) return `A cover can hold ${COVER_MAX_IMAGES} images. Delete one before adding another.`;
  return null;
}

/** Puts layers on top of the stack, in the order given. Check `roomProblem` first. */
export function addLayers(composition: CoverComposition, added: readonly CoverElement[]): CoverComposition {
  return restack(composition, [...stackOf(composition), ...added]);
}

/** Copies get their own ids, and copied groups become new groups. */
export function copyLayers(elements: readonly CoverElement[], offset: Point): CoverElement[] {
  const groups = new Map<string, string>();
  const by = elements.length ? limitMove(elements, offset) : offset;
  return [...elements].sort((left, right) => left.zIndex - right.zIndex).map((element) => {
    if (element.groupId && !groups.has(element.groupId)) groups.set(element.groupId, newLayerId(USER_GROUP));
    return {
      ...structuredClone(element),
      id: newLayerId(element.type),
      x: element.x + by.x,
      y: element.y + by.y,
      locked: false,
      ...(element.groupId ? { groupId: groups.get(element.groupId) } : {}),
    };
  });
}

/* ── Groups and selection ───────────────────────────── */

/** Adds the rest of every group that is partly selected. */
export function withGroups(composition: CoverComposition, ids: readonly string[]): string[] {
  const wanted = new Set(ids);
  const groups = new Set(composition.elements.filter((element) => wanted.has(element.id) && element.groupId).map((element) => element.groupId));
  return stackOf(composition).filter((element) => wanted.has(element.id) || (element.groupId && groups.has(element.groupId))).map((element) => element.id);
}

/** Shift+click: adds a layer and its group, or takes them out again. */
export function toggleSelection(composition: CoverComposition, selection: readonly string[], id: string): string[] {
  const group = withGroups(composition, [id]);
  return group.every((member) => selection.includes(member))
    ? selection.filter((member) => !group.includes(member))
    : [...new Set([...selection, ...group])];
}

/** One group, whole and alone. */
export function isWholeGroup(composition: CoverComposition, ids: readonly string[]): boolean {
  const selected = findLayers(composition, ids);
  const groupId = selected[0]?.groupId;
  return Boolean(groupId) && selected.every((element) => element.groupId === groupId)
    && selected.length === composition.elements.filter((element) => element.groupId === groupId).length;
}

/** Groups layers and gathers them just under the highest one. */
export function groupLayers(composition: CoverComposition, ids: readonly string[]): CoverComposition {
  const wanted = new Set(withGroups(composition, ids));
  if (wanted.size < 2) return composition;
  const groupId = newLayerId(USER_GROUP);
  const stack = stackOf(composition);
  const top = stack.findLastIndex((element) => wanted.has(element.id));
  const members = stack.filter((element) => wanted.has(element.id)).map((element) => ({ ...element, groupId }));
  return restack(composition, [
    ...stack.slice(0, top + 1).filter((element) => !wanted.has(element.id)),
    ...members,
    ...stack.slice(top + 1),
  ]);
}

/** Optional properties are left out rather than set to undefined, as in a saved cover. */
export function without<T extends CoverElement>(element: T, key: "groupId" | "name"): T {
  const copy = { ...element };
  delete copy[key];
  return copy;
}
const withoutGroup = (element: CoverElement) => without(element, "groupId");

export function ungroupLayers(composition: CoverComposition, ids: readonly string[]): CoverComposition {
  return mapLayers(composition, withGroups(composition, ids), withoutGroup);
}

/** A group needs two layers to mean anything. */
export function dropLonelyGroups(composition: CoverComposition): CoverComposition {
  const sizes = new Map<string, number>();
  for (const { groupId } of composition.elements) if (groupId) sizes.set(groupId, (sizes.get(groupId) ?? 0) + 1);
  const lonely = composition.elements.filter((element) => element.groupId && sizes.get(element.groupId) === 1).map((element) => element.id);
  return lonely.length ? mapLayers(composition, lonely, withoutGroup) : composition;
}

/** Layers the pointer and the marquee can reach. */
export const isReachable = (element: CoverElement) => element.visible && !element.locked;

/** The highest layer under a point. */
export function layerAt(composition: CoverComposition, point: Point, tolerance: number): CoverElement | undefined {
  return stackOf(composition).findLast((element) => isReachable(element) && containsPoint(element, point, tolerance));
}

export function layersIn(composition: CoverComposition, area: Box): string[] {
  return withGroups(composition, composition.elements.filter((element) => isReachable(element) && boxesOverlap(boundsOf(element), area)).map((element) => element.id));
}

export function boundsOfLayers(elements: readonly CoverElement[]): Box | null {
  return elements.length ? unionOf(elements.map(boundsOf)) : null;
}

/* ── Stacking order ─────────────────────────────────── */

export type StackMove = "forward" | "backward" | "front" | "back";

export function moveInStack(composition: CoverComposition, ids: readonly string[], move: StackMove): CoverComposition {
  const wanted = new Set(ids);
  const stack = stackOf(composition);
  const moving = stack.filter((element) => wanted.has(element.id));
  const rest = stack.filter((element) => !wanted.has(element.id));
  if (!moving.length || !rest.length) return composition;
  if (move === "front") return restack(composition, [...rest, ...moving]);
  if (move === "back") return restack(composition, [...moving, ...rest]);
  // One step past the nearest layer that is not moving; a group counts as one layer.
  const below = (index: number) => stack.slice(0, index).filter((element) => !wanted.has(element.id)).length;
  const at = move === "forward"
    ? below(stack.findLastIndex((element) => wanted.has(element.id)))
    : below(stack.findIndex((element) => wanted.has(element.id)));
  const passed = rest[move === "forward" ? at : at - 1];
  if (!passed) return composition;
  const sameUnit = (element: CoverElement) => element === passed || Boolean(passed.groupId && element.groupId === passed.groupId && !moving.some((item) => item.groupId === passed.groupId));
  let target = at;
  if (move === "forward") while (target < rest.length && sameUnit(rest[target])) target += 1;
  else while (target > 0 && sameUnit(rest[target - 1])) target -= 1;
  return restack(composition, [...rest.slice(0, target), ...moving, ...rest.slice(target)]);
}

/**
 * Drops layers from the layer list just above `belowId`, or at the bottom.
 * A layer dropped between two members of a group joins it; one dragged clear of
 * its own group leaves it.
 */
export function moveAbove(composition: CoverComposition, ids: readonly string[], belowId: string | null): CoverComposition {
  const wanted = new Set(ids);
  if (belowId !== null && wanted.has(belowId)) return composition;
  const stack = stackOf(composition);
  const moving = stack.filter((element) => wanted.has(element.id));
  const rest = stack.filter((element) => !wanted.has(element.id));
  const at = belowId === null ? 0 : rest.findIndex((element) => element.id === belowId) + 1;
  if (!moving.length || (belowId !== null && at === 0)) return composition;
  const lower = rest[at - 1]?.groupId;
  const upper = rest[at]?.groupId;
  const wholeGroups = moving.every((element) => element.groupId && !rest.some((other) => other.groupId === element.groupId));
  const settled = moving.map((element): CoverElement => {
    if (lower && lower === upper) return { ...element, groupId: lower };
    if (wholeGroups || !element.groupId || element.groupId === lower || element.groupId === upper) return element;
    return withoutGroup(element);
  });
  return dropLonelyGroups(restack(composition, [...rest.slice(0, at), ...settled, ...rest.slice(at)]));
}

/* ── Alignment ──────────────────────────────────────── */

export type AlignEdge = "left" | "centre" | "right" | "top" | "middle" | "bottom";

const PAGE: Box = { x: 0, y: 0, width: COVER_WIDTH_MM, height: COVER_HEIGHT_MM };

function alignOffset(box: Box, target: Box, edge: AlignEdge): Point {
  switch (edge) {
    case "left": return { x: target.x - box.x, y: 0 };
    case "centre": return { x: target.x + target.width / 2 - box.x - box.width / 2, y: 0 };
    case "right": return { x: target.x + target.width - box.x - box.width, y: 0 };
    case "top": return { x: 0, y: target.y - box.y };
    case "middle": return { x: 0, y: target.y + target.height / 2 - box.y - box.height / 2 };
    case "bottom": return { x: 0, y: target.y + target.height - box.y - box.height };
  }
}

/** Groups move as one piece when they are aligned with other layers. */
function unitsOf(composition: CoverComposition, ids: readonly string[]): CoverElement[][] {
  const units = new Map<string, CoverElement[]>();
  for (const element of findLayers(composition, ids)) {
    const key = element.groupId ? `group:${element.groupId}` : element.id;
    units.set(key, [...(units.get(key) ?? []), element]);
  }
  return [...units.values()];
}

function shiftUnits(composition: CoverComposition, moves: readonly { unit: readonly CoverElement[]; by: Point }[]): CoverComposition {
  const offsets = new Map(moves.flatMap(({ unit, by }) => unit.map((element) => [element.id, by] as const)));
  return mapLayers(composition, [...offsets.keys()], (element) => {
    const by = offsets.get(element.id)!;
    return by.x || by.y ? { ...element, x: element.x + by.x, y: element.y + by.y } : element;
  });
}

/** Lines the selection up with the page as one piece. */
export function alignToPage(composition: CoverComposition, ids: readonly string[], edge: AlignEdge, inset = 0): CoverComposition {
  const elements = findLayers(composition, ids).filter((element) => !element.locked);
  const box = boundsOfLayers(elements);
  if (!box) return composition;
  const target = { x: PAGE.x + inset, y: PAGE.y + inset, width: PAGE.width - inset * 2, height: PAGE.height - inset * 2 };
  return shiftUnits(composition, [{ unit: elements, by: alignOffset(box, target, edge) }]);
}

/** Lines selected layers up with each other. */
export function alignTogether(composition: CoverComposition, ids: readonly string[], edge: AlignEdge): CoverComposition {
  const units = unitsOf(composition, ids);
  const target = boundsOfLayers(units.flat());
  if (!target || units.length < 2) return composition;
  return shiftUnits(composition, units.filter((unit) => unit.every((element) => !element.locked)).map((unit) => ({ unit, by: alignOffset(boundsOfLayers(unit)!, target, edge) })));
}

/** How many things alignment and distribution would move. */
export const unitCount = (composition: CoverComposition, ids: readonly string[]) => unitsOf(composition, ids).length;

/** Makes the space between three or more things equal; the outer two stay. */
export function distribute(composition: CoverComposition, ids: readonly string[], axis: "x" | "y"): CoverComposition {
  const size = axis === "x" ? "width" : "height";
  const units = unitsOf(composition, ids).map((unit) => ({ unit, box: boundsOfLayers(unit)! }));
  if (units.length < 3) return composition;
  units.sort((left, right) => left.box[axis] + left.box[size] / 2 - right.box[axis] - right.box[size] / 2);
  const first = units[0].box;
  const last = units[units.length - 1].box;
  const taken = units.reduce((total, { box }) => total + box[size], 0);
  const gap = (last[axis] + last[size] - first[axis] - taken) / (units.length - 1);
  let next = first[axis];
  return shiftUnits(composition, units.map(({ unit, box }) => {
    const by = next - box[axis];
    next += box[size] + gap;
    return { unit, by: axis === "x" ? { x: by, y: 0 } : { x: 0, y: by } };
  }));
}
