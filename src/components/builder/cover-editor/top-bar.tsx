"use client";

import * as React from "react";
import { DropdownMenu } from "radix-ui";
import { ArrowLeft, Check, ChevronDown, Eye, Keyboard, LoaderCircle, Maximize, Minus, Pencil, Plus, Redo2, Undo2 } from "lucide-react";
import { clsx } from "clsx";
import { useEditor, useTools } from "./context";
import { REAL_SIZE_SCALE } from "./editor-store";
import { IconButton } from "./fields";
import { ZOOM_STEPS } from "./view";
import styles from "./cover-editor.module.css";

export function TopBar({ status, finishing, backTo, onBack, onDone }: { status: string; finishing: boolean; backTo: "design" | "review"; onBack: () => void; onDone: () => void }) {
  const { editor, openShortcuts } = useTools();
  const canUndo = useEditor((state) => state.history.past.length > 0 || state.live !== null);
  const canRedo = useEditor((state) => state.history.future.length > 0);
  const preview = useEditor((state) => state.preview);
  return (
    <header data-cover-toolbar className={styles.topBar}>
      <div className={styles.topStart}>
        <IconButton label={`Back to ${backTo}`} onClick={onBack}><ArrowLeft size={17} aria-hidden="true" /></IconButton>
        <h1 className={styles.topTitle}>Cover</h1>
        <span role="status" aria-live="polite" className={styles.topStatus}>{status}</span>
      </div>
      <div className={styles.topCentre}>
        <IconButton label="Undo" keys="Ctrl Z" disabled={!canUndo} onClick={editor.undo}><Undo2 size={16} aria-hidden="true" /></IconButton>
        <IconButton label="Redo" keys="Ctrl Shift Z" disabled={!canRedo} onClick={editor.redo}><Redo2 size={16} aria-hidden="true" /></IconButton>
        <span className={styles.topRule} aria-hidden="true" />
        <ZoomControls />
      </div>
      <div className={styles.topEnd}>
        <IconButton label="Keyboard shortcuts" keys="?" className={styles.wideOnly} onClick={openShortcuts}><Keyboard size={17} aria-hidden="true" /></IconButton>
        <button type="button" aria-label={preview ? "Back to editing" : "Preview"} className={styles.plainButton} onClick={() => { editor.settle(); editor.set({ preview: !preview, selection: [], hovered: null }); }}>{preview ? <Pencil size={15} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}<span className={styles.buttonLabel}>{preview ? "Back to editing" : "Preview"}</span></button>
        <button type="button" aria-disabled={finishing || undefined} aria-live="polite" className={styles.primaryButton} onClick={onDone}>
          {finishing ? <><LoaderCircle size={15} className={styles.spinner} aria-hidden="true" /><span className={styles.wideText}>Finishing upload…</span><span className={styles.narrowText}>Uploading…</span></>
            : <><span className={styles.wideText}>Save &amp; done</span><span className={styles.narrowText}>Done</span></>}
        </button>
      </div>
    </header>
  );
}

function ZoomControls() {
  const { view } = useTools();
  const scale = useEditor((state) => state.scale);
  const zoom = useEditor((state) => state.zoom);
  const item = (label: string, checked: boolean, onSelect: () => void, keys?: string) => (
    <DropdownMenu.Item key={label} onSelect={onSelect} className={styles.menuItem}>
      <span className={styles.menuCheck}>{checked ? <Check size={14} aria-hidden="true" /> : null}</span>
      <span className={styles.menuText}>{label}</span>
      {keys ? <span className={styles.menuKeys}>{keys}</span> : null}
    </DropdownMenu.Item>
  );
  return (
    <div className={styles.zoomGroup} role="group" aria-label="Zoom">
      <IconButton label="Zoom out" keys="Ctrl -" className={styles.wideOnly} onClick={() => view.zoomStep(-1)}><Minus size={15} aria-hidden="true" /></IconButton>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild><button type="button" aria-label={`Zoom: ${Math.round(scale / REAL_SIZE_SCALE * 100)}%`} className={styles.zoomButton}>{Math.round(scale / REAL_SIZE_SCALE * 100)}%<ChevronDown size={13} aria-hidden="true" /></button></DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="center" sideOffset={6} collisionPadding={8} className={clsx("pc-ui", styles.menu)}>
            {item("Fit page", zoom === "fit", () => view.zoomTo("fit"), "Ctrl 0")}
            <DropdownMenu.Separator className={styles.menuRule} />
            {ZOOM_STEPS.map((step) => item(`${step * 100}%`, zoom !== "fit" && Math.abs(scale / REAL_SIZE_SCALE - step) < 0.005, () => view.zoomTo(step), step === 1 ? "Ctrl 1" : undefined))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <IconButton label="Zoom in" keys="Ctrl +" className={styles.wideOnly} onClick={() => view.zoomStep(1)}><Plus size={15} aria-hidden="true" /></IconButton>
      <IconButton label="Fit page" keys="Ctrl 0" className={styles.wideOnly} onClick={() => view.zoomTo("fit")}><Maximize size={15} aria-hidden="true" /></IconButton>
    </div>
  );
}
