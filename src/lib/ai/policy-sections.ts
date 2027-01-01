import { limitSuggestedSdgs } from "../constants";
import { initialPolicy } from "../initial-policy";
import { alignTargetYears, normalizeQuantitativeTarget, REPORTING_FREQUENCY, syncQuantitativeAreas, TARGET_PERIOD } from "../quantitative";
import { getEnabledSections, getSection, sectionHasContent } from "../sections";
import type { Policy, QuantitativeTarget, StepId } from "../types";
import type { AIContext, AIResponse } from "./prompts";
import { parseRequestedCount } from "./requested-count";
import { FIELD_BREAK, ITEM_BREAK } from "./use-generation-streams";

/**
 * The sections of a policy the AI writes: what to ask, and what an answer becomes. The AI buttons in the steps and
 * the writer that fills a whole policy (policy-writer.ts) share this.
 */

export type TextSection = "preface" | "declaration" | "scope" | "definitions" | "monitoring" | "review";
type GeneratedTarget = NonNullable<AIResponse["targets"]>[number];
type Role = Policy["responsibilities"][number];

const hasText = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim());
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

/* ── Text sections ── */

export function sectionText(policy: Policy, key: TextSection): string {
  switch (key) {
    case "definitions": return policy.definitions?.content ?? "";
    case "monitoring": return policy.monitoring;
    case "review": return policy.reviewMechanism;
    default: return policy.declaration[key];
  }
}

export function sectionTextPatch(policy: Policy, key: TextSection, text: string): Partial<Policy> {
  switch (key) {
    case "definitions": {
      const title = policy.definitions?.title || getSection(policy, "definitions")?.title || "Definitions";
      return { definitions: { title, content: text } };
    }
    case "monitoring": return { monitoring: text };
    case "review": return { reviewMechanism: text };
    default: return { declaration: { ...policy.declaration, [key]: text } };
  }
}

/* ── Lists: objectives, targets, roles and goals ── */

interface ListOptions {
  /** The user stopped the writing, so only what was finished counts. */
  stopped?: boolean;
  /** May name how many items to write. */
  customPrompt?: string;
}

/** New items only, and no more than were asked for. */
function newItems<T>(items: T[], existing: T[], key: (item: T) => string, customPrompt?: string) {
  const known = new Set(existing.map((item) => key(item).toLowerCase().trim()));
  const added = items.filter((item) => !known.has(key(item).toLowerCase().trim()));
  const count = parseRequestedCount(customPrompt);
  return count && count > 0 ? added.slice(0, count) : added;
}

export const encodeObjectives = (objectives: unknown) => list(objectives).filter((item) => typeof item === "string").join(ITEM_BREAK);

export function newObjectives(answer: unknown, existing: string[], { stopped, customPrompt }: ListOptions = {}): string[] {
  let objectives = list(answer).filter(hasText);
  // A stopped stream keeps only the objectives that were finished.
  if (stopped) objectives = objectives.filter((item, i) => i < objectives.length - 1 || /[.!?]$/.test(item.trim()));
  return newItems(objectives, existing, (item) => item, customPrompt);
}

/** Targets as one paced stream: items split by ITEM_BREAK, and each item's description, baseline, deadline and basis by FIELD_BREAK. */
export const encodeTargets = (targets: unknown) => list(targets)
  .filter((item): item is Partial<Record<keyof GeneratedTarget, unknown>> => Boolean(item) && typeof item === "object")
  .map((item) => [item.target, item.baseline, item.deadline, item.reportingFrequency].map((value) => typeof value === "string" ? value : "").join(FIELD_BREAK))
  .join(ITEM_BREAK);

/** A stopped stream keeps only the targets that finished, including their reporting basis. */
export function finishedTargets(targets: unknown, stopped = false): GeneratedTarget[] {
  const complete = list(targets).filter((item): item is GeneratedTarget => Boolean(item) && typeof item === "object" && hasText((item as GeneratedTarget).target));
  return stopped ? complete.filter((item) => item.reportingFrequency === REPORTING_FREQUENCY || item.reportingFrequency === TARGET_PERIOD) : complete;
}

/** Answers as rows: known years and basis, with the years in the description matching them. */
export const targetRows = (targets: GeneratedTarget[], reportingPeriod: "FY" | "CY"): QuantitativeTarget[] => targets
  .map((target) => normalizeQuantitativeTarget(target, reportingPeriod))
  .map((target) => ({ ...target, target: alignTargetYears(target) }));

export const newTargets = (answer: unknown, existing: QuantitativeTarget[], reportingPeriod: "FY" | "CY", { stopped, customPrompt }: ListOptions = {}) =>
  newItems(targetRows(finishedTargets(answer, stopped), reportingPeriod), existing, (item) => item.target, customPrompt);

