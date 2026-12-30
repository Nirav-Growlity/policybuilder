import { COVER_HEIGHT_MM, COVER_WIDTH_MM } from "@/lib/cover-composition";
import { getPolicyDocumentTheme } from "@/lib/document-themes";
import { pageMarginMm } from "@/lib/page-geometry";
import type { CoverComposition, CoverElement } from "@/lib/types";
import { currentComposition, selectedLayers, type CoverEditorApi, type EditorState } from "./editor-store";
import { boundsOf, boxFromPoints, centreOf, containsPoint, draggedSize, handleAnchor, handleCursor, handleDirection, normalizeAngle, resizeAround, roundTo, snapAngle, type Box, type Handle, type Point, type RotatedBox } from "./geometry";
import { addLayers, boundsOfLayers, copyLayers, findLayer, layerAt, layersIn, mapLayers, roomProblem, toggleSelection, withGroups } from "./layers";
import { resizeGuides, snapMove, snapResize, type SnapOptions } from "./snapping";
import { keepsRatio, moveLayers, resizeLayer, rotateLayers, scaleLayers } from "./transforms";
import type { CanvasView } from "./view";

const SNAP_PX = 6;
const DOUBLE_CLICK_MS = 400;
const EDGE_PX = 28;
export const GRID_MM = 5;

type Session = {
  kind: EditorState["gesture"];
  update: (event: PointerEvent) => void;
  /** Ends without a drag, as a click. */
  click?: (event: PointerEvent) => void;
  finish: () => void;
  cancel: () => void;
  cursor?: string;
  /** Pans start at once; everything else waits until the pointer really moves. */
  immediate?: boolean;
};

const clientOf = (event: { clientX: number; clientY: number }): Point => ({ x: event.clientX, y: event.clientY });
const show = (value: number) => String(roundTo(value, 1));
const QUIET: Partial<EditorState> = { guides: [], gaps: [], badge: null, marquee: null };

/** A layer as large as the page acts like a background: dragging across it draws a selection. */
const coversPage = (element: CoverElement) => {
  const box = boundsOf(element);
  return box.x <= 1 && box.y <= 1 && box.x + box.width >= COVER_WIDTH_MM - 1 && box.y + box.height >= COVER_HEIGHT_MM - 1;
};

/** The frame the handles are drawn on: the layer's own for one, an upright one for several. */
export function selectionFrame(elements: readonly CoverElement[]): RotatedBox | null {
  if (elements.length === 1) {
    const [{ x, y, width, height, rotation }] = elements;
    return { x, y, width, height, rotation };
  }
  const box = boundsOfLayers(elements);
  return box ? { ...box, rotation: 0 } : null;
}

/**
 * Pointer input on the canvas: select, move, resize, rotate, marquee, pan and
 * pinch. Changes are shown at most once per frame and recorded when the pointer is lifted.
 */
