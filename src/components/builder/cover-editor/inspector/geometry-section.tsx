"use client";

import * as React from "react";
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceBetween, AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceBetween, Link2, Unlink2,
} from "lucide-react";
import type { CoverElement } from "@/lib/types";
import { useEditor, useTools } from "../context";
import { currentComposition } from "../editor-store";
import { IconButton, NumberField, Section } from "../fields";
import { centreOf, normalizeAngle, resizeAround } from "../geometry";
import { boundsOfLayers, unitCount, type AlignEdge } from "../layers";
import { refitText } from "../text-fit";
import { moveLayers, rotateLayers } from "../transforms";
import styles from "../cover-editor.module.css";

const EDGES: { edge: AlignEdge; label: string; icon: typeof AlignStartVertical }[] = [
  { edge: "left", label: "left", icon: AlignStartVertical },
  { edge: "centre", label: "center", icon: AlignCenterVertical },
  { edge: "right", label: "right", icon: AlignEndVertical },
  { edge: "top", label: "top", icon: AlignStartHorizontal },
  { edge: "middle", label: "middle", icon: AlignCenterHorizontal },
  { edge: "bottom", label: "bottom", icon: AlignEndHorizontal },
];

function AlignButtons({ to, onAlign }: { to: "page" | "each other"; onAlign: (edge: AlignEdge) => void }) {
  return (
    <div role="group" aria-label={`Align to ${to}`} className={styles.iconRow}>
      {EDGES.map(({ edge, label, icon: Icon }) => (
        <IconButton key={edge} label={to === "page" ? `Align to page ${label}` : `Align ${label}`} side="top" onClick={() => onAlign(edge)}><Icon size={16} aria-hidden="true" /></IconButton>
      ))}
    </div>
  );
}

export function PageAlignSection() {
  const { commands } = useTools();
  return <Section title="Align to page"><AlignButtons to="page" onAlign={commands.alignPage} /></Section>;
}

export function ArrangeSection() {
  const { commands } = useTools();
  const units = useEditor((state) => unitCount(currentComposition(state), state.selection));
  if (units < 2) return null;
  return (
    <Section title="Arrange">
      <AlignButtons to="each other" onAlign={commands.align} />
      <div className={styles.iconRow} role="group" aria-label="Space evenly">
        <button type="button" className={styles.wideButton} disabled={units < 3} onClick={() => commands.distribute("x")}><AlignHorizontalSpaceBetween size={15} aria-hidden="true" />Space across</button>
        <button type="button" className={styles.wideButton} disabled={units < 3} onClick={() => commands.distribute("y")}><AlignVerticalSpaceBetween size={15} aria-hidden="true" />Space down</button>
      </div>
    </Section>
  );
}

export function SizeSection({ element }: { element: CoverElement }) {
  const { editor, commands } = useTools();
  const policy = useEditor((state) => state.policy);
  const text = element.type === "text";
  const line = element.type === "shape" && element.shape === "line";
  const linked = !text && !line && (element.aspectLocked ?? element.type !== "shape");
  const change = (key: string, next: (current: CoverElement) => CoverElement) =>
    editor.adjust(`${key}:${element.id}`, (composition) => ({ ...composition, elements: composition.elements.map((current) => current.id === element.id ? next(current) : current) }));
  const resize = (size: { width?: number; height?: number }) => change("size", (current) => {
    const ratio = current.width / current.height;
    const width = size.width ?? (linked ? size.height! * ratio : current.width);
    const height = size.height ?? (linked ? size.width! / ratio : current.height);
    const next = { ...current, ...resizeAround(current, { width, height }, { x: 0, y: 0 }) };
    return current.type === "text" && next.type === "text" && size.width !== undefined ? refitText(policy, current, next) : next;
  });
  return (
    <Section title="Position and size">
      <div className={styles.numberGrid}>
        <NumberField label="X" name="Distance from the left" unit="mm" value={element.x} onChange={(x) => change("x", (current) => ({ ...current, x }))} />
        <NumberField label="Y" name="Distance from the top" unit="mm" value={element.y} onChange={(y) => change("y", (current) => ({ ...current, y }))} />
        <NumberField label="W" name="Width" unit="mm" min={1} max={420} value={element.width} onChange={(width) => resize({ width })} />
        {line ? null : <NumberField label="H" name={text ? "Smallest height" : "Height"} unit="mm" min={1} max={420} value={element.height} onChange={(height) => resize({ height })} />}
        <NumberField label="Turn" name="Rotation" unit="°" value={element.rotation} onChange={(angle) => editor.adjust(`rotation:${element.id}`, (composition) => {
          const current = composition.elements.find((item) => item.id === element.id);
          return current ? rotateLayers(composition, [element.id], normalizeAngle(angle) - current.rotation, centreOf(current)) : composition;
        })} />
        {text || line ? null : (
          <button type="button" aria-pressed={linked} className={styles.wideButton} onClick={() => commands.change([element.id], { aspectLocked: !linked })}>
            {linked ? <Link2 size={14} aria-hidden="true" /> : <Unlink2 size={14} aria-hidden="true" />}Keep ratio
          </button>
        )}
      </div>
    </Section>
  );
}

export function GroupPositionSection({ elements }: { elements: readonly CoverElement[] }) {
  const { editor } = useTools();
  const box = boundsOfLayers(elements);
  if (!box) return null;
  const ids = elements.map((element) => element.id);
  const move = (by: { x: number; y: number }) => editor.adjust(`place:${ids.join()}`, (composition) => moveLayers(composition, ids, by));
  return (
    <Section title="Position">
      <div className={styles.numberGrid}>
        <NumberField label="X" name="Distance from the left" unit="mm" value={box.x} onChange={(x) => move({ x: x - box.x, y: 0 })} />
        <NumberField label="Y" name="Distance from the top" unit="mm" value={box.y} onChange={(y) => move({ x: 0, y: y - box.y })} />
      </div>
    </Section>
  );
}
