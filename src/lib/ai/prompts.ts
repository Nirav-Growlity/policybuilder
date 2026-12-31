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

/** Long enough for a detailed brief. The text field stops here too, so nothing is cut unseen. */
export const MAX_INSTRUCTION_CHARS = 4_000;

/** The user's own words from a request body, or undefined when there are none. */
export function parseInstruction(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim().slice(0, MAX_INSTRUCTION_CHARS) || undefined : undefined;
}
