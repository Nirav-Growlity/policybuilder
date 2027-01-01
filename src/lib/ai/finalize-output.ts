import { limitSuggestedSdgs, sdgSuggestionLimit } from "../constants";
import { normalizeQuantitativeTarget } from "../quantitative";
import { stripPlaceholderReviewDateLines } from "../review-dates";
import { cleanJsonText } from "./claude";
import type { AIContext } from "./prompts";

/** Turns the model's raw JSON text into the response the builder expects. */
export function finalizeModelOutput(text: string, ctx: AIContext) {
  const clean = cleanJsonText(text);
  try {
    const parsed = JSON.parse(clean);
    if (Array.isArray(parsed.targets)) {
      parsed.targets = parsed.targets.map((target: Record<string, unknown>) =>
        normalizeQuantitativeTarget(target, ctx.policy.company.reportingPeriod || "FY")
      );
    }
    // One empty row takes one item, whatever the model sent.
    if (ctx.single) {
      if (Array.isArray(parsed.objectives)) parsed.objectives = parsed.objectives.filter((item: unknown) => typeof item === "string" && item.trim()).slice(0, 1);
      if (Array.isArray(parsed.targets)) parsed.targets = parsed.targets.filter((item: { target: string }) => item.target.trim()).slice(0, 1);
    }
    // The prompt asks for these goals only; the model's answer is held to it here.
    if (ctx.type === "sdg" && Array.isArray(parsed.sdgs) && sdgSuggestionLimit(ctx.policy.policyType)) {
      parsed.sdgs = limitSuggestedSdgs(ctx.policy.policyType, parsed.sdgs);
    }
    // The document prints the dates from the company's own fields.
    if (ctx.type === "review" && typeof parsed.text === "string") {
      parsed.text = stripPlaceholderReviewDateLines(parsed.text);
    }
    return { ...parsed, source: "claude" };
  } catch {
    return { text: ctx.type === "review" ? stripPlaceholderReviewDateLines(clean) : clean, source: "claude" };
  }
}
