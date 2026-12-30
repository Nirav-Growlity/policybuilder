"use client";

import * as React from "react";
import { useToast } from "@/components/ui/toast";
import { streamAI } from "@/lib/ai/client";
import type { AIContext, AIEdit, AIResponse } from "@/lib/ai/prompts";
import { applyReply, describeEdit, matchReply, undoTopicEdit, type Entry, type RowKind } from "@/lib/ai/topic-edit";
import type { SentRow } from "@/lib/ai/topic-prompts";
import { FIELD_BREAK, ITEM_BREAK, type GenerationRun, type useGenerationStreams } from "@/lib/ai/use-generation-streams";
import { getOpenPolicy, whileThisPolicyIsOpen } from "@/lib/policycraft-client-scope";
import type { QuantitativeTarget } from "@/lib/types";
import { newRowId, type TopicRows } from "./row-ids";

/** Row behaviour shared by the Qualitative and Quantitative steps. */

/** Stream keys. They follow the row or the topic, not its position. */
export const streamKeys = {
  row: (id: string) => `row-${id}`,
  edit: (topic: string) => `edit-${topic}`,
  generate: (topic: string) => `area-${topic}`,
};

/** Focuses a row's text field, marked with `data-row-field`, as soon as this update is on the page. */
export function useRowFocus() {
  const [wanted, setWanted] = React.useState<{ id: string } | null>(null);
  // Runs once per request, on the update that also shows the row. A field that appears later must not take the focus
  // from where the user went meanwhile.
  React.useEffect(() => {
    if (!wanted) return;
    const field = document.querySelector<HTMLTextAreaElement>(`[data-row-field="${wanted.id}"]`);
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [wanted]);
  return React.useCallback((id: string) => setWanted({ id }), []);
}

/** Enter finishes a row: it goes to the next one, or adds one after the last. Shift+Enter still breaks the line. */
export function onRowEnter(event: React.KeyboardEvent<HTMLTextAreaElement>, next: () => void) {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
  event.preventDefault();
  if (event.currentTarget.value.trim()) next();
}

/** The next row the user can type in: rows the AI is writing are passed over. */
export function nextFreeRow(entries: Entry<unknown>[], id: string, busy: (id: string) => boolean): string | undefined {
  return entries.slice(entries.findIndex((entry) => entry.id === id) + 1).find((entry) => !busy(entry.id))?.id;
}

/**
 * When the button the user was on has gone, puts the focus on the AI button of the row, or of its topic.
 * `leaving` is the part of the page that is about to go, such as the message with Undo.
 */
function focusEditButton(panel: string, row?: string, leaving?: string) {
  if (typeof document === "undefined") return;
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body && !(leaving && active.closest(leaving))) return;
    const button = (row ? document.querySelector<HTMLElement>(`[data-row="${row}"] [data-ai-trigger]`) : null)
      ?? document.querySelector<HTMLElement>(`#${panel} > header [data-ai-trigger]:not(:disabled)`);
    button?.focus({ preventScroll: true });
  });
}

interface RowEditJob<T> {
  rows: TopicRows<T>;
  kind: RowKind<T>;
  noun: "objective" | "target";
  topic: string;
  /** One row, or every written row of the topic. */
  only?: string;
  edit: AIEdit;
  /** DOM id of the topic's panel. */
  panel: string;
  request: (rows: Entry<T>[]) => AIContext;
  onDone?: (results: Entry<T>[]) => void;
}

interface RowEditorParts {
  streams: { start: (key: string) => GenerationRun; stop: (key: string) => void; end: (key: string, reveal: GenerationRun["reveal"]) => void };
  push: ReturnType<typeof useToast>["push"];
  dismiss: ReturnType<typeof useToast>["dismiss"];
  ask?: typeof streamAI;
}

/** Items as the streaming cells read them: the row an item belongs to, then its text. */
const encode = (rows: { id?: unknown; text?: unknown }[]) => rows.map(({ id, text }) => `${id ?? ""}${FIELD_BREAK}${text}`).join(ITEM_BREAK);
const encodePartial = (answer: Partial<AIResponse>) => encode((Array.isArray(answer.rows) ? answer.rows : [])
  .filter((row) => typeof row?.text === "string")
  .map((row) => ({ id: Array.isArray(row.from) ? row.from[0] : "", text: row.text })));

