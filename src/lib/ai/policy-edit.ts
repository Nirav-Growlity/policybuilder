import { parseInstruction, type AIBlockFormat, type AIEdit, type AIRequestType } from "./prompts";

/** Request types whose existing text the AI edit menu can change. */
export const EDITABLE_TEXT_TYPES = ["preface", "declaration", "scope", "monitoring", "review", "definitions", "custom-block"] as const satisfies readonly AIRequestType[];
export type EditableTextType = (typeof EDITABLE_TEXT_TYPES)[number];

const TEXT_SECTION_NAMES: Record<EditableTextType, string> = {
  preface: "Preface",
  declaration: "Policy declaration",
  scope: "Scope",
  monitoring: "Monitoring, reporting and transparency",
  review: "Review mechanism and continuous improvement",
  definitions: "Definitions",
  "custom-block": "Custom section",
};

const BLOCK_FORMATS: readonly AIBlockFormat[] = ["paragraph", "bullets", "numbered"];

/** Validates a custom block's format from a request body; anything else is treated as a paragraph. */
export function parseBlockFormat(value: unknown): AIBlockFormat {
  return (BLOCK_FORMATS as readonly unknown[]).includes(value) ? (value as AIBlockFormat) : "paragraph";
}

/** Tells the model to keep a list one item per line, with no markers the builder would print twice. */
export function blockFormatNote(format: AIBlockFormat): string {
  if (format === "paragraph") return "The block is one paragraph of running prose.";
  return `The block is a ${format === "numbered" ? "numbered" : "bulleted"} list stored as one item per line. Return one item per line, separated by a single newline, with no bullet characters and no numbering: the document adds them.`;
}

export function isEditableTextType(type: AIRequestType): type is EditableTextType {
  return (EDITABLE_TEXT_TYPES as readonly string[]).includes(type);
}

export function textSectionName(type: EditableTextType) {
  return TEXT_SECTION_NAMES[type];
}

/** The text of a section that an edit works on. Objectives and targets are edited as rows. */
export function editSourceText(existing: unknown): string {
  return typeof existing === "string" ? existing.trim() : "";
}

const EDIT_ACTIONS = ["improve", "shorten", "grammar", "rewrite", "custom"] as const satisfies readonly AIEdit["action"][];

/** Validates an edit from a request body. */
export function parseEdit(value: unknown): AIEdit | null {
  if (!value || typeof value !== "object") return null;
  const { action, instruction } = value as { action?: unknown; instruction?: unknown };
  if (!(EDIT_ACTIONS as readonly unknown[]).includes(action)) return null;
  if (instruction !== undefined && typeof instruction !== "string") return null;
  const trimmed = parseInstruction(instruction);
  return { action: action as AIEdit["action"], ...(trimmed ? { instruction: trimmed } : {}) };
}

/** The toast verb once an edit lands: "Preface improved." */
export const EDIT_DONE: Record<AIEdit["action"], string> = { improve: "improved", shorten: "shortened", grammar: "checked", rewrite: "rewritten", custom: "updated" };

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** A hard word limit for shortening; "about half" alone barely shortens long text. */
export function shortenLimit(text: string) {
  return Math.max(8, Math.round(words(text) * 0.6));
}

/** What the model is asked to do to the current text. */
export function editDirective(edit: AIEdit, current: string): string {
  const instruction = edit.instruction?.trim();
  switch (edit.action) {
    case "improve":
      return "Improve clarity, completeness and professional tone. Keep every fact, role, number and commitment; do not invent new obligations. Keep roughly the same length.";
    case "shorten":
      return `Shorten this text: merge sentences that overlap and drop explanation. Keep the commitments, roles and figures. The current text is ${words(current)} words. Your answer must be ${shortenLimit(current)} words or fewer. This limit overrides the length guidance and the reference policies.`;
    case "grammar":
      return "Correct grammar, spelling and punctuation only. Keep the wording, meaning, structure and length as they are.";
    case "rewrite":
      return `The current text is being replaced: write a fresh draft with new wording and structure. Keep the facts, names and figures, but do not copy its sentences.${instruction ? ` Also follow this direction: "${instruction}".` : ""}`;
    case "custom":
      return `Revise the current text as the user instructs: "${instruction || "Improve clarity and professional tone."}". Keep its facts, names and figures unless the instruction says otherwise.`;
  }
}

/** The shared middle of every edit prompt: the current text, then the edit. */
export function editPromptBody(edit: AIEdit, label: string, current: string) {
  // The user may ask for more: "add a paragraph on water" needs new points.
  const scope = edit.action === "custom" && edit.instruction
    ? `Return the whole ${label} as it reads after the edit. Add, drop or move points where the instruction asks for it. Keep every other sentence as it is.`
    : `Return only the edited ${label}. Do not add new points beside it.`;
  return `CURRENT ${label.toUpperCase()}:\n"""\n${current}\n"""\n\nEDIT: ${editDirective(edit, current)}\n${scope}`;
}
