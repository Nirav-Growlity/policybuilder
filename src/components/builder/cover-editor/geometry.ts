import { COVER_HEIGHT_MM, COVER_MAX_ELEMENT_MM, COVER_WIDTH_MM } from "@/lib/cover-composition";

/** Everything here is in page millimetres and CSS degrees (clockwise). */
export type Point = { x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number };
export type RotatedBox = Box & { rotation: number };
export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export const HANDLES: readonly Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
export const MIN_ELEMENT_MM = 1;

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export const roundTo = (value: number, decimals = 2) => Math.round(value * 10 ** decimals) / 10 ** decimals;

/** Which way a handle pulls: -1, 0 or 1 on each axis. */
export function handleDirection(handle: Handle): Point {
  return {
    x: handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0,
    y: handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0,
  };
}

export function centreOf(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export function rotateVector(vector: Point, degrees: number): Point {
  const angle = degrees * Math.PI / 180;
  return { x: vector.x * Math.cos(angle) - vector.y * Math.sin(angle), y: vector.x * Math.sin(angle) + vector.y * Math.cos(angle) };
}

export function rotateAround(point: Point, centre: Point, degrees: number): Point {
  const turned = rotateVector({ x: point.x - centre.x, y: point.y - centre.y }, degrees);
  return { x: centre.x + turned.x, y: centre.y + turned.y };
}

/** Keeps an angle within -180 to 180. */
export function normalizeAngle(degrees: number): number {
  const turned = ((degrees % 360) + 540) % 360 - 180;
  return roundTo(turned === -180 ? 180 : turned);
}

/** The upright box around a rotated one. */
export function boundsOf(box: RotatedBox): Box {
  const angle = box.rotation * Math.PI / 180;
  const width = Math.abs(box.width * Math.cos(angle)) + Math.abs(box.height * Math.sin(angle));
  const height = Math.abs(box.width * Math.sin(angle)) + Math.abs(box.height * Math.cos(angle));
  const centre = centreOf(box);
  return { x: centre.x - width / 2, y: centre.y - height / 2, width, height };
}

export function unionOf(boxes: readonly Box[]): Box {
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** `tolerance` widens thin boxes, so a hairline can still be clicked. */
export function containsPoint(box: RotatedBox, point: Point, tolerance = 0): boolean {
  const centre = centreOf(box);
  const local = rotateAround(point, centre, -box.rotation);
  return Math.abs(local.x - centre.x) <= Math.max(box.width / 2, tolerance) && Math.abs(local.y - centre.y) <= Math.max(box.height / 2, tolerance);
}

export function boxesOverlap(left: Box, right: Box): boolean {
  return left.x < right.x + right.width && right.x < left.x + left.width && left.y < right.y + right.height && right.y < left.y + left.height;
}

export function boxFromPoints(first: Point, second: Point): Box {
  return { x: Math.min(first.x, second.x), y: Math.min(first.y, second.y), width: Math.abs(first.x - second.x), height: Math.abs(first.y - second.y) };
}

const limitSize = (value: number) => clamp(value, MIN_ELEMENT_MM, COVER_MAX_ELEMENT_MM);

/** The size a drag of `delta` (page mm) gives, measured along the box's own axes. */
export function draggedSize(start: RotatedBox, handle: Handle, delta: Point, keepRatio: boolean): { width: number; height: number } {
  const direction = handleDirection(handle);
  const local = rotateVector(delta, -start.rotation);
  const width = start.width + direction.x * local.x;
  const height = start.height + direction.y * local.y;
  if (!keepRatio) return { width: limitSize(width), height: limitSize(height) };
  // A corner follows the pointer along the diagonal; a side scales by its own length.
  const wanted = !direction.y ? width / start.width
    : !direction.x ? height / start.height
      : (width * start.width + height * start.height) / (start.width ** 2 + start.height ** 2);
  return scaledSize(start, wanted);
}

/** Scales a size without letting either side leave the allowed range. */
export function scaledSize(start: { width: number; height: number }, scale: number): { width: number; height: number } {
  const smallest = MIN_ELEMENT_MM / Math.min(start.width, start.height);
  const largest = COVER_MAX_ELEMENT_MM / Math.max(start.width, start.height);
  const allowed = clamp(scale, Math.min(smallest, 1), Math.max(largest, 1));
  return { width: start.width * allowed, height: start.height * allowed };
}

/**
 * Gives a box a new size while one of its points stays where it is on the page,
 * however the box is rotated. `anchor` is that point: 0 is left/top, 1 is right/bottom.
 */
export function resizeAround(start: RotatedBox, size: { width: number; height: number }, anchor: Point): Box {
  const centre = centreOf(start);
  const still = rotateVector({ x: (anchor.x - 0.5) * start.width, y: (anchor.y - 0.5) * start.height }, start.rotation);
  const offset = rotateVector({ x: (anchor.x - 0.5) * size.width, y: (anchor.y - 0.5) * size.height }, start.rotation);
  return {
    x: centre.x + still.x - offset.x - size.width / 2,
    y: centre.y + still.y - offset.y - size.height / 2,
    width: size.width,
    height: size.height,
  };
}

/** The point that stays still when `handle` is dragged: the opposite side or corner. */
export function handleAnchor(handle: Handle): Point {
  const direction = handleDirection(handle);
  return { x: (1 - direction.x) / 2, y: (1 - direction.y) / 2 };
}

/** A layer may bleed off the page as long as its centre stays on it. */
export function limitMove(boxes: readonly Box[], delta: Point): Point {
  const centres = boxes.map(centreOf);
  const range = (values: number[], size: number, wanted: number) => {
    const lowest = Math.max(...values.map((value) => -value));
    const highest = Math.min(...values.map((value) => size - value));
    return lowest > highest ? 0 : clamp(wanted, lowest, highest);
  };
  return {
    x: range(centres.map((centre) => centre.x), COVER_WIDTH_MM, delta.x),
    y: range(centres.map((centre) => centre.y), COVER_HEIGHT_MM, delta.y),
  };
}

export function snapAngle(degrees: number, { step, tolerance }: { step: number; tolerance: number }): number {
  const nearest = Math.round(degrees / step) * step;
  return Math.abs(degrees - nearest) <= tolerance ? nearest : degrees;
}

/** Arrow cursor that matches a handle after rotation. */
export function handleCursor(handle: Handle, rotation: number): string {
  const direction = handleDirection(handle);
  const angle = (Math.atan2(direction.y, direction.x) * 180 / Math.PI + rotation + 720) % 180;
  return angle < 22.5 || angle >= 157.5 ? "ew-resize" : angle < 67.5 ? "nwse-resize" : angle < 112.5 ? "ns-resize" : "nesw-resize";
}
