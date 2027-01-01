import type { CoverComposition, CoverElement, Policy } from "@/lib/types";
import { boundsOf, centreOf, clamp, draggedSize, handleAnchor, handleDirection, limitMove, normalizeAngle, resizeAround, rotateAround, scaledSize, type Box, type Handle, type Point } from "./geometry";
import { findLayers, mapLayers } from "./layers";
import { refitText, textLayout } from "./text-fit";

export const FONT_MIN_PT = 4;
export const FONT_MAX_PT = 96;

export function moveLayers(composition: CoverComposition, ids: readonly string[], delta: Point): CoverComposition {
  const by = limitMove(findLayers(composition, ids), delta);
  return mapLayers(composition, ids, (element) => ({ ...element, x: element.x + by.x, y: element.y + by.y }));
}

/** Whether dragging a corner keeps the proportions when Shift is up. Shift turns it round. */
export function keepsRatio(element: CoverElement, shift: boolean): boolean {
  if (element.type === "text") return true;
  return (element.aspectLocked ?? element.type !== "shape") !== shift;
}

/** Text scales as a whole: type, spacing and width together, so its lines do not move. */
function scaleText(policy: Policy, element: Extract<CoverElement, { type: "text" }>, scale: number, anchor: Point): CoverElement {
  const fontSize = clamp(Math.floor(element.fontSize * scale * 100) / 100, FONT_MIN_PT, FONT_MAX_PT);
  const applied = fontSize / element.fontSize;
  const width = scaledSize(element, applied).width;
  const scaled = { ...element, fontSize, letterSpacing: clamp(element.letterSpacing * applied, -2, 20), width };
  const height = Math.max(element.height * applied, textLayout(policy, scaled).contentHeightMm);
  return { ...scaled, ...resizeAround(element, { width, height }, anchor) };
}

/** One layer, dragged by a handle. `width` replaces the dragged width when an edge has snapped. */
export function resizeLayer(policy: Policy, element: CoverElement, handle: Handle, delta: Point, shift: boolean): CoverElement {
  const direction = handleDirection(handle);
  const corner = Boolean(direction.x && direction.y);
  const anchor = handleAnchor(handle);
  if (element.type === "text") {
    if (corner) return scaleText(policy, element, draggedSize(element, handle, delta, true).width / element.width, anchor);
    const size = draggedSize(element, handle, delta, false);
    if (direction.x) {
      // The height follows the text, hanging from the edge the text is aligned to.
      return refitText(policy, element, { ...element, ...resizeAround(element, { width: size.width, height: element.height }, anchor) });
    }
    const height = Math.max(size.height, textLayout(policy, element).contentHeightMm);
    return { ...element, ...resizeAround(element, { width: element.width, height }, anchor) };
  }
  const keep = corner ? keepsRatio(element, shift) : shift;
  const size = draggedSize(element, handle, delta, keep);
  const box = resizeAround(element, size, anchor);
  return element.type === "shape" && element.shape === "line" && !direction.y ? { ...element, ...box, height: element.height, y: box.y + (box.height - element.height) / 2 } : { ...element, ...box };
}

/** Several layers stretched together from one frame to another. */
export function scaleLayers(policy: Policy, composition: CoverComposition, ids: readonly string[], from: Box, to: Box): CoverComposition {
  const scaleX = to.width / from.width;
  const scaleY = to.height / from.height;
  const even = Math.abs(scaleX - scaleY) < 0.0005;
  return mapLayers(composition, ids, (element) => {
    const centre = centreOf(element);
    const moved = { x: to.x + (centre.x - from.x) * scaleX, y: to.y + (centre.y - from.y) * scaleY };
    const at = (next: CoverElement): CoverElement => ({ ...next, x: moved.x - next.width / 2, y: moved.y - next.height / 2 });
    if (even) {
      if (element.type === "text") return at(scaleText(policy, element, scaleX, { x: 0.5, y: 0.5 }));
      const size = scaledSize(element, scaleX);
      if (element.type === "shape") return at({ ...element, ...size, cornerRadius: element.cornerRadius * scaleX, strokeWidth: element.strokeWidth * scaleX });
      return at({ ...element, ...size, ...(element.type === "image" && element.cornerRadius ? { cornerRadius: element.cornerRadius * scaleX } : {}) });
    }
    const quarterTurn = Math.abs(Math.abs(element.rotation) - 90) < 0.5;
    const upright = Math.abs(element.rotation) < 0.5 || Math.abs(element.rotation) > 179.5;
    if (!upright && !quarterTurn) return at(element);
    const size = { width: Math.max(1, element.width * (quarterTurn ? scaleY : scaleX)), height: Math.max(1, element.height * (quarterTurn ? scaleX : scaleY)) };
    if (element.type !== "text") return at({ ...element, ...size });
    // Stretching text only changes its line length; its top edge follows the frame.
    const top = to.y + (boundsOf(element).y - from.y) * scaleY;
    const refit = refitText(policy, element, { ...element, width: size.width });
    return upright ? { ...refit, x: moved.x - refit.width / 2, y: top } : at(refit);
  });
}

export function rotateLayers(composition: CoverComposition, ids: readonly string[], degrees: number, centre: Point): CoverComposition {
  return mapLayers(composition, ids, (element) => {
    const moved = rotateAround(centreOf(element), centre, degrees);
    return { ...element, x: moved.x - element.width / 2, y: moved.y - element.height / 2, rotation: normalizeAngle(element.rotation + degrees) };
  });
}
