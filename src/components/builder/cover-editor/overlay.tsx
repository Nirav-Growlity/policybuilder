"use client";

import * as React from "react";
import { ArrowDown, ArrowUp, Copy, Lock, RotateCw, Trash2 } from "lucide-react";
import { clsx } from "clsx";
import type { CoverElement } from "@/lib/types";
import { selectionFrame } from "./canvas-gestures";
import { useEditor, useSelectedLayers, useTools } from "./context";
import { currentComposition } from "./editor-store";
import { IconButton } from "./fields";
import { boundsOf, HANDLES, handleCursor, handleDirection, roundTo, type Handle, type RotatedBox } from "./geometry";
import { boundsOfLayers, findLayers, withGroups } from "./layers";
import styles from "./cover-editor.module.css";

const frameStyle = (box: RotatedBox, scale: number): React.CSSProperties => ({
  left: box.x * scale, top: box.y * scale, width: box.width * scale, height: box.height * scale, transform: box.rotation ? `rotate(${box.rotation}deg)` : undefined,
});

/** Frames, handles, smart guides and the floating bar, in screen pixels over the page. */
export function CanvasOverlay() {
  return (
    <div className={styles.overlay}>
      <HoverFrame />
      <SelectionFrame />
      <Guides />
      <Badge />
      <FloatingBar />
    </div>
  );
}

function HoverFrame() {
  const scale = useEditor((state) => state.scale);
  const frames = useEditor((state) => !state.hovered || state.gesture || state.editing || state.selection.includes(state.hovered) ? [] : findLayers(currentComposition(state), withGroups(currentComposition(state), [state.hovered])));
  return frames.map((element) => <div key={element.id} className={styles.hoverFrame} style={frameStyle(element, scale)} />);
}

/** Handles that fit: small frames keep their corners, text keeps the sides that mean something. */
function handlesFor(elements: readonly CoverElement[], box: RotatedBox, scale: number): readonly Handle[] {
  const [first] = elements;
  if (elements.length === 1 && first.type === "shape" && first.shape === "line") return ["e", "w"];
  const wide = box.width * scale >= 48;
  const high = box.height * scale >= 48;
  return HANDLES.filter((handle) => {
    const { x, y } = handleDirection(handle);
    if (x && y) return true;
    return y ? wide && high : high || (elements.length === 1 && first.type === "text" && box.height * scale >= 14);
  });
}

function SelectionFrame() {
  const scale = useEditor((state) => state.scale);
  const elements = useSelectedLayers();
  const editing = useEditor((state) => state.editing !== null);
  const gesture = useEditor((state) => state.gesture);
  const box = selectionFrame(elements);
  if (!box) return null;
  const locked = elements.every((element) => element.locked);
  const handles = !editing && !locked && gesture !== "marquee";
  return (
    <>
      {elements.length > 1 ? elements.map((element) => <div key={element.id} className={styles.memberFrame} style={frameStyle(element, scale)} />) : null}
      <div data-cover-selection className={clsx(styles.selection, locked && styles.selectionLocked, editing && styles.selectionEditing)} style={frameStyle(box, scale)}>
        {handles ? (
          <>
            {handlesFor(elements, box, scale).map((handle) => {
              const { x, y } = handleDirection(handle);
              return <span key={handle} data-handle={handle} data-side={x && y ? undefined : x ? "x" : "y"} className={styles.handle} style={{ left: `${(x + 1) * 50}%`, top: `${(y + 1) * 50}%`, cursor: handleCursor(handle, box.rotation) }} />;
            })}
            <span data-handle="rotate" className={styles.rotateHandle}><RotateCw size={13} strokeWidth={2.25} aria-hidden="true" /></span>
          </>
        ) : null}
        {locked ? <span className={styles.lockMark}><Lock size={11} aria-hidden="true" /></span> : null}
      </div>
    </>
  );
}

function Guides() {
  const scale = useEditor((state) => state.scale);
  const guides = useEditor((state) => state.guides);
  const gaps = useEditor((state) => state.gaps);
  const marquee = useEditor((state) => state.marquee);
  return (
    <>
      {guides.map((guide) => (
        <div key={`${guide.axis}${guide.at}`} data-cover-guide={guide.axis} className={styles.guide} data-axis={guide.axis} style={guide.axis === "x"
          ? { left: guide.at * scale, top: guide.from * scale, height: (guide.to - guide.from) * scale }
          : { top: guide.at * scale, left: guide.from * scale, width: (guide.to - guide.from) * scale }} />
      ))}
      {gaps.map((gap, index) => (
        <div key={`${gap.axis}${index}`} className={styles.gap} data-axis={gap.axis} style={gap.axis === "x"
          ? { left: gap.from * scale, top: gap.at * scale, width: (gap.to - gap.from) * scale }
          : { top: gap.from * scale, left: gap.at * scale, height: (gap.to - gap.from) * scale }}>
          <span className={styles.gapLabel}>{roundTo(gap.to - gap.from, 1)}</span>
        </div>
      ))}
      {marquee ? <div className={styles.marquee} style={frameStyle({ ...marquee, rotation: 0 }, scale)} /> : null}
    </>
  );
}

function Badge() {
  const badge = useEditor((state) => state.badge);
  const scale = useEditor((state) => state.scale);
  return badge ? <div className={styles.badge} style={{ transform: `translate(${badge.at.x * scale + 16}px, ${badge.at.y * scale + 20}px)` }}>{badge.text}</div> : null;
}

/** The five things people do most, right at the selection. */
function FloatingBar() {
  const { commands, view } = useTools();
  const scale = useEditor((state) => state.scale);
  const elements = useSelectedLayers();
  const hidden = useEditor((state) => state.gesture !== null || state.editing !== null);
  const box = boundsOfLayers(elements);
  if (!box || hidden) return null;
  const locked = elements.every((element) => element.locked);
  const top = box.y * scale;
  // Above the frame, or under its rotate handle when there is no room above.
  const above = top > 36;
  const lowest = Math.max(...elements.map((element) => { const bounds = boundsOf(element); return bounds.y + bounds.height; }));
  const centre = Math.min(210 * scale - 70, Math.max(70, (box.x + box.width / 2) * scale));
  return (
    <div data-canvas-ui role="toolbar" aria-label="Selected layer" className={styles.floatingBar} style={{ left: centre, top: above ? top - 12 : Math.min(lowest * scale + 48, 297 * scale - 48), transform: above ? "translate(-50%, -100%)" : "translateX(-50%)" }}>
      <IconButton label="Duplicate" keys="Ctrl D" side="top" onClick={commands.duplicate}><Copy size={15} aria-hidden="true" /></IconButton>
      <IconButton label="Bring forward" keys="]" side="top" onClick={() => commands.order("forward")}><ArrowUp size={15} aria-hidden="true" /></IconButton>
      <IconButton label="Send backward" keys="[" side="top" onClick={() => commands.order("backward")}><ArrowDown size={15} aria-hidden="true" /></IconButton>
      <IconButton label={locked ? "Unlock" : "Lock"} pressed={locked} side="top" onClick={() => commands.toggleLock()}><Lock size={15} aria-hidden="true" /></IconButton>
      <IconButton label="Delete" keys="Del" side="top" tone="danger" disabled={locked} onClick={() => {
        commands.remove();
        // The bar goes with the layer, and the keyboard should not go with the bar.
        view.focus();
      }}><Trash2 size={15} aria-hidden="true" /></IconButton>
    </div>
  );
}