export const encodeRoles = (roles: unknown) => list(roles)
  .filter((item): item is Partial<Record<keyof Role, unknown>> => Boolean(item) && typeof item === "object")
  .map((item) => `${typeof item.role === "string" ? item.role : ""}${typeof item.duty === "string" ? `${FIELD_BREAK}${item.duty}` : ""}`)
  .join(ITEM_BREAK);

export function newRoles(answer: unknown, existing: Role[], { stopped, customPrompt }: ListOptions = {}): Role[] {
  let roles = list(answer).filter((item): item is Role => hasText((item as Role | null)?.role) && typeof (item as Role).duty === "string");
  // A stopped stream keeps only the roles whose duty was finished.
  if (stopped) roles = roles.filter((item, i) => i < roles.length - 1 || /[.!?]$/.test(item.duty.trim()));
  return newItems(roles, existing, (item) => item.role, customPrompt);
}

const isGoal = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 17;
// Suggested goals stream through a paced reveal as two-digit codes, so they light up one at a time
// at an even rhythm (about one every 200ms) however quickly the model names them.
export const GOAL_PACE = { charsPerSecond: 15, catchUpMs: Infinity };
export const encodeGoals = (goals: unknown) => list(goals).filter(isGoal).map((n) => String(n).padStart(2, "0")).join(ITEM_BREAK);
export const decodeGoals = (text: string) => text.split(ITEM_BREAK).filter((code) => code.length === 2).map(Number);
/** Every goal the answer names, and those that fit the policy type. */
export function suggestedGoals(answer: unknown, policyType: Policy["policyType"]) {
  const named = Array.from(new Set(list(answer).filter(isGoal)));
  return { named, goals: limitSuggestedSdgs(policyType, named) };
}

/* ── Writing a whole policy ── */

export interface PolicySectionItem {
  /** Stable while the policy is edited: a focus area's sections are named after the area. */
  id: string;
  kind: TextSection | "qualitative" | "quantitative" | "sdg" | "responsibilities";
  /** The step it is written in. */
  step: StepId;
  /** The section's own title, also for each focus area in it. */
  title: string;
  area?: string;
}

export const areaItemId = (kind: "qualitative" | "quantitative", area: string) => `${kind}:${area}`;

const WRITTEN_IN: [PolicySectionItem["kind"], StepId][] = [
  ["preface", "declaration"], ["declaration", "declaration"], ["scope", "declaration"], ["definitions", "declaration"],
  ["qualitative", "qualitative"], ["quantitative", "quantitative"], ["sdg", "sdg"],
  ["responsibilities", "responsibilities"], ["monitoring", "responsibilities"], ["review", "responsibilities"],
];

/** Everything the AI can write in this policy, in the order of the steps. Hidden and custom sections are left out. */
export function policySectionItems(policy: Policy): PolicySectionItem[] {
  const titles = new Map(getEnabledSections(policy).map((section) => [section.kind as string, section.title]));
  const areas = Array.from(new Set(policy.focusAreas.filter(hasText)));
  return WRITTEN_IN.flatMap(([kind, step]): PolicySectionItem[] => {
    const title = titles.get(kind);
    if (title === undefined) return [];
    if (kind === "qualitative" || kind === "quantitative") return areas.map((area) => ({ id: areaItemId(kind, area), kind, step, title, area }));
    return [{ id: kind, kind, step, title }];
  });
}

/** Objectives and targets are written per focus area. Without one they wait for the Focus step. */
export function sectionsWithoutArea(policy: Policy): PolicySectionItem[] {
  if (policy.focusAreas.some(hasText)) return [];
  return getEnabledSections(policy).flatMap(({ kind, title }): PolicySectionItem[] => kind === "qualitative" || kind === "quantitative" ? [{ id: kind, kind, step: "focus", title }] : []);
}

export const isCompleteRole = ({ role, duty }: Role) => hasText(role) && hasText(duty);

/** Compared field by field: the database can hand the keys back in another order. */
export function hasDefaultRoles(policy: Policy) {
  const defaults = initialPolicy(policy.policyType).responsibilities;
  return policy.responsibilities.length === defaults.length
    && defaults.every(({ role, duty }, i) => policy.responsibilities[i].role === role && policy.responsibilities[i].duty === duty);
}

/** What the section holds now. Empty rows do not count, and neither does a role without its duty. */
function sectionContent(policy: Policy, { kind, area }: PolicySectionItem): string | unknown[] {
  switch (kind) {
    case "qualitative": return (policy.qualitative[area!] ?? []).filter(hasText);
    case "quantitative": return (policy.quantitative.find((entry) => entry.area === area)?.targets ?? []).filter((target) => hasText(target.target));
    case "sdg": return policy.sdgs;
    case "responsibilities": return policy.responsibilities.filter(isCompleteRole);
    default: return sectionText(policy, kind).trim();
  }
}