/** Runs one AI edit over a row or a topic and offers to undo it. Separate from React so it can be tested. */
export function createRowEditor({ streams, push, dismiss, ask = streamAI }: RowEditorParts) {
  return async function run<T>({ rows, kind, noun, topic, only, edit, panel, request, onDone }: RowEditJob<T>) {
    const isWritten = ({ row }: Entry<T>) => Boolean(kind.text(row).trim());
    const sent = (rows.read(topic) ?? []).filter((entry) => isWritten(entry) && (!only || entry.id === only));
    if (!sent.length) return;
    const these = sent.length === 1 ? `The ${noun} was` : `The ${noun}s were`;
    const policy = getOpenPolicy();
    const isOpen = whileThisPolicyIsOpen();
    const key = only ? streamKeys.row(only) : streamKeys.edit(topic);
    const { reveal, signal } = streams.start(key);
    const stopped = () => {
      // Deleting the row also stops its edit, and then there is nothing to report.
      const now = new Set(rows.read(topic)?.map((entry) => entry.id));
      if (sent.some((entry) => now.has(entry.id))) push(`AI edit stopped. ${these} left unchanged.`, "info");
    };
    try {
      const answer = await ask(request(sent), { signal, onPartial: (partial) => reveal.set(encodePartial(partial)) });
      if (!isOpen()) return;
      if (signal.aborted) { stopped(); return; }
      const reply = matchReply(edit, sent.map((entry) => entry.id), answer);
      if (!reply) {
        push(`The AI's answer did not match the ${noun}${sent.length === 1 ? "" : "s"} it was given, so nothing was changed. Please try again.`, "error");
        return;
      }
      const land = () => {
        const current = rows.read(topic);
        return current && applyReply({ current, sent, reply, edit, kind, newId: newRowId });
      };
      const expected = land();
      if (expected) await reveal.finish(encode(expected.results.map(({ id, row }) => ({ id, text: kind.text(row) }))));
      if (!isOpen()) return;
      if (signal.aborted) { stopped(); return; }
      const done = land();
      if (!done) {
        push(`${these} changed while the AI was working, so its edit was not used.`, "info");
        return;
      }
      const message = describeEdit(done.summary, edit, noun, sent.length);
      if (!done.changes.length && !done.summary.moved) {
        push(message || `Nothing needed changing in ${sent.length === 1 ? `this ${noun}` : `these ${noun}s`}.`, "info");
        return;
      }
      rows.write(topic, done.after);
      // Undo compares with the rows as the policy saved them.
      const saved = new Map(rows.read(topic)?.map((entry) => [entry.id, entry]));
      const settle = (entries: Entry<T>[]) => entries.map((entry) => saved.get(entry.id) ?? entry);
      const record = { before: done.before, after: settle(done.after), changes: done.changes.map((change) => ({ ...change, after: settle(change.after) })) };
      onDone?.(settle(done.results));
      focusEditButton(panel, only);

      const undo = () => {
        policy?.closed.delete(close);
        if (!isOpen()) {
          push("That edit was made in another policy, so it was not undone.", "info");
          return;
        }
        const current = rows.read(topic);
        const undone = current && undoTopicEdit(current, record);
        if (!undone || undone.outcome === "none") {
          push(current ? `The ${noun}s have changed since that edit, so it was not undone.`
            : "That topic was renamed or removed, so the edit was not undone.", "info");
          return;
        }
        // An edit still running on these rows started from the text that is about to go.
        undone.touched.forEach((id) => streams.stop(streamKeys.row(id)));
        streams.stop(streamKeys.edit(topic));
        rows.write(topic, undone.entries);
        push(undone.outcome === "all" ? "AI edit undone." : `AI edit undone. ${noun === "target" ? "Targets" : "Objectives"} you changed since were kept.`, "success");
        focusEditButton(panel, only, ".pc-toast-region");
      };
      const toast = push(message, "success", { action: { label: "Undo", onClick: undo }, duration: 12_000 });
      // The message goes when its policy closes, so Undo is not there to click in another one.
      const close = () => dismiss(toast);
      policy?.closed.add(close);
    } catch {
      if (!isOpen()) return;
      push(`The AI edit failed. ${these} left unchanged.`, "error");
    } finally {
      streams.end(key, reveal);
    }
  };
}

export function useRowEditor(streams: ReturnType<typeof useGenerationStreams>) {
  const { push, dismiss } = useToast();
  return createRowEditor({ streams, push, dismiss });
}

/** Rows as an edit request sends them. */
export const sentObjectives = (rows: Entry<string>[]): SentRow[] => rows.map(({ id, row }) => ({ id, text: row }));
export const sentTargets = (rows: Entry<QuantitativeTarget>[]): SentRow[] =>
  rows.map(({ id, row: { target, baseline, deadline, reportingFrequency } }) => ({ id, text: target, baseline, deadline, reportingFrequency }));
