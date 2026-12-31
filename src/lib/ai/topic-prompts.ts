import type { PolicyType, QuantitativeTarget } from "../types";
import { editDirective, shortenLimit } from "./policy-edit";
import { directiveLead, directiveRules, focusTopicGuidance, qualitativeToneRule } from "./prompt-rules";
import type { AIEdit } from "./prompts";

/** Prompts for the rows of one topic: filling a single empty row, and editing every written row together. */

type Kind = "qualitative" | "quantitative";

interface TopicPrompt {
  kind: Kind;
  policyType: PolicyType;
  /** The topic's name. */
  area: string;
  /** The document, such as "a Environmental Policy of Acme". */
  subject: string;
  /** Year, basis and measurement rules, for quantitative targets. */
  quantitativeRules: string;
  /** The JSON shape of one target. */
  targetShape: string;
}

/** What a target keeps whatever the user asks for: the table has a year menu, and one sentence per row. */
export const QUANTITATIVE_FIXED = "the years that can be chosen and one measurable sentence for each target";

const NOUNS = { qualitative: "objective", quantitative: "target" } as const;

export type RowSettings = Pick<QuantitativeTarget, "baseline" | "deadline" | "reportingFrequency">;

/** Row settings from a request body, bounded because they are put in the prompt. */
export function parseRowSettings(value: unknown): RowSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { baseline, deadline, reportingFrequency } = value as Record<string, unknown>;
  const year = (item: unknown) => (typeof item === "string" ? item.slice(0, 20) : "");
  return { baseline: year(baseline), deadline: year(deadline), reportingFrequency: reportingFrequency === "Annually" ? "Annually" : "Target period" };
}

/** Rows with text in them. Anything that is not a list of rows comes back as it is. */
export function dropEmptyRows(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.filter((row) => {
    const text = row && typeof row === "object" ? (row as { target?: unknown }).target ?? (row as { text?: unknown }).text : row;
    return typeof text !== "string" || Boolean(text.trim());
  });
}

/** One row as an edit request sends it. Targets also carry their baseline, deadline and reportingFrequency. */
export type SentRow = { id: string; text: string } & Partial<RowSettings>;

/** AI Write on an empty row: one new item that adds to the topic's other rows. */
export function oneRowPrompt({ kind, policyType, area, subject, quantitativeRules, targetShape, others, instruction, settings }: TopicPrompt & {
  others: unknown[];
  instruction?: string;
  settings?: RowSettings;
}): string {
  const noun = NOUNS[kind];
  const rules = kind === "qualitative" ? qualitativeToneRule() : `\n${quantitativeRules}`;
  return [
    `${instruction ? directiveLead(instruction) : ""}Write exactly ONE ${kind} ${noun} for "${area}" in ${subject}.${rules}${focusTopicGuidance(policyType, area, kind)}`,
    others.length ? `\nOTHER ${noun.toUpperCase()}S ALREADY IN THIS TOPIC:\n${JSON.stringify(others)}\nCover a different point. Do not repeat, rephrase or edit any of them.` : "",
    settings ? `\nThe user has set this row to ${JSON.stringify(settings)}. Use these values unless the user directive asks for others.` : "",
    instruction ? `\n${directiveRules({ area, fixed: kind === "quantitative" ? QUANTITATIVE_FIXED : undefined })}` : "",
    `\nThis fills a single row, so return one ${noun} even if the directive or the guidance above mentions several.`,
    `Return JSON with exactly one ${noun}: ${kind === "qualitative" ? '{"objectives": ["..."]}' : `{"targets": [${targetShape}]}`}`,
  ].filter(Boolean).join("\n");
}

function rowDirective(edit: AIEdit, rows: SentRow[], noun: string): string {
  if (edit.action === "shorten") {
    return `Shorten each ${noun}: drop explanation and filler. Keep the commitments, roles and figures. Word limits: ${rows.map((row) => `${row.id}, ${shortenLimit(row.text)} words or fewer`).join("; ")}. These limits override the length guidance and the reference policies.`;
  }
  return editDirective(edit, rows.map((row) => row.text).join("\n"));
}

const FIXED_REPLY = "Return exactly one row for every row above, with \"from\" holding that row's id. Never merge, split, drop or add rows. If a row needs no change, return its text as it is. Keep every number, percentage, unit, year and standard exactly as written, and add no new ones: a row with a changed figure is discarded.";

const CUSTOM_REPLY = [
  "Change only what the instruction asks for and return every other row word for word, with its figures and years as they are.",
  "When it asks for a number of new rows, such as \"give me 2 on water\", add exactly that many and keep the rows above.",
  "\"from\" holds the id of the row a returned row came from: several ids when rows are merged into it, the same id in each part when a row is split, and [] for a new row.",
  "Return the rows in the order the topic should have. List the ids of rows the instruction removes in \"removed\". Every id above must appear in a \"from\" or in \"removed\", never in both.",
].join(" ");

const TARGET_FIELDS = "Leave out baseline, deadline and reportingFrequency for a row that keeps them. Return them only when the instruction changes them, for a new row, or when merged rows had different ones; the sentence must then name the same years.";

/** The AI edit menu, on one row or on a whole topic. The reply names the row each result came from. */
export function rowEditPrompt({ kind, policyType, area, subject, quantitativeRules, edit, rows }: Omit<TopicPrompt, "targetShape"> & { edit: AIEdit; rows: SentRow[] }): string {
  const noun = NOUNS[kind];
  const custom = edit.action === "custom";
  const target = kind === "quantitative";
  return [
    `Edit ${rows.length === 1 ? `one ${kind} ${noun}` : `the ${kind} ${noun}s`} for "${area}" in ${subject}.`,
    `\nCURRENT ROWS, in order:\n${JSON.stringify(rows)}`,
    `\nEDIT, applied to each ${noun} on its own unless it says otherwise: ${rowDirective(edit, rows, noun)}`,
    `\n${custom ? CUSTOM_REPLY : FIXED_REPLY}`,
    target && custom ? `${quantitativeRules} ${TARGET_FIELDS}` : "",
    target && !custom && edit.action !== "grammar" ? "Every target stays one complete, measurable sentence." : "",
    target ? "" : `${qualitativeToneRule(edit)}${edit.action === "grammar" ? "" : focusTopicGuidance(policyType, area, kind)}`.trim(),
    `Return JSON: {"rows": [{"from": ["${rows[0]?.id ?? "id"}"], "text": "..."}]${custom ? ', "removed": []' : ""}}${target && custom ? ', where a row may also have "baseline", "deadline" and "reportingFrequency"' : ""}`,
  ].filter(Boolean).join("\n");
}
