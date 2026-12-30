import type { ImportedPolicyContext, Policy, QuantitativeTarget } from "../types";

export type AIRequestType =
  | "preface"
  | "declaration"
  | "scope"
  | "qualitative"
  | "quantitative"
  | "quantitative-topic"
  | "sdg"
  | "responsibilities"
  | "monitoring"
  | "review"
  | "definitions"
  /** One paragraph or list block of a custom section; areaName carries the section title. */
  | "custom-block"
  | "all";

/** How a custom block is laid out, so an edited list stays one item per line. */
export type AIBlockFormat = "paragraph" | "bullets" | "numbered";

/** What the AI edit menu does to text that is already written, in menu order. */
export type AIEditAction = "improve" | "shorten" | "grammar" | "rewrite" | "custom";

export interface AIEdit {
  action: AIEditAction;
  /** The user's words for a custom edit, or extra direction for a rewrite. */
  instruction?: string;
}

export interface AIContext {
  type: AIRequestType;
  policy: Policy;
  referencePolicy?: ImportedPolicyContext | null;
  areaIndex?: number;
  areaName?: string;
  customPrompt?: string;
  existingContent?: unknown;
  /** Edit the text in existingContent instead of writing new content. For "qualitative" and "quantitative" that is a list of rows with ids. */
  edit?: AIEdit;
  /** Fill one empty row: "qualitative" and "quantitative" requests return exactly one item, unlike those in existingContent. */
  single?: boolean;
  /** With `single`, the years and basis the user already chose in the empty row. */
  rowSettings?: Pick<QuantitativeTarget, "baseline" | "deadline" | "reportingFrequency">;
  /** For "custom-block" requests: the block's format. */
  blockFormat?: AIBlockFormat;
}

export interface AIResponse {
  text?: string;
  objectives?: string[];
  targets?: { target: string; baseline: string; deadline: string; reportingFrequency?: "Annually" | "Target period"; subtopics?: string[] }[];
  /** Edited rows, each naming the ids it came from, and the ids of rows the edit removed. Checked by matchReply. */
  rows?: unknown;
  removed?: unknown;
  sdgs?: number[];
  responsibilities?: { role: string; duty: string }[];
  source: "mock" | "claude";
}

export function parseRequestedCount(prompt?: string): number | null {
  if (!prompt) return null;
  const lower = prompt.toLowerCase();
  const digitMatch = lower.match(/\b([1-9])\b/);
  if (digitMatch) return parseInt(digitMatch[1], 10);

  const wordMap: Record<string, number> = {
    one: 1,
    single: 1,
    two: 2,
    double: 2,
    three: 3,
    four: 4,
    five: 5,
  };
  for (const [word, num] of Object.entries(wordMap)) {
    if (new RegExp(`\\b${word}\\b`).test(lower)) return num;
  }
  return null;
}
