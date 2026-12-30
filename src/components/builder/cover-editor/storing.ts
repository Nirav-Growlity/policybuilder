import { sameDoc, settledComposition, type CoverDoc } from "../cover-editor-state";
import type { CoverEditorApi, EditorState } from "./editor-store";
import { findLayer } from "./layers";

/** Work in progress is stored after a pause this long, */
export const PAUSE_MS = 600;
/** and at least this often while it goes on. */
export const LONGEST_WAIT_MS = 2000;

/** The cover to store for work in progress, or null while there is nothing sensible to store. */
function liveDoc({ live, editing }: EditorState): CoverDoc | null {
  if (!live) return null;
  // Text cleared to be typed again: the last words are worth more than an empty layer.
  const typed = editing && findLayer(live.composition, editing.id);
  if (typed && typed.type === "text" && typed.content.kind === "literal" && !typed.content.text.trim()) return null;
  return { ...live, composition: settledComposition(live.composition) };
}

/**
 * Keeps the stored cover up to date. Every undo step is written at once. Typing,
 * sliders and drags are written along the way too, without becoming a step or
 * ending; when they are cancelled the last step is written again.
 */
export function keepStored(editor: CoverEditorApi, write: (doc: CoverDoc) => void) {
  let stored = editor.get().history.present;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let waitingSince = 0;

  const rest = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const put = (doc: CoverDoc) => {
    if (doc === stored) return;
    const same = sameDoc(doc, stored);
    stored = doc;
    if (!same) write(doc);
  };
  /** Stores what is on the page now, finished or not. */
  const flush = () => {
    rest();
    const state = editor.get();
    const doc = state.live ? liveDoc(state) : state.history.present;
    if (doc) put(doc);
  };

  const stop = editor.store.subscribe((state, before) => {
    if (!state.live) {
      if (before.live || state.history.present !== before.history.present) flush();
      return;
    }
    if (state.live === before.live) return;
    if (timer) clearTimeout(timer);
    else waitingSince = Date.now();
    timer = setTimeout(flush, Math.max(0, Math.min(PAUSE_MS, waitingSince + LONGEST_WAIT_MS - Date.now())));
  });
  return { flush, stop: () => { rest(); stop(); } };
}
