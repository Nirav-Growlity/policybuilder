"use client";

import * as React from "react";
import { Circle, Eye, EyeOff, Folder, Image as ImageIcon, Link2, Lock, Minus, PaintBucket, Square, Triangle, Type, Unlock } from "lucide-react";
import { clsx } from "clsx";
import type { CoverElement } from "@/lib/types";
import { useBackground, useEditor, useTools } from "../context";
import { currentComposition } from "../editor-store";
import { IconButton } from "../fields";
import { groupName, layerName, stackOf } from "../layers";
import styles from "../cover-editor.module.css";

const SHAPE_ICONS = { rectangle: Square, ellipse: Circle, triangle: Triangle, line: Minus } as const;

function LayerIcon({ element }: { element: CoverElement }) {
  const Icon = element.type === "shape" ? SHAPE_ICONS[element.shape] : element.type === "text" ? (element.content.kind === "binding" ? Link2 : Type) : ImageIcon;
  return <Icon size={14} aria-hidden="true" className={styles.layerIcon} />;
}

type Row = { key: string; ids: string[]; element?: CoverElement; depth: 0 | 1 };

/** Top layer first. Neighbours in the same group sit under one row for the group. One layer alone is not a group to a person: a logo is in one for the plate it may get. */
function rowsOf(elements: readonly CoverElement[]): Row[] {
  const rows: Row[] = [];
  let group: string | undefined;
  for (const element of [...elements].reverse()) {
    const ids = element.groupId ? elements.filter((other) => other.groupId === element.groupId).map((other) => other.id) : [];
    const grouped = ids.length > 1;
    if (grouped && element.groupId !== group) rows.push({ key: `group:${element.groupId}:${element.id}`, depth: 0, ids });
    group = element.groupId;
    rows.push({ key: element.id, ids: [element.id], element, depth: grouped ? 1 : 0 });
  }
  return rows;
}

