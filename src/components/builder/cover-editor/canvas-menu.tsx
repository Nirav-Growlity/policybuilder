"use client";

import * as React from "react";
import { ContextMenu } from "radix-ui";
import { clsx } from "clsx";
import { useEditor, useSelectedLayers, useTools } from "./context";
import { currentComposition } from "./editor-store";
import { isWholeGroup } from "./layers";
import styles from "./cover-editor.module.css";

function Item({ label, keys, disabled, onSelect, tone }: { label: string; keys?: string; disabled?: boolean; onSelect: () => void; tone?: "danger" }) {
  return (
    <ContextMenu.Item disabled={disabled} onSelect={onSelect} data-tone={tone} className={styles.menuItem}>
      <span className={styles.menuText}>{label}</span>
      {keys ? <span className={styles.menuKeys}>{keys}</span> : null}
    </ContextMenu.Item>
  );
}

/** Right-click menu for the selection, or for the page when nothing is selected. */
export function CanvasMenu({ children }: { children: React.ReactElement }) {
  const { editor, commands, view, placeImages } = useTools();
  const elements = useSelectedLayers();
  const paste = <Item label="Paste" keys="Ctrl V" onSelect={() => void commands.pasteLatest(placeImages)} />;
  const whole = useEditor((state) => isWholeGroup(currentComposition(state), state.selection));
  const locked = elements.length > 0 && elements.every((element) => element.locked);
  const [single] = elements;
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content collisionPadding={8} className={clsx("pc-ui", styles.menu)} onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!editor.get().editing) view.focus();
        }}>
          {elements.length ? (
            <>
              {elements.length === 1 && single.type === "text" ? <Item label="Edit text" keys="Enter" disabled={locked} onSelect={() => editor.startEditing(single.id)} /> : null}
              {elements.length === 1 && single.type === "image" ? <Item label="Use as background" disabled={locked} onSelect={() => commands.layerToBackground(single.id)} /> : null}
              <Item label="Cut" keys="Ctrl X" disabled={locked} onSelect={() => commands.cut()} />
              <Item label="Copy" keys="Ctrl C" onSelect={() => { commands.copy(); }} />
              {paste}
              <Item label="Duplicate" keys="Ctrl D" onSelect={commands.duplicate} />
              <ContextMenu.Separator className={styles.menuRule} />
              <Item label="Bring to front" keys="Ctrl ]" onSelect={() => commands.order("front")} />
              <Item label="Bring forward" keys="]" onSelect={() => commands.order("forward")} />
              <Item label="Send backward" keys="[" onSelect={() => commands.order("backward")} />
              <Item label="Send to back" keys="Ctrl [" onSelect={() => commands.order("back")} />
              <ContextMenu.Separator className={styles.menuRule} />
              {whole ? <Item label="Ungroup" keys="Ctrl Shift G" onSelect={commands.ungroup} />
                : elements.length > 1 ? <Item label="Group" keys="Ctrl G" onSelect={commands.group} /> : null}
              <Item label={locked ? "Unlock" : "Lock"} onSelect={() => commands.toggleLock()} />
              <Item label="Hide" onSelect={() => commands.toggleVisible()} />
              <ContextMenu.Separator className={styles.menuRule} />
              <Item label="Delete" keys="Del" tone="danger" disabled={locked} onSelect={commands.remove} />
            </>
          ) : (
            <>
              {paste}
              <Item label="Select all" keys="Ctrl A" onSelect={commands.selectAll} />
              <ContextMenu.Separator className={styles.menuRule} />
              <Item label="Add text" keys="T" onSelect={() => commands.addText("body")} />
              <Item label="Add rectangle" keys="R" onSelect={() => commands.addShape("rectangle")} />
              <ContextMenu.Separator className={styles.menuRule} />
              <Item label="Fit page" keys="Ctrl 0" onSelect={() => view.zoomTo("fit")} />
            </>
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
