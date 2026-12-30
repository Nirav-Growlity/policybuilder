import { flushSync } from "react-dom";
import { COVER_HEIGHT_MM, COVER_WIDTH_MM } from "@/lib/cover-composition";
import { MAX_ZOOM, MIN_ZOOM, REAL_SIZE_SCALE, type CoverEditorApi } from "./editor-store";
import { clamp, type Point } from "./geometry";

export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4] as const;

export type CanvasView = ReturnType<typeof createView>;

/** Space around a fitted page, for its shadow and for handles that stick out. */
const paddingFor = (width: number) => width < 640 ? 20 : 44;

/** Zoom and scrolling. The canvas hands over its elements once they exist. */
export function createView(editor: CoverEditorApi) {
  let viewport: HTMLElement | null = null;
  let page: HTMLElement | null = null;

  function fittedScale(): number {
    if (!viewport) return editor.get().scale;
    const padding = paddingFor(viewport.clientWidth);
    const wide = (viewport.clientWidth - padding * 2) / COVER_WIDTH_MM;
    const high = (viewport.clientHeight - padding * 2) / COVER_HEIGHT_MM;
    return Math.max(MIN_ZOOM * REAL_SIZE_SCALE, Math.min(wide, high));
  }

  /** Zooms while the page point under `anchor` stays where it is on screen. */
  function zoomTo(zoom: number | "fit", anchor?: Point) {
    if (!viewport || !page) return;
    if (zoom === "fit") {
      editor.set({ zoom, scale: fittedScale() });
      return;
    }
    const next = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    const frame = viewport.getBoundingClientRect();
    const at = anchor ?? { x: frame.left + frame.width / 2, y: frame.top + frame.height / 2 };
    const before = page.getBoundingClientRect();
    const share = { x: (at.x - before.left) / before.width, y: (at.y - before.top) / before.height };
    flushSync(() => editor.set({ zoom: next, scale: next * REAL_SIZE_SCALE }));
    const after = page.getBoundingClientRect();
    viewport.scrollBy({ left: after.left + share.x * after.width - at.x, top: after.top + share.y * after.height - at.y, behavior: "instant" });
  }

  const currentZoom = () => editor.get().scale / REAL_SIZE_SCALE;

  return {
    attach(nextViewport: HTMLElement, nextPage: HTMLElement) {
      viewport = nextViewport;
      page = nextPage;
      const refit = () => { if (editor.get().zoom === "fit") editor.set({ scale: fittedScale() }); };
      refit();
      const observer = new ResizeObserver(refit);
      observer.observe(nextViewport);
      return () => {
        observer.disconnect();
        viewport = null;
        page = null;
      };
    },
    zoomTo,
    zoomBy: (factor: number, anchor?: Point) => zoomTo(currentZoom() * factor, anchor),
    /** The next round zoom level up or down. */
    zoomStep(direction: 1 | -1) {
      const zoom = currentZoom();
      const next = direction === 1 ? ZOOM_STEPS.find((step) => step > zoom + 0.01) : ZOOM_STEPS.findLast((step) => step < zoom - 0.01);
      zoomTo(next ?? (direction === 1 ? MAX_ZOOM : MIN_ZOOM));
    },
    pagePoint(client: Point): Point {
      const frame = page?.getBoundingClientRect();
      const { scale } = editor.get();
      return frame ? { x: (client.x - frame.left) / scale, y: (client.y - frame.top) / scale } : { x: 0, y: 0 };
    },
    focus: () => viewport?.focus({ preventScroll: true }),
  };
}