export function LayersPanel() {
  const { editor, commands, view } = useTools();
  const elements = useEditor((state) => stackOf(currentComposition(state)));
  const selection = useEditor((state) => state.selection);
  const policy = useEditor((state) => state.policy);
  const background = useBackground();
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [drop, setDrop] = React.useState<{ ids: string[]; index: number } | null>(null);
  const list = React.useRef<HTMLUListElement>(null);
  const rows = rowsOf(elements);
  const suppressClick = React.useRef(false);

  function startDrag(event: React.PointerEvent, row: Row) {
    if (event.button !== 0 || (event.target as Element).closest("input, [data-row-action]")) return;
    const from = event.clientY;
    const ids = selection.includes(row.ids[0]) && row.ids.every((id) => selection.includes(id)) ? selection : row.ids;
    const pointerId = event.pointerId;
    let target: number | null = null;
    suppressClick.current = false;
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      if (target === null && Math.abs(next.clientY - from) < 5) return;
      next.preventDefault();
      const boxes = [...(list.current?.querySelectorAll("[data-layer-row]") ?? [])].map((node) => node.getBoundingClientRect());
      const below = boxes.findIndex((box) => next.clientY < box.top + box.height / 2);
      target = below < 0 ? boxes.length : below;
      suppressClick.current = true;
      setDrop({ ids: [...ids], index: target });
    };
    const stop = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      setDrop(null);
      if (target === null || next.type === "pointercancel") return;
      // The layer goes above the first row under the line that is not being moved itself.
      const under = rows.slice(target).find((item) => item.element && !ids.includes(item.element.id));
      commands.reorder(ids, under?.element?.id ?? null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  function onRowKeyDown(event: React.KeyboardEvent, row: Row) {
    if (event.target !== event.currentTarget) return;
    if (event.key === "F2" && row.element) {
      event.preventDefault();
      setRenaming(row.element.id);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const up = event.key === "ArrowUp";
      if (event.altKey) {
        editor.select(row.ids);
        commands.order(up ? "forward" : "backward");
        return;
      }
      const buttons = [...(list.current?.querySelectorAll<HTMLElement>("[data-layer-row] > button:first-child") ?? [])];
      buttons[buttons.indexOf(event.currentTarget as HTMLElement) + (up ? -1 : 1)]?.focus();
    }
  }

  return (
    <div className={styles.panelBody}>
      {elements.length ? null : <p className={styles.quietText}>This cover is empty. Add text, shapes or images to start.</p>}
      <ul ref={list} className={styles.layerList} data-dragging={drop ? true : undefined}>
        {rows.map((row, index) => {
          const members = elements.filter((element) => row.ids.includes(element.id));
          const name = row.element ? layerName(row.element, policy) : groupName(members);
          const visible = members.some((element) => element.visible);
          const locked = members.every((element) => element.locked);
          const selected = row.ids.every((id) => selection.includes(id));
          return (
            <li key={row.key} data-layer-row data-depth={row.depth} data-selected={selected || undefined} data-hidden={!visible || undefined}
              data-dragged={drop?.ids.includes(row.ids[0]) || undefined}
              className={clsx(styles.layerRow, drop?.index === index && styles.dropAbove, drop?.index === rows.length && index === rows.length - 1 && styles.dropBelow)}
              onPointerDown={(event) => startDrag(event, row)}>
              {renaming === row.element?.id && row.element ? (
                <input autoFocus aria-label="Layer name" defaultValue={name} maxLength={80} className={styles.renameInput} onFocus={(event) => event.target.select()}
                  onBlur={(event) => { if (event.target.value.trim() !== name) commands.rename(row.element!.id, event.target.value); setRenaming(null); }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                    if (event.key === "Escape") { event.preventDefault(); event.currentTarget.value = name; event.currentTarget.blur(); }
                  }} />
              ) : (
                <button type="button" aria-pressed={selected} className={styles.layerButton} onKeyDown={(event) => onRowKeyDown(event, row)}
                  onDoubleClick={() => { if (row.element) setRenaming(row.element.id); }}
                  onClick={(event) => {
                    if (suppressClick.current) { suppressClick.current = false; return; }
                    if (event.shiftKey || event.ctrlKey || event.metaKey) editor.select(selected ? selection.filter((id) => !row.ids.includes(id)) : [...new Set([...selection, ...row.ids])]);
                    else editor.select(row.ids);
                  }}>
                  {row.element ? <LayerIcon element={row.element} /> : <Folder size={14} aria-hidden="true" className={styles.layerIcon} />}
                  <span className={styles.layerName}>{name}</span>
                </button>
              )}
              <span data-row-action className={styles.rowActions}>
                <IconButton label={locked ? `Unlock ${name}` : `Lock ${name}`} side="top" data-on={locked || undefined} onClick={() => commands.toggleLock(row.ids)}>{locked ? <Lock size={13} aria-hidden="true" /> : <Unlock size={13} aria-hidden="true" />}</IconButton>
                <IconButton label={visible ? `Hide ${name}` : `Show ${name}`} side="top" data-on={!visible || undefined} onClick={() => commands.toggleVisible(row.ids)}>{visible ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}</IconButton>
              </span>
            </li>
          );
        })}
      </ul>
      <button type="button" className={styles.backgroundRow} aria-pressed={!selection.length} onClick={() => { editor.select([]); if (editor.get().panel === "layers" && window.matchMedia("(max-width: 1099px)").matches) editor.set({ panel: "edit" }); view.focus(); }}>
        <PaintBucket size={14} aria-hidden="true" className={styles.layerIcon} />
        <span className={styles.layerName}>Background</span>
        <span className={styles.chip} style={{ background: background.gradient ? `linear-gradient(${background.gradient.angle}deg, ${background.gradient.from}, ${background.gradient.to})` : background.color }} />
      </button>
    </div>
  );
}