export function attachCanvasGestures(viewport: HTMLElement, editor: CoverEditorApi, view: CanvasView): () => void {
  const { get, set } = editor;
  const touches = new Map<number, Point>();
  let session: (Session & { pointerId: number; origin: Point; started: boolean; threshold: number }) | null = null;
  let pinch: { distance: number; centre: Point; scale: number } | null = null;
  let latest: PointerEvent | null = null;
  let frame = 0;
  let spaceHeld = false;
  let lastClick: { at: number; id: string } | null = null;

  const point = (event: { clientX: number; clientY: number }) => view.pagePoint(clientOf(event));
  const composition = () => currentComposition(get());

  function snapOptions(moving: readonly string[]): SnapOptions {
    const { scale, showGrid, policy } = get();
    const skip = new Set(moving);
    return {
      others: composition().elements.filter((element) => element.visible && !skip.has(element.id)).map(boundsOf),
      threshold: SNAP_PX / scale,
      margin: pageMarginMm(getPolicyDocumentTheme(policy).pageBorder),
      ...(showGrid ? { grid: GRID_MM } : {}),
    };
  }
  const snapping = (event: PointerEvent) => get().snap && !event.ctrlKey && !event.metaKey;

  /* ── Sessions ─────────────────────────────────────── */

  function panSession(event: PointerEvent): Session {
    let last = clientOf(event);
    return {
      kind: "pan",
      immediate: true,
      cursor: "grabbing",
      update(next) {
        viewport.scrollBy({ left: last.x - next.clientX, top: last.y - next.clientY, behavior: "instant" });
        last = clientOf(next);
      },
      finish: () => undefined,
      cancel: () => undefined,
    };
  }

  function marqueeSession(event: PointerEvent, hit?: CoverElement): Session {
    const from = point(event);
    const kept = event.shiftKey ? get().selection : [];
    return {
      kind: "marquee",
      update(next) {
        const area = boxFromPoints(from, point(next));
        const selection = [...new Set([...kept, ...layersIn(composition(), area).filter((id) => !coversPage(findLayer(composition(), id)!))])];
        set({ marquee: area, selection });
      },
      click(next) {
        if (hit) clickLayer(hit, next, get().selection);
        else if (!event.shiftKey) editor.select([]);
      },
      finish: () => undefined,
      cancel: () => set({ selection: kept }),
    };
  }

  function moveSession(event: PointerEvent, hit: CoverElement | undefined, previous: string[]): Session {
    const from = point(event);
    const start = composition();
    const selection = get().selection;
    const ids = selectedLayers(get()).filter((element) => !element.locked).map((element) => element.id);
    const elements = start.elements.filter((element) => ids.includes(element.id));
    const box = boundsOfLayers(elements);
    const options = snapOptions(ids);
    let copies: CoverElement[] | null = null;
    return {
      kind: "move",
      cursor: "move",
      update(next) {
        if (!box) return;
        const to = point(next);
        let delta = { x: to.x - from.x, y: to.y - from.y };
        const straight = next.shiftKey ? (Math.abs(delta.x) >= Math.abs(delta.y) ? "x" : "y") : null;
        if (straight === "x") delta = { x: delta.x, y: 0 };
        if (straight === "y") delta = { x: 0, y: delta.y };
        // Alt leaves the originals in place and moves copies of them.
        if (next.altKey && !copies) {
          copies = copyLayers(elements, { x: 0, y: 0 });
          const problem = roomProblem(start, copies);
          if (problem) {
            copies = null;
            if (get().notice?.text !== problem) editor.notify(problem, "error");
          }
        }
        const copying = next.altKey ? copies : null;
        const base = copying ? addLayers(start, copying) : start;
        const moving = copying ? copying.map((element) => element.id) : ids;
        const others = copying ? { ...options, others: [...options.others, ...elements.map(boundsOf)] } : options;
        const snap = snapping(next) ? snapMove({ ...box, x: box.x + delta.x, y: box.y + delta.y }, others) : null;
        const wanted = { x: delta.x + (straight === "y" ? 0 : snap?.x ?? 0), y: delta.y + (straight === "x" ? 0 : snap?.y ?? 0) };
        const moved = moveLayers(base, moving, wanted);
        const now = boundsOfLayers(moved.elements.filter((element) => moving.includes(element.id)))!;
        // The page edge can stop a layer short of its guide.
        const reached = Math.abs(now.x - box.x - wanted.x) < 0.01 && Math.abs(now.y - box.y - wanted.y) < 0.01;
        editor.showLive(moved, {
          selection: moving,
          guides: reached ? snap?.guides ?? [] : [],
          gaps: reached ? snap?.gaps ?? [] : [],
          badge: { text: `X ${show(now.x)}  Y ${show(now.y)}`, at: to },
        });
      },
      click(next) {
        if (next.shiftKey && hit) editor.select(toggleSelection(composition(), previous, hit.id));
        else if (hit) clickLayer(hit, next, previous);
      },
      finish: () => editor.commitLive(get().selection),
      cancel: () => editor.dropLive(selection),
    };
  }

  function resizeSession(event: PointerEvent, handle: Handle): Session | null {
    const start = composition();
    const elements = selectedLayers(get()).filter((element) => !element.locked);
    const ids = elements.map((element) => element.id);
    const box = selectionFrame(elements);
    if (!box) return null;
    const { policy } = get();
    const from = point(event);
    const options = snapOptions(ids);
    const direction = handleDirection(handle);
    const single = elements.length === 1 ? elements[0] : null;
    const upright = Math.abs(box.rotation) < 0.01;
    const hasText = elements.some((element) => element.type === "text");
    const corner = Boolean(direction.x && direction.y);

    const resized = (delta: Point, shift: boolean): { composition: CoverComposition; frame: Box; element?: CoverElement } => {
      if (single) {
        const element = resizeLayer(policy, single, handle, delta, shift);
        return { composition: mapLayers(start, ids, () => element), frame: element, element };
      }
      const size = draggedSize(box, handle, delta, corner && (hasText || !shift));
      const to = resizeAround(box, size, handleAnchor(handle));
      return { composition: scaleLayers(policy, start, ids, box, to), frame: to };
    };

    return {
      kind: "resize",
      cursor: handleCursor(handle, box.rotation),
      update(next) {
        const to = point(next);
        const delta = { x: to.x - from.x, y: to.y - from.y };
        let result = resized(delta, next.shiftKey);
        let guides: EditorState["guides"] = [];
        if (upright && snapping(next)) {
          const pull = snapResize(result.frame, handle, options);
          if (pull.x || pull.y) {
            const ratio = corner && (single ? keepsRatio(single, next.shiftKey) : hasText || !next.shiftKey);
            const { frame: free } = result;
            let width = free.width + direction.x * pull.x;
            let height = free.height + direction.y * pull.y;
            if (ratio) {
              // Only one edge can land on a line; the other follows the proportions.
              const byWidth = pull.x && (!pull.y || Math.abs(pull.x) <= Math.abs(pull.y));
              if (byWidth) height = box.height * width / box.width;
              else width = box.width * height / box.height;
            }
            result = resized({ x: direction.x * (width - box.width), y: direction.y * (height - box.height) }, next.shiftKey);
          }
          guides = resizeGuides(result.frame, handle, options);
        }
        const text = result.element?.type === "text" && corner ? `${show(result.element.fontSize)} pt` : `${show(result.frame.width)} × ${show(result.frame.height)} mm`;
        editor.showLive(result.composition, { guides, badge: { text, at: to } });
      },
      finish: () => editor.commitLive(),
      cancel: () => editor.dropLive(),
    };
  }

  function rotateSession(event: PointerEvent): Session | null {
    const start = composition();
    const elements = selectedLayers(get()).filter((element) => !element.locked);
    const ids = elements.map((element) => element.id);
    const box = selectionFrame(elements);
    if (!box) return null;
    const centre = centreOf(box);
    const angleOf = (at: Point) => Math.atan2(at.y - centre.y, at.x - centre.x) * 180 / Math.PI;
    const from = angleOf(point(event));
    return {
      kind: "rotate",
      cursor: "grabbing",
      update(next) {
        const to = point(next);
        const wanted = normalizeAngle(box.rotation + angleOf(to) - from);
        const angle = next.shiftKey ? snapAngle(wanted, { step: 15, tolerance: 7.5 }) : snapping(next) ? snapAngle(wanted, { step: 90, tolerance: 2.5 }) : wanted;
        const turned = rotateLayers(start, ids, angle - box.rotation, centre);
        editor.showLive(turned, { badge: { text: `${show(normalizeAngle(angle))}°`, at: to } });
      },
      finish: () => editor.commitLive(),
      cancel: () => editor.dropLive(),
    };
  }

  /* ── Clicks ───────────────────────────────────────── */

  function clickLayer(hit: CoverElement, event: PointerEvent, previous: readonly string[]) {
    const again = lastClick && lastClick.id === hit.id && event.timeStamp - lastClick.at < DOUBLE_CLICK_MS;
    lastClick = again ? null : { at: event.timeStamp, id: hit.id };
    if (event.shiftKey) return editor.select(toggleSelection(composition(), previous, hit.id));
    if (again) {
      // A second click goes into a group, and into text.
      if (hit.type === "text") editor.startEditing(hit.id);
      else editor.select([hit.id]);
      return;
    }
    const alone = get().selection.length === 1 && get().selection[0] === hit.id;
    if (!alone) editor.select(withGroups(composition(), [hit.id]));
  }

  /* ── Pointer events ───────────────────────────────── */

  function begin(event: PointerEvent, next: Session | null) {
    if (!next) return;
    session = { ...next, pointerId: event.pointerId, origin: clientOf(event), started: false, threshold: event.pointerType === "mouse" ? 3 : 6 };
    viewport.setPointerCapture(event.pointerId);
    if (next.immediate) start();
  }

  function start() {
    if (!session) return;
    session.started = true;
    if (session.cursor) viewport.style.cursor = session.cursor;
    set({ gesture: session.kind, hovered: null });
  }

  function end(keep: boolean) {
    if (!session) return;
    cancelAnimationFrame(frame);
    frame = 0;
    const done = session;
    if (keep && done.started && latest) done.update(latest);
    session = null;
    latest = null;
    viewport.style.cursor = "";
    set({ gesture: null, ...QUIET });
    if (!done.started) return;
    if (keep) done.finish();
    else done.cancel();
  }

  function pinchState() {
    const [first, second] = [...touches.values()];
    return { distance: Math.hypot(first.x - second.x, first.y - second.y), centre: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 } };
  }

  function onPointerDown(event: PointerEvent) {
    const target = event.target as Element;
    if (target.closest("[data-canvas-ui]")) return;
    // The field reaches past its layer so no letter is cut off; a press out there is a press on the page.
    const typing = target.closest("[data-inline-text]") && findLayer(composition(), get().editing?.id);
    if (typing && containsPoint(typing, point(event), 3 / get().scale)) return;
    if (event.pointerType === "touch") {
      touches.set(event.pointerId, clientOf(event));
      if (touches.size === 2) {
        end(false);
        pinch = { ...pinchState(), scale: get().scale };
        return;
      }
      if (touches.size > 2) return;
    }
    if (session) return;
    if (get().editing) editor.finishEditing(true);
    editor.settle();
    view.focus();
    if (event.button === 1 || (event.button === 0 && spaceHeld) || (event.button === 0 && get().preview)) {
      event.preventDefault();
      return begin(event, panSession(event));
    }
    const at = point(event);
    const reach = (event.pointerType === "mouse" ? 4 : 10) / get().scale;
    const hit = layerAt(composition(), at, reach);
    if (event.button === 2) {
      if (hit && !get().selection.includes(hit.id)) editor.select(withGroups(composition(), [hit.id]));
      else if (!hit) editor.select([]);
      return;
    }
    if (event.button !== 0) return;

    const handle = target.closest<HTMLElement>("[data-handle]")?.dataset.handle;
    if (handle === "rotate") return begin(event, rotateSession(event));
    if (handle) return begin(event, resizeSession(event, handle as Handle));

    const previous = get().selection;
    const selected = selectedLayers(get());
    const inside = selected.some((element) => !element.locked && element.visible && containsPoint(element, at, reach));
    if (inside || (hit && previous.includes(hit.id))) return begin(event, moveSession(event, hit, previous));
    if (hit && !coversPage(hit)) {
      const group = withGroups(composition(), [hit.id]);
      editor.select(event.shiftKey ? [...new Set([...previous, ...group])] : group);
      return begin(event, moveSession(event, hit, previous));
    }
    // One finger on empty canvas moves the page; the mouse draws a selection.
    if (event.pointerType === "touch") return begin(event, { ...panSession(event), immediate: false, click: (up) => hit ? clickLayer(hit, up, previous) : editor.select([]) });
    begin(event, marqueeSession(event, hit));
  }

  function onFrame() {
    frame = 0;
    if (!session?.started || !latest) return;
    session.update(latest);
    // Near an edge the canvas scrolls along, and the drag goes on.
    if (session.kind === "pan") return;
    const box = viewport.getBoundingClientRect();
    const pull = (value: number, low: number, high: number) => value < low + EDGE_PX ? value - low - EDGE_PX : value > high - EDGE_PX ? value - high + EDGE_PX : 0;
    const by = { x: pull(latest.clientX, box.left, box.right) / 3, y: pull(latest.clientY, box.top, box.bottom) / 3 };
    if (!by.x && !by.y) return;
    const { scrollLeft, scrollTop } = viewport;
    viewport.scrollBy({ left: by.x, top: by.y, behavior: "instant" });
    if (viewport.scrollLeft !== scrollLeft || viewport.scrollTop !== scrollTop) frame = requestAnimationFrame(onFrame);
  }

  function onPointerMove(event: PointerEvent) {
    if (touches.has(event.pointerId)) touches.set(event.pointerId, clientOf(event));
    if (pinch && touches.size === 2) {
      const now = pinchState();
      view.zoomBy(pinch.scale * (now.distance / pinch.distance) / get().scale, now.centre);
      viewport.scrollBy({ left: pinch.centre.x - now.centre.x, top: pinch.centre.y - now.centre.y, behavior: "instant" });
      pinch = { ...pinch, centre: now.centre };
      return;
    }
    if (session) {
      if (event.pointerId !== session.pointerId) return;
      if (!session.started) {
        if (Math.hypot(event.clientX - session.origin.x, event.clientY - session.origin.y) < session.threshold) return;
        start();
      }
      latest = event;
      if (!frame) frame = requestAnimationFrame(onFrame);
      return;
    }
    if (event.pointerType !== "mouse" || event.buttons || get().preview || get().editing) return;
    const over = (event.target as Element).closest("[data-canvas-ui], [data-handle]") ? undefined : layerAt(composition(), point(event), 4 / get().scale);
    const hovered = over?.id ?? null;
    if (hovered !== get().hovered) set({ hovered });
  }

  function onPointerUp(event: PointerEvent) {
    touches.delete(event.pointerId);
    if (pinch) {
      if (touches.size === 0) pinch = null;
      return;
    }
    if (!session || event.pointerId !== session.pointerId) return;
    if (session.started) {
      latest = event;
      return end(true);
    }
    const { click } = session;
    end(false);
    click?.(event);
  }

  function onPointerCancel(event: PointerEvent) {
    touches.delete(event.pointerId);
    if (touches.size === 0) pinch = null;
    if (session?.pointerId === event.pointerId) end(false);
  }

  function onPointerLeave() {
    if (!session && get().hovered) set({ hovered: null });
  }

  function onWheel(event: WheelEvent) {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (session) return;
    const amount = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    view.zoomBy(Math.exp(-Math.max(-120, Math.min(120, amount)) * 0.0035), clientOf(event));
  }

  /* ── Keys that change a gesture ───────────────────── */

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && session?.started) {
      event.preventDefault();
      event.stopImmediatePropagation();
      end(false);
      return;
    }
    // Shift, Alt and Ctrl act on a drag straight away, without waiting for the pointer to move.
    if (session?.started && latest && ["Shift", "Alt", "Control", "Meta"].includes(event.key)) {
      event.preventDefault();
      replay(event);
    }
    const target = event.target as HTMLElement;
    if (event.code === "Space" && !spaceHeld && (target === viewport || target === document.body)) {
      event.preventDefault();
      spaceHeld = true;
      if (!session) viewport.style.cursor = "grab";
    } else if (event.code === "Space" && spaceHeld) event.preventDefault();
  }
  function onKeyUp(event: KeyboardEvent) {
    if (session?.started && latest) replay(event);
    if (event.code !== "Space") return;
    spaceHeld = false;
    if (!session) viewport.style.cursor = "";
  }
  function replay(event: KeyboardEvent) {
    if (!latest) return;
    latest = new PointerEvent("pointermove", { clientX: latest.clientX, clientY: latest.clientY, shiftKey: event.shiftKey, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey });
    if (!frame) frame = requestAnimationFrame(onFrame);
  }
  function onBlur() {
    spaceHeld = false;
    viewport.style.cursor = "";
  }
  const onContextMenu = () => { if (session) end(false); };

  viewport.addEventListener("pointerdown", onPointerDown);
  viewport.addEventListener("pointermove", onPointerMove);
  viewport.addEventListener("pointerup", onPointerUp);
  viewport.addEventListener("pointercancel", onPointerCancel);
  viewport.addEventListener("pointerleave", onPointerLeave);
  viewport.addEventListener("contextmenu", onContextMenu);
  viewport.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", onBlur);
  return () => {
    end(false);
    viewport.removeEventListener("pointerdown", onPointerDown);
    viewport.removeEventListener("pointermove", onPointerMove);
    viewport.removeEventListener("pointerup", onPointerUp);
    viewport.removeEventListener("pointercancel", onPointerCancel);
    viewport.removeEventListener("pointerleave", onPointerLeave);
    viewport.removeEventListener("contextmenu", onContextMenu);
    viewport.removeEventListener("wheel", onWheel);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onBlur);
  };
}
