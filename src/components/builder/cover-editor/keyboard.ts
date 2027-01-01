import { clipboardMayDiffer, type CoverCommands } from "./commands";
import type { CoverEditorApi } from "./editor-store";
import { COVER_CLIPBOARD_TYPE, readClipboard } from "./clipboard";
import type { CanvasView } from "./view";

export type KeyboardTargets = {
  editor: CoverEditorApi;
  commands: CoverCommands;
  view: CanvasView;
  save: () => void;
  openShortcuts: () => void;
  placeImages: (files: File[]) => void;
};

const TYPING = "input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select, [contenteditable=true]";
const OVERLAYS = '[role="dialog"][aria-modal="true"], [role="menu"], [role="listbox"], [data-pc-color-picker]';
const CONTROLS = 'button, a[href], input, [role="radio"], [role="slider"], [role="tab"]';

/** Whether keys belong to something else right now: a text field, a dialog or an open menu. */
function busyElsewhere(target: EventTarget | null): boolean {
  if (document.querySelector(OVERLAYS)) return true;
  return target instanceof Element && Boolean(target.closest(TYPING));
}

/** Keyboard shortcuts and the system clipboard, for as long as the editor is open. */
export function attachKeyboard(getTargets: () => KeyboardTargets): () => void {
  function onKeyDown(event: KeyboardEvent) {
    const { editor, commands, view, save, openShortcuts } = getTargets();
    if (event.defaultPrevented) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const mod = event.ctrlKey || event.metaKey;
    const run = (action: () => void) => {
      event.preventDefault();
      action();
    };

    // Saving works from a field too, but not from behind a dialog.
    if (mod && key === "s" && !event.altKey) {
      event.preventDefault();
      if (!document.querySelector(OVERLAYS)) save();
      return;
    }
    if (busyElsewhere(event.target)) return;

    if (mod && !event.altKey) {
      if (key === "z") return run(event.shiftKey ? editor.redo : editor.undo);
      if (key === "y") return run(editor.redo);
      if (key === "a") return run(commands.selectAll);
      if (key === "d") return run(commands.duplicate);
      if (key === "g") return run(event.shiftKey ? commands.ungroup : commands.group);
      if (event.code === "BracketRight") return run(() => commands.order("front"));
      if (event.code === "BracketLeft") return run(() => commands.order("back"));
      if (key === "0") return run(() => view.zoomTo("fit"));
      if (key === "1") return run(() => view.zoomTo(1));
      if (key === "=" || key === "+") return run(() => view.zoomStep(1));
      if (key === "-") return run(() => view.zoomStep(-1));
      return;
    }
    if (event.altKey) return;

    const onControl = event.target instanceof Element && Boolean(event.target.closest(CONTROLS));
    const { selection, preview } = editor.get();
    if (key === "Escape") {
      return run(() => {
        if (preview) editor.set({ preview: false });
        else if (selection.length) editor.select([]);
      });
    }
    if (key === "?") return run(openShortcuts);
    if (preview) return;
    if (key === "Delete" || key === "Backspace") return run(commands.remove);
    const step = event.shiftKey ? 5 : 1;
    if (selection.length) {
      if (key === "ArrowLeft") return run(() => commands.nudge({ x: -step, y: 0 }));
      if (key === "ArrowRight") return run(() => commands.nudge({ x: step, y: 0 }));
      if (key === "ArrowUp") return run(() => commands.nudge({ x: 0, y: -step }));
      if (key === "ArrowDown") return run(() => commands.nudge({ x: 0, y: step }));
    }
    if (key === "]") return run(() => commands.order("forward"));
    if (key === "[") return run(() => commands.order("backward"));
    // Buttons keep Enter and Space for themselves. Tab always goes to the next control, so a layer stays selected on the way to its settings.
    if (onControl) return;
    if (key === "n") return run(() => commands.cycle(event.shiftKey ? -1 : 1));
    if ((key === "Enter" || key === "F2") && selection.length === 1) return run(() => editor.startEditing(selection[0]));
    if (event.repeat) return;
    if (key === "t") return run(() => commands.addText("body"));
    if (key === "r") return run(() => commands.addShape("rectangle"));
    if (key === "o") return run(() => commands.addShape("ellipse"));
    if (key === "l") return run(() => commands.addShape("line"));
  }

  const hasTextSelection = () => {
    const selection = window.getSelection();
    return Boolean(selection && !selection.isCollapsed);
  };

  function onCopy(event: ClipboardEvent) {
    const { commands } = getTargets();
    if (busyElsewhere(event.target) || hasTextSelection() || !event.clipboardData) return clipboardMayDiffer();
    if (!commands.copy(event.clipboardData)) return;
    event.preventDefault();
    if (event.type === "cut") commands.remove();
  }

  function onPaste(event: ClipboardEvent) {
    const { commands, placeImages } = getTargets();
    if (busyElsewhere(event.target) || !event.clipboardData) return;
    const layers = readClipboard(event.clipboardData.getData(COVER_CLIPBOARD_TYPE) || "null");
    const files = [...event.clipboardData.files].filter((file) => file.type.startsWith("image/"));
    const text = event.clipboardData.getData("text/plain").trim();
    if (!layers && !files.length && !text) return;
    event.preventDefault();
    if (layers) commands.paste(layers);
    else if (files.length) placeImages(files);
    else commands.pasteText(text);
  }

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("blur", clipboardMayDiffer);
  document.addEventListener("copy", onCopy);
  document.addEventListener("cut", onCopy);
  document.addEventListener("paste", onPaste);
  return () => {
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("blur", clipboardMayDiffer);
    document.removeEventListener("copy", onCopy);
    document.removeEventListener("cut", onCopy);
    document.removeEventListener("paste", onPaste);
  };
}
