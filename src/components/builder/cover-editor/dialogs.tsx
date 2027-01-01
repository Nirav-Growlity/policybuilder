"use client";

import * as React from "react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { useEditor } from "./context";
import styles from "./cover-editor.module.css";

const SHORTCUTS: { title: string; keys: [string, string][] }[] = [
  { title: "Edit", keys: [
    ["Undo", "Ctrl Z"], ["Redo", "Ctrl Shift Z"], ["Copy, cut, paste", "Ctrl C / X / V"], ["Duplicate", "Ctrl D"], ["Delete", "Del"], ["Edit text", "Enter"], ["Save and keep editing", "Ctrl S"],
  ] },
  { title: "Select and arrange", keys: [
    ["Select all", "Ctrl A"], ["Add to the selection", "Shift click"], ["Next or previous layer", "N / Shift N"], ["Group, ungroup", "Ctrl G / Ctrl Shift G"], ["Forward, backward", "] / ["], ["To front, to back", "Ctrl ] / Ctrl ["], ["Move 1 mm, 5 mm", "Arrows / Shift arrows"],
  ] },
  { title: "While dragging", keys: [
    ["Move in a straight line", "Shift"], ["Drag out a copy", "Alt"], ["Turn off snapping", "Ctrl"], ["Turn in steps of 15°", "Shift"], ["Cancel", "Esc"],
  ] },
  { title: "Add and view", keys: [
    ["Text", "T"], ["Rectangle, ellipse, line", "R / O / L"], ["Zoom", "Ctrl wheel"], ["Fit page, real size", "Ctrl 0 / Ctrl 1"], ["Move the canvas", "Space drag"],
  ] },
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal open onClose={onClose} title="Keyboard shortcuts" width={720}>
      <div className={styles.shortcuts}>
        {SHORTCUTS.map(({ title, keys }) => (
          <section key={title}>
            <h3 className={styles.sectionTitle}>{title}</h3>
            <dl>{keys.map(([action, combination]) => <div key={action}><dt>{action}</dt><dd>{combination}</dd></div>)}</dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}

export function LeaveDialog({ saved, onKeep, onDiscard, onStay }: { saved: boolean; onKeep: () => void; onDiscard: () => void; onStay: () => void }) {
  const uploading = useEditor((state) => state.uploading.length > 0);
  return (
    <Modal open onClose={onStay} title="Keep your changes to this cover?" description={saved ? "Discarding goes back to your last save." : "Discarding puts back the cover you had before you started."} width={440}
      footer={<><Button variant="secondary" onClick={onDiscard}>Discard changes</Button><Button variant="primary" onClick={onKeep}>Keep changes</Button></>}>
      <p className={styles.quietText}>{uploading ? "A picture is still uploading. If you keep your changes, the editor waits for it." : "Kept changes are used in the preview and in every download."}</p>
    </Modal>
  );
}
