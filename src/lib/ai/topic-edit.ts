import { alignTargetYears, getTargetYearMismatches, normalizeQuantitativeTarget, normalizeYear, REPORTING_FREQUENCY, TARGET_PERIOD } from "../quantitative";
import type { QuantitativeTarget } from "../types";
import { sameFigures } from "./figures";
import { EDIT_DONE } from "./policy-edit";
import type { AIEdit } from "./prompts";

/**
 * AI edits of rows that already have text: one row, or a whole topic at once.
 * Every row has an id. The reply says which ids each returned row came from, so nothing here depends on position.
 */

/** A row with the id it keeps for as long as it exists. Ids are held in memory, never saved. */
export interface Entry<T> {
  id: string;
  row: T;
}

type Settings = Pick<QuantitativeTarget, "baseline" | "deadline" | "reportingFrequency">;

/** One returned row. `from` holds the ids it came from; a new row has none. */
export interface ReplyRow extends Partial<Settings> {
  from: string[];
  text: string;
}

/** The model's answer as it arrives, not checked yet. */
export interface TopicReply {
  rows?: unknown;
  removed?: unknown;
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === "string";

/** Only a custom instruction may add, remove, merge, split or move rows, or change figures and dates. */
const isFixed = (edit: AIEdit) => edit.action !== "custom";

/** Checks an answer against the rows that were sent. Null when it cannot be matched to them with certainty. */
export function matchReply(edit: AIEdit, sent: readonly string[], reply: TopicReply): ReplyRow[] | null {
  if (!Array.isArray(reply.rows)) return null;
  const removed = reply.removed ?? [];
  if (!Array.isArray(removed) || !removed.every(isId) || new Set(removed).size !== removed.length) return null;

  const rows: ReplyRow[] = [];
  const used = new Set<string>();
  for (const item of reply.rows) {
    if (!isObject(item) || typeof item.text !== "string" || !item.text.trim()) return null;
    const { from } = item;
    if (!Array.isArray(from) || !from.every(isId) || new Set(from).size !== from.length || from.some((id) => !sent.includes(id))) return null;
    if (isFixed(edit) && (from.length !== 1 || used.has(from[0]))) return null;
    from.forEach((id) => used.add(id));
    const setting = (name: keyof Settings) => (typeof item[name] === "string" ? { [name]: item[name] } : {});
    rows.push({ from, text: item.text.trim(), ...setting("baseline"), ...setting("deadline"), ...setting("reportingFrequency") });
  }
  // Every row must be accounted for: a row the answer merely forgot is not taken for a removed one.
  if (removed.some((id) => !sent.includes(id) || used.has(id)) || used.size + removed.length !== sent.length) return null;
  return isFixed(edit) && removed.length ? null : rows;
}

/** How a step's rows are read and changed. */
export interface RowKind<T> {
  text: (row: T) => string;
  /** New wording only. */
  reword: (row: T, text: string) => T;
  /** What a custom instruction made of a row, or of nothing. Fields the reply leaves out stay as they are. */
  revise: (row: T | undefined, reply: ReplyRow) => T;
}

export const objectiveKind: RowKind<string> = { text: (row) => row, reword: (_, text) => text, revise: (_, reply) => reply.text };

export const targetKind = (reportingPeriod: "FY" | "CY"): RowKind<QuantitativeTarget> => ({
  text: (row) => row.target,
  reword: (row, text) => ({ ...row, target: text }),
  revise: (row, reply) => {
    const wanted = reply.reportingFrequency === REPORTING_FREQUENCY || reply.reportingFrequency === TARGET_PERIOD ? reply.reportingFrequency : undefined;
    if ((wanted ?? row?.reportingFrequency) === REPORTING_FREQUENCY) return { ...row, target: reply.text, baseline: "", deadline: "", reportingFrequency: REPORTING_FREQUENCY };
    const year = (field: "baseline" | "deadline") => {
      const given = normalizeYear(reply[field], reportingPeriod);
      if (given || !row) return given ?? "";
      // The sentence was given another year without the field: the sentence is what the user asked for, so the field follows it.
      const moved = getTargetYearMismatches({ ...row, target: reply.text })[field] && !getTargetYearMismatches(row)[field];
      return moved ? "" : row[field];
    };
    const next = { ...row, ...normalizeQuantitativeTarget({ target: reply.text, baseline: year("baseline"), deadline: year("deadline"), reportingFrequency: TARGET_PERIOD }, reportingPeriod) };
    return { ...next, target: alignTargetYears(next) };
  },
});

export interface EditSummary {
  edited: number;
  added: number;
  removed: number;
  /** For each merge, how many rows became one; for each split, how many rows one became. */
  merged: number[];
  split: number[];
  moved: boolean;
  dates: number;
  basis: number;
  figures: number;
  /** Rows left as they were because the AI changed a figure in them. */
  protected: number;
}

/** Rows that an edit turned into other rows. They are undone together or not at all. */
interface Change<T> {
  before: Entry<T>[];
  after: Entry<T>[];
}

export interface TopicEditRecord<T> {
  /** The topic's rows before and after the edit, empty rows included. */
  before: Entry<T>[];
  after: Entry<T>[];
  changes: Change<T>[];
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const byId = <T>(entries: Entry<T>[]) => new Map(entries.map((entry) => [entry.id, entry]));
const order = (entries: Entry<unknown>[], among: { has: (id: string) => boolean }) => entries.map((entry) => entry.id).filter((id) => among.has(id));

/** Puts a checked answer into the topic. Null when a row that was sent has changed or gone since. */
export function applyReply<T>({ current, sent, reply, edit, kind, newId }: {
  current: Entry<T>[];
  sent: Entry<T>[];
  reply: ReplyRow[];
  edit: AIEdit;
  kind: RowKind<T>;
  newId: () => string;
}): (TopicEditRecord<T> & { summary: EditSummary; results: Entry<T>[] }) | null {
  const now = byId(current);
  if (sent.some((entry) => !same(now.get(entry.id)?.row, entry.row))) return null;
  const sources = byId(sent);
  const summary: EditSummary = { edited: 0, added: 0, removed: 0, merged: [], split: [], moved: false, dates: 0, basis: 0, figures: 0, protected: 0 };

  const taken = new Set<string>();
  // The first row made from another keeps its id; a second half and a new row get their own.
  const identity = (from: string[]) => {
    const id = from.find((item) => !taken.has(item)) ?? newId();
    taken.add(id);
    return id;
  };
  let results: Entry<T>[];
  if (isFixed(edit)) {
    const answers = new Map(reply.map((item) => [item.from[0], item.text]));
    results = sent.map(({ id, row }) => {
      const text = answers.get(id)!;
      if (sameFigures(kind.text(row), text)) return { id, row: kind.reword(row, text) };
      summary.protected += 1;
      return { id, row };
    });
  } else {
    results = reply.map((item) => ({ id: identity(item.from), row: kind.revise(item.from.length ? sources.get(item.from[0])!.row : undefined, item) }));
  }

  // Which rows became which: linked rows form one change.
  const changes: Change<T>[] = [];
  const links = results.map((entry, index) => ({ from: isFixed(edit) ? [entry.id] : reply[index].from, entry }));
  const seen = new Set<string>();
  for (const source of sent) {
    if (seen.has(source.id)) continue;
    const ids = new Set([source.id]);
    for (let size = 0; size !== ids.size;) {
      size = ids.size;
      for (const link of links) if (link.from.some((id) => ids.has(id))) link.from.forEach((id) => ids.add(id));
    }
    ids.forEach((id) => seen.add(id));
    const before = sent.filter((entry) => ids.has(entry.id));
    const after = links.filter((link) => link.from.some((id) => ids.has(id))).map((link) => link.entry);
    if (same(before, after)) continue;
    changes.push({ before, after });
    if (!after.length) summary.removed += before.length;
    else if (before.length > 1) summary.merged.push(before.length);
    else if (after.length > 1) summary.split.push(after.length);
    else {
      summary.edited += 1;
      const [old, next] = [before[0].row, after[0].row];
      const settings = (row: T) => (isObject(row) ? row as Partial<Settings> : {});
      if (settings(old).reportingFrequency !== settings(next).reportingFrequency) summary.basis += 1;
      else if (settings(old).baseline !== settings(next).baseline || settings(old).deadline !== settings(next).deadline) summary.dates += 1;
      if (!sameFigures(kind.text(old), kind.text(next), "number")) summary.figures += 1;
    }
  }
  for (const link of links) {
    if (link.from.length) continue;
    summary.added += 1;
    changes.push({ before: [], after: [link.entry] });
  }

  const kept = new Set(results.map((entry) => entry.id));
  const remaining = byId(sent);
  summary.moved = !same(order(sent, kept), order(results, remaining));
  return { before: current, after: placeResults(current, remaining, results), changes, summary, results };
}

/** Results take the places of the rows that were sent, in the answer's order. Other rows stay where they are; extra results follow. */
function placeResults<T>(current: Entry<T>[], sent: Map<string, Entry<T>>, results: Entry<T>[]): Entry<T>[] {
  const last = current.findLastIndex((entry) => sent.has(entry.id));
  let used = 0;
  return current.flatMap((entry, index) => {
    if (!sent.has(entry.id)) return [entry];
    const next = results.slice(used, index === last ? undefined : used + 1);
    used += next.length;
    return next;
  });
}

export interface TopicUndo<T> {
  entries: Entry<T>[];
  /** The rows the undo puts back, changes or takes away. */
  touched: string[];
  /** Whether everything the edit did was taken back, only the rows not changed since, or nothing. */
  outcome: "all" | "some" | "none";
}

/**
 * Takes an edit back without losing later work. A change is undone when all the rows it made are still as the AI left them.
 * Otherwise those rows stay as they are now. Rows added since stay, and rows deleted since stay deleted.
 */
export function undoTopicEdit<T>(current: Entry<T>[], { before, after, changes }: TopicEditRecord<T>): TopicUndo<T> {
  const now = byId(current);
  const undone = changes.filter((change) => change.after.every((entry) => same(now.get(entry.id)?.row, entry.row)));
  const rows = new Map(current.map((entry) => [entry.id, entry]));
  for (const change of undone) {
    change.after.forEach((entry) => rows.delete(entry.id));
    change.before.forEach((entry) => rows.set(entry.id, entry));
  }

  // The old order comes back unless something else has moved the rows since.
  const [had, made] = [byId(before), byId(after)];
  const reordered = !same(order(before, made), order(after, had));
  const unmoved = same(order(after, now), order(current, made));
  const ids = unmoved ? weave(before, current) : weave(current, before);
  const entries = ids.flatMap((id) => rows.get(id) ?? []);
  const touched = [...new Set(undone.flatMap((change) => [...change.before, ...change.after].map((entry) => entry.id)))];
  const wanted = changes.length + (reordered ? 1 : 0);
  const restored = undone.length + (reordered && unmoved ? 1 : 0);
  return { entries: restored ? entries : current, touched, outcome: !restored ? "none" : restored === wanted ? "all" : "some" };
}

/** The ids of both lists: the first list's order, with each id only the second has placed after the one it follows there. */
function weave(first: Entry<unknown>[], second: Entry<unknown>[]): string[] {
  const ids = first.map((entry) => entry.id);
  second.forEach(({ id }, index) => {
    if (ids.includes(id)) return;
    const previous = second[index - 1]?.id;
    ids.splice(previous === undefined ? 0 : ids.indexOf(previous) + 1, 0, id);
  });
  return ids;
}

/** What an edit did, in plain words: "3 targets edited, 1 removed. Dates changed on 1 target." */
export function describeEdit(summary: EditSummary, edit: AIEdit, noun: "objective" | "target", sent: number): string {
  const count = (total: number) => `${total} ${noun}${total === 1 ? "" : "s"}`;
  const sentences: string[] = [];
  if (isFixed(edit)) {
    const done = EDIT_DONE[edit.action];
    const unchanged = sent - summary.edited - summary.protected;
    if (summary.edited && edit.action === "grammar") sentences.push(sent === 1 ? `${noun === "target" ? "Target" : "Objective"} corrected.` : `${count(sent)} ${done}, ${summary.edited} corrected.`);
    else if (summary.edited) sentences.push(sent === 1 ? `${noun === "target" ? "Target" : "Objective"} ${done}.` : `${count(summary.edited)} ${done}${unchanged ? `, ${unchanged} needed no change` : ""}.`);
    if (summary.protected) sentences.push(sent === 1
      ? `The ${noun} was left as it was because the AI changed a figure.`
      : `${count(summary.protected)} ${summary.protected === 1 ? "was left as it was" : "were left as they were"} because the AI changed a figure.`);
    return sentences.join(" ");
  }
  const parts: [number, string][] = [
    [summary.edited, "edited"],
    ...summary.merged.map((total): [number, string] => [total, "merged into 1"]),
    ...summary.split.map((total): [number, string] => [1, `split into ${total}`]),
    [summary.added, "added"],
    [summary.removed, "removed"],
  ];
  const done = parts.filter(([total]) => total > 0).map(([total, what], index) => `${index === 0 ? count(total) : total} ${what}`);
  if (done.length) sentences.push(`${done.join(", ")}.`);
  if (summary.moved) sentences.push("Order changed.");
  if (summary.dates) sentences.push(`Dates changed on ${count(summary.dates)}.`);
  if (summary.basis) sentences.push(`Reporting basis changed on ${count(summary.basis)}.`);
  if (summary.figures) sentences.push(`Figures changed on ${count(summary.figures)}.`);
  return sentences.join(" ");
}