export const isSectionEmpty = (policy: Policy, item: PolicySectionItem) => sectionContent(policy, item).length === 0;

/** Tells whether a section still holds what it held before. */
export const sectionFingerprint = (policy: Policy, item: PolicySectionItem) => JSON.stringify(sectionContent(policy, item));

/** Whether anybody, or the AI, has written in this policy. The texts a new policy starts with do not count. */
export function hasWrittenContent(policy: Policy) {
  const defaults = initialPolicy(policy.policyType);
  const everySection = { ...policy, sections: policy.sections?.map((section) => ({ ...section, enabled: true })) };
  return policySectionItems(everySection).some((item) => {
    if (item.kind === "definitions" && policy.definitions?.content === defaults.definitions?.content) return false;
    if (item.kind === "responsibilities") return !hasDefaultRoles(policy) && policy.responsibilities.some(({ role, duty }) => hasText(role) || hasText(duty));
    return !isSectionEmpty(policy, item);
  }) || (policy.sections ?? []).some((section) => section.kind === "custom" && sectionHasContent(policy, section));
}

/** The same request the section's own AI button sends while the section is empty. */
export function sectionRequest(policy: Policy, item: PolicySectionItem): AIContext {
  switch (item.kind) {
    case "qualitative": return { type: "qualitative", policy, areaIndex: policy.focusAreas.indexOf(item.area!), existingContent: [] };
    case "quantitative": {
      // Only the open step keeps the targets in line with the focus areas, and the prompt finds the area by its place.
      const quantitative = syncQuantitativeAreas(policy.quantitative, policy.focusAreas, policy.company.reportingPeriod || "FY");
      return { type: "quantitative", policy: { ...policy, quantitative }, areaIndex: quantitative.findIndex((entry) => entry.area === item.area), existingContent: [] };
    }
    case "sdg": return { type: "sdg", policy };
    case "responsibilities": return { type: "responsibilities", policy, existingContent: [] };
    default: return { type: item.kind, policy, existingContent: "" };
  }
}

/** The answer so far, as the text the step reveals. */
export function sectionPreview(answer: Partial<AIResponse>, item: PolicySectionItem, policy: Policy): string {
  switch (item.kind) {
    case "qualitative": return encodeObjectives(answer.objectives);
    case "quantitative": return encodeTargets(answer.targets);
    // The server streams the model's raw text, so what arrives is held to the policy type's goals here too.
    case "sdg": return encodeGoals(limitSuggestedSdgs(policy.policyType, answer.sdgs));
    case "responsibilities": return encodeRoles(answer.responsibilities);
    default: return typeof answer.text === "string" ? answer.text : "";
  }
}

/** A finished answer in the shape of the policy. `preview` is the same content as the step reveals it. */
export interface WrittenSection {
  patch: (policy: Policy) => Partial<Policy> | null;
  preview: string;
}

/** Null when the answer holds nothing for the section. */
export function writtenSection(answer: AIResponse, item: PolicySectionItem, policy: Policy): WrittenSection | null {
  const reportingPeriod = policy.company.reportingPeriod || "FY";
  switch (item.kind) {
    case "qualitative": {
      const area = item.area!;
      const objectives = newObjectives(answer.objectives, []);
      return objectives.length ? {
        preview: encodeObjectives(objectives),
        // An empty row the user has just added stays.
        patch: (current) => ({ qualitative: { ...current.qualitative, [area]: [...(current.qualitative[area] ?? []), ...objectives] } }),
      } : null;
    }
    case "quantitative": {
      const targets = newTargets(answer.targets, [], reportingPeriod);
      return targets.length ? {
        preview: encodeTargets(targets),
        patch: (current) => {
          const synced = syncQuantitativeAreas(current.quantitative, current.focusAreas, current.company.reportingPeriod || "FY");
          const at = synced.findIndex((entry) => entry.area === item.area);
          return at < 0 ? null : { quantitative: synced.map((entry, index) => index === at ? { ...entry, targets: [...entry.targets, ...targets] } : entry) };
        },
      } : null;
    }
    case "sdg": {
      const { goals } = suggestedGoals(answer.sdgs, policy.policyType);
      return goals.length ? { preview: encodeGoals(goals), patch: () => ({ sdgs: [...goals].sort((a, b) => a - b) }) } : null;
    }
    case "responsibilities": {
      const roles = newRoles(answer.responsibilities, []);
      // A role the user is still filling in stays.
      return roles.length ? { preview: encodeRoles(roles), patch: (current) => ({ responsibilities: [...current.responsibilities, ...roles] }) } : null;
    }
    default: {
      const kind = item.kind;
      const text = answer.text;
      return hasText(text) ? { preview: text, patch: (current) => sectionTextPatch(current, kind, text) } : null;
    }
  }
}
