import { getPolicyProfile, sdgSuggestionLimit } from "../constants";
import { focusTopicKey } from "../focus-area-catalog";
import type { PolicyType } from "../types";
import type { AIEdit } from "./prompts";

/** Pure prompt wording for /api/ai, kept out of the route so tests can read it. */

/*
 * A custom prompt is called the USER DIRECTIVE in every prompt. It decides what is written; the company details, the
 * reference policies and an imported policy are sent along as background.
 */

/** Takes the place of "match the reference policies" when the user gave a directive. */
export const DIRECTIVE_SYSTEM_RULES = `The user gave a directive for this request. It decides what you write: the subject, what to include and what to leave out, the length, the structure and the tone. Somebody who reads only the directive and your answer must see that the answer is what was asked for.
The company details and the reference policies are background. Take the company's facts, the terminology and the register of a formal policy from them, and only where they serve the directive. Where they differ from the directive, follow the directive. Do not add the points this section usually has when the directive asks for something else. Do not state facts about the company that neither the directive nor the context gives, and never copy facts or targets of other companies from the reference policies. When the request edits existing text, make the change the directive asks for and keep every sentence it does not touch.`;

export const DIRECTIVE_CONTEXT_NOTE = "BACKGROUND ONLY. The user directive in the request decides what is written; nothing below overrides it.";

/** Opens the request, so the task that follows is read in its light. */
export function directiveLead(directive: string): string {
  return `HIGHEST PRIORITY USER DIRECTIVE: "${directive}"\n\nTASK, to be carried out as the user directive says: `;
}

/** Closes the request. `area` is the topic being written; `fixed` names the rules the document itself needs. */
export function directiveRules({ area, fixed }: { area?: string; fixed?: string } = {}): string {
  return [
    "HOW TO FOLLOW THE USER DIRECTIVE:",
    "- Write what it asks for. Everything in your answer must serve it.",
    "- It outranks the reference policies, any imported policy, the template guidance and the usual subject, length, tone, tense and structure of this section.",
    area ? `- If it names a subject outside "${area}", write about the subject it names.` : "",
    `- Only the return format${fixed ? ` and ${fixed} stay` : " stays"} as described here.`,
  ].filter(Boolean).join("\n");
}

/** Qualitative objectives read as statements of what the company does now. */
export const PRESENT_TENSE_RULE = `TENSE: Write every objective in the simple present tense: "We conduct…", "SOLEX ensures…". Never use will, shall or "is going to", including in later clauses ("and will explore" becomes "and explores"). This overrides the tense of the reference policies, the imported policy and any existing content, which often use "will".`;

/** An edit that only fixes grammar keeps the wording it is given, so it is the one edit the rule skips. The user's own instruction may ask for another tense. */
export function qualitativeToneRule(edit?: AIEdit): string {
  if (edit?.action === "grammar") return "";
  return `\n${PRESENT_TENSE_RULE}${edit?.action === "custom" && edit.instruction ? " If the user's instruction asks for another tense, use that one." : ""}`;
}

export function sdgPromptRule(policyType: PolicyType): { rule: string; example: string } {
  const allowed = sdgSuggestionLimit(policyType);
  if (!allowed) return { rule: "", example: "[1,3,8]" };
  return {
    rule: `\nThis is an environmental policy: suggest only environment-related goals, chosen from SDG ${allowed.join(", ")}. Never suggest any other goal, in particular not SDG 8 or SDG 16, even if the reference policies or the user directive name them.`,
    example: `[${allowed.slice(1, 3).join(",")}]`,
  };
}

export const REVIEW_LENGTH_RULE = `LENGTH: At most 90 words, in one or two short paragraphs. No heading. Do not write "Last Review Date" or "Next Review Date" lines, and no placeholders such as "[To be confirmed]": the document adds the dates itself. This limit overrides the length of the reference policies; an explicit user directive still wins.`;

/** What the review section says, with the limits on how much and in what form. */
export function reviewPromptInstruction(subject: string, reviewerDesignations: readonly string[]): string {
  return `Write a Review Mechanism & Continuous Improvement section for ${subject}. Name the responsible reviewer designation(s) explicitly (for example, Sustainability Manager, EHS Manager, Compliance Officer, or Executive Committee); do not refer only to a department or function. ${reviewerDesignations.length ? `Use these configured reviewer designation(s): ${reviewerDesignations.join(", ")}.` : "If no designation is configured, propose at least one suitable named designation."} Cover review frequency, triggers, approval and communication, briefly.\n${REVIEW_LENGTH_RULE}`;
}

export const REVIEW_EDIT_RULE = `Do not add "Last Review Date" or "Next Review Date" lines or placeholders such as "[To be confirmed]"; the document adds the dates itself.`;

type TopicGuidance = { qualitative?: string; quantitative?: string };

// Keyed by focusTopicKey. Only the topics a profile lists as additionalTopics get this guidance.
const TOPIC_GUIDANCE: Record<string, TopicGuidance> = {
  "do's and don'ts": {
    qualitative: `This area lists conduct rules. Start every item with "Do" or "Don't" (for example "Do declare any conflict of interest before a decision is taken", "Don't accept gifts that could influence a business decision"), and include both. These items are instructions, so the present-tense wording above does not apply to them.`,
  },
  "policy violation": {
    qualitative: "Cover how suspected violations are reported, how they are investigated, proportionate disciplinary action, and non-retaliation against anyone who reports in good faith.",
  },
  "general targets": {
    quantitative: "These are programme-wide supplier targets, not tied to one topic. Examples: the share of active suppliers that have signed the Supplier Code of Conduct, ESG assessment coverage of suppliers, and the share of suppliers that completed sustainability training.",
  },
};

/** Short extra guidance when the area being written is one of the policy type's additional topics, else "". */
export function focusTopicGuidance(policyType: PolicyType, areaName: string | undefined, kind: keyof TopicGuidance): string {
  if (!areaName) return "";
  const key = focusTopicKey(areaName);
  const listed = (getPolicyProfile(policyType).additionalTopics ?? []).some((topic) => focusTopicKey(topic) === key);
  const guidance = listed ? TOPIC_GUIDANCE[key]?.[kind] : undefined;
  return guidance ? `\nAREA GUIDANCE: ${guidance}` : "";
}
