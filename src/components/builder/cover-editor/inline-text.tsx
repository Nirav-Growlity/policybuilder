"use client";

import * as React from "react";
import { coverTextValue } from "@/lib/cover-composition";
import type { CoverTextElement } from "@/lib/types";
import { CoverLayerContent, coverFontStack } from "@/components/policy/cover-layers";
import { AUTHORED_FRAME, useEditor, useTools } from "./context";
import { applyShownEdit, shownPosition, textLayout, wrapForEditing, type WrappedText } from "./text-fit";
import styles from "./cover-editor.module.css";

type Draft = { raw: string; caret: number };
const MM_PER_PT = 25.4 / 72;
const cqw = (millimetres: number) => `${millimetres / 210 * 100}cqw`;

/** The typed text with the line breaks that print. Capitals only change how it looks, so typing keeps its case. */
function wrapped(raw: string, uppercase: boolean | undefined, lines: readonly string[]): WrappedText {
  const upper = uppercase ? raw.toUpperCase() : raw;
  if (upper.length !== raw.length) return { text: raw, rawIndex: Array.from({ length: raw.length + 1 }, (_, index) => index) };
  const shown = wrapForEditing(upper, lines);
  return { ...shown, text: [...shown.text].length === shown.text.length ? Array.from(shown.text, (character, index) => character === "\n" ? character : raw[shown.rawIndex[index]]).join("") : shown.text };
}

/** Types straight onto the page, in the layer's own font, size, colour and line breaks. */
export function InlineText({ element, selectAll }: { element: CoverTextElement; selectAll: boolean }) {
  const { editor } = useTools();
  const policy = useEditor((state) => state.policy);
  const field = React.useRef<HTMLTextAreaElement>(null);
  const [initial] = React.useState(() => coverTextValue(policy, { content: element.content }));
  const [draft, setDraft] = React.useState<Draft>({ raw: initial, caret: initial.length });
  const history = React.useRef<{ past: Draft[]; future: Draft[]; at: number }>({ past: [], future: [], at: 0 });
  const composing = React.useRef(false);
  const [composition, setComposition] = React.useState<string | null>(null);

  const layout = textLayout(policy, { ...element, content: { kind: "literal", text: draft.raw } });
  const shown = wrapped(draft.raw, element.uppercase, layout.lines);
  const { presentation } = layout;
  // A field cannot draw outlines, edges, gradients or highlights. The printed letters lie under it, and its own are see-through.
  const effects = Boolean(presentation.gradient || presentation.outline || presentation.offsetShadow || presentation.highlight || presentation.edge);
  const drawn = effects && composition === null;
  const ink = presentation.gradient?.to ?? (presentation.hollow ? presentation.outline?.color : undefined) ?? presentation.color;

  React.useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    if (selectAll) input.select();
    else input.setSelectionRange(input.value.length, input.value.length);
    // Only when typing starts; later the caret belongs to the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useLayoutEffect(() => {
    const input = field.current;
    if (!input || composing.current || document.activeElement !== input) return;
    const at = shownPosition(shown, draft.caret);
    if (history.current.at) input.setSelectionRange(at, at);
    // The caret follows every edit, not every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  function put(next: Draft) {
    setDraft(next);
    // A linked field stays linked until its wording really differs.
    editor.typeText(element.id, next.raw === initial ? null : next.raw);
  }

  function edit(value: string, caret: number) {
    const next = applyShownEdit(draft.raw, shown, value, caret);
    if (next.raw === draft.raw) return setDraft({ ...next });
    const now = Date.now();
    const log = history.current;
    // Typing without a pause is undone in one go.
    if (now - log.at > 500 || !log.past.length) log.past.push(draft);
    log.future = [];
    log.at = now;
    put({ raw: next.raw.slice(0, 5000), caret: next.caret });
  }

  function step(from: "past" | "future") {
    const log = history.current;
    const next = log[from].pop();
    if (!next) return;
    log[from === "past" ? "future" : "past"].push(draft);
    log.at = 1;
    put(next);
  }

  return (
    <>
    {drawn ? <div aria-hidden="true" className={styles.inlineDrawn}><CoverLayerContent element={element} policy={policy} composition={AUTHORED_FRAME} /></div> : null}
    <textarea
      ref={field}
      data-inline-text
      aria-label="Cover text"
      value={composition ?? shown.text}
      spellCheck
      wrap="off"
      className={styles.inlineText}
      style={{
        "--text-offset": cqw(layout.offsetMm),
        color: drawn ? "transparent" : ink,
        caretColor: ink,
        fontFamily: coverFontStack(presentation.fontFamily),
        fontSize: cqw(presentation.fontSize * MM_PER_PT),
        fontWeight: presentation.bold ? 700 : 400,
        fontStyle: element.italic ? "italic" : "normal",
        textDecoration: element.underline ? "underline" : "none",
        textAlign: element.align,
        textTransform: element.uppercase ? "uppercase" : "none",
        lineHeight: element.lineHeight,
        letterSpacing: cqw(presentation.letterSpacing * MM_PER_PT),
        textShadow: drawn ? undefined : presentation.textShadow,
      } as React.CSSProperties}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={(event) => {
        composing.current = false;
        setComposition(null);
        edit(event.currentTarget.value, event.currentTarget.selectionStart);
      }}
      onChange={(event) => {
        if (composing.current) setComposition(event.target.value);
        else edit(event.target.value, event.target.selectionStart);
      }}
      onCopy={(event) => {
        // Line breaks that only exist on screen are not copied.
        const { selectionStart, selectionEnd } = event.currentTarget;
        if (selectionStart === selectionEnd) return;
        event.preventDefault();
        event.clipboardData.setData("text/plain", draft.raw.slice(shown.rawIndex[selectionStart], shown.rawIndex[selectionEnd]));
      }}
      onScroll={(event) => { event.currentTarget.scrollTop = 0; event.currentTarget.scrollLeft = 0; }}
      onKeyDown={(event) => {
        const mod = event.ctrlKey || event.metaKey;
        const key = event.key.toLowerCase();
        // Saving is for the whole editor; every other key belongs to the text.
        if (mod && key === "s") return;
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") { event.preventDefault(); editor.finishEditing(false); }
        else if (mod && event.key === "Enter") { event.preventDefault(); editor.finishEditing(true); }
        else if (mod && key === "z") { event.preventDefault(); step(event.shiftKey ? "future" : "past"); }
        else if (mod && key === "y") { event.preventDefault(); step("future"); }
      }}
      onBlur={() => { if (document.hasFocus()) editor.finishEditing(true); }}
    />
    </>
  );
}
