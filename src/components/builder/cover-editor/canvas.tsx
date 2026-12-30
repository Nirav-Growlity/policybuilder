"use client";

import * as React from "react";
import { ImageOff } from "lucide-react";
import { clsx } from "clsx";
import { COVER_HEIGHT_MM, COVER_WIDTH_MM, coverTextValue } from "@/lib/cover-composition";
import { pageBorderAppliesToPage, pageMarginMm } from "@/lib/page-geometry";
import type { CoverElement } from "@/lib/types";
import { CoverBackgroundLayer, CoverLayerContent, coverElementBoxStyle } from "@/components/policy/cover-layers";
import { attachCanvasGestures, GRID_MM } from "./canvas-gestures";
import { AUTHORED_FRAME, useBackground, useEditor, useTheme, useTools } from "./context";
import { CanvasMenu } from "./canvas-menu";
import { currentComposition, shownComposition } from "./editor-store";
import { InlineText } from "./inline-text";
import { findLayer, stackOf } from "./layers";
import { MissingPicture, pictureOf } from "./missing-picture";
import { CanvasOverlay } from "./overlay";
import { printedHeight } from "./text-fit";
import styles from "./cover-editor.module.css";

/** The page on its surface, drawn exactly as it prints, with the editing marks above it. */
export function Canvas() {
  const { editor, view } = useTools();
  const viewport = React.useRef<HTMLDivElement>(null);
  const page = React.useRef<HTMLDivElement>(null);
  const scale = useEditor((state) => state.scale);
  const ids = useEditor((state) => stackOf(shownComposition(state)).filter((element) => element.visible).map((element) => element.id));
  const count = useEditor((state) => state.selection.length);
  const preview = useEditor((state) => state.preview);
  const trying = useEditor((state) => state.trial !== null);

  React.useLayoutEffect(() => {
    if (!viewport.current || !page.current) return;
    const detach = view.attach(viewport.current, page.current);
    const release = attachCanvasGestures(viewport.current, editor, view);
    return () => {
      release();
      detach();
    };
  }, [editor, view]);

  // Pictures that failed because the connection was gone may load now.
  React.useEffect(() => {
    const retry = () => editor.set({ missing: [] });
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [editor]);

  function onPictureError(event: React.SyntheticEvent) {
    if (!(event.target instanceof HTMLImageElement)) return;
    const state = editor.get();
    const id = event.target.closest("[data-cover-layer]")?.getAttribute("data-cover-layer");
    const reference = id ? pictureOf(findLayer(shownComposition(state), id), state.policy) : shownComposition(state).background.assetId;
    if (reference) editor.pictureMissing(reference);
  }

  return (
    <div className={styles.canvas}>
      <CanvasMenu>
        <div
          ref={viewport}
          data-cover-canvas
          tabIndex={0}
          role="group"
          aria-label={`Cover page. ${count ? `${count} selected. ` : ""}Press N for the next layer and question mark for shortcuts.`}
          className={styles.viewport}
          data-preview={preview || undefined}
        >
          <div className={styles.stage}>
            <div ref={page} data-cover-page className={styles.pageFrame} style={{ width: COVER_WIDTH_MM * scale, height: COVER_HEIGHT_MM * scale }}>
              <div className={styles.page} onErrorCapture={onPictureError}>
                <PageBackground />
                {ids.map((id) => <CanvasLayer key={id} id={id} />)}
                <PrintFrame />
              </div>
              <PageMarks />
              {preview || trying ? null : <CanvasOverlay />}
            </div>
          </div>
        </div>
      </CanvasMenu>
    </div>
  );
}

function PageBackground() {
  const { assetScope } = useTools();
  const background = useBackground();
  const missing = useEditor((state) => state.missing.includes(background.assetId ?? ""));
  const composition = React.useMemo(() => ({ ...AUTHORED_FRAME, background: missing ? { ...background, assetId: undefined } : background }), [background, missing]);
  return <CoverBackgroundLayer composition={composition} assetScope={assetScope} />;
}

/** One layer. It reads only itself from the store, so moving a layer leaves the others alone. */
function CanvasLayer({ id }: { id: string }) {
  const element = useEditor((state) => findLayer(shownComposition(state), id));
  const editing = useEditor((state) => state.editing?.id === id ? state.editing : null);
  const policy = useEditor((state) => state.policy);
  if (!element) return null;
  const empty = element.type === "text" && !editing && !coverTextValue(policy, element).trim();
  return (
    <div data-cover-layer={id} className={clsx(styles.layer, editing && styles.layerEditing)} style={coverElementBoxStyle(element, printedHeight(policy, element))}>
      {editing && element.type === "text" ? <InlineText element={element} selectAll={editing.selectAll} />
        : empty ? <EmptyText />
          : <LayerContent element={element} />}
    </div>
  );
}

const PLACEMENT = new Set<string>(["x", "y", "zIndex", "rotation", "opacity", "locked", "name", "groupId"]);
/** Whether two versions of a layer look the same inside their box. */
function sameContent(left: CoverElement, right: CoverElement): boolean {
  if (left === right) return true;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((key) => PLACEMENT.has(key) || left[key as keyof CoverElement] === right[key as keyof CoverElement]);
}

const LayerContent = React.memo(function LayerContent({ element }: { element: CoverElement }) {
  const { assetScope } = useTools();
  const policy = useEditor((state) => state.policy);
  const missing = useEditor((state) => state.missing.includes(pictureOf(element, state.policy) ?? ""));
  const preview = useEditor((state) => state.preview);
  if (missing) return preview ? null : <MissingPicture />;
  return <CoverLayerContent element={element} policy={policy} composition={AUTHORED_FRAME} assetScope={assetScope} />;
}, (left, right) => sameContent(left.element, right.element));

/** A linked field with nothing to show does not print, but it should still be found here. */
function EmptyText() {
  const preview = useEditor((state) => state.preview);
  return preview ? null : <div className={styles.emptyText} aria-hidden="true" />;
}

/** The page border the template prints on the cover. Covers from before the editor print without it. */
function PrintFrame() {
  const { pageBorder: border, colors: { primary: accent } } = useTheme();
  const without = useEditor((state) => shownComposition(state).pageBorder === false);
  if (without || !border.enabled || !pageBorderAppliesToPage(border.scope, 0)) return null;
  return <div data-cover-print-frame="true" aria-hidden="true" className={styles.printFrame} style={{ inset: `${border.insetMm / COVER_WIDTH_MM * 100}cqw`, borderColor: border.color ?? accent, borderWidth: `${border.widthPt * (25.4 / 72) / COVER_WIDTH_MM * 100}cqw` }} />;
}

/** Print margins, the grid and a note about the background: helpers that never print. */
function PageMarks() {
  const scale = useEditor((state) => state.scale);
  const margins = useEditor((state) => state.showMargins && !state.preview);
  const grid = useEditor((state) => state.showGrid && !state.preview);
  const margin = pageMarginMm(useTheme().pageBorder);
  const missing = useEditor((state) => !state.preview && state.missing.includes(currentComposition(state).background.assetId ?? ""));
  return (
    <>
      {grid ? <div aria-hidden="true" className={styles.grid} style={{ backgroundSize: `${GRID_MM * scale}px ${GRID_MM * scale}px` }} /> : null}
      {missing ? <p role="status" className={styles.missingBackground}><ImageOff size={14} aria-hidden="true" />The background picture is no longer available</p> : null}
      {margins ? <div aria-hidden="true" className={styles.margins} style={{ inset: margin * scale }} /> : null}
    </>
  );
}
