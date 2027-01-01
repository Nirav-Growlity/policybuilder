import { getCompanyClassificationContext } from "../company-classification";
import { getPolicyProfile } from "../constants";
import { getQuantitativeYearOptions, REPORTING_FREQUENCY, TARGET_PERIOD } from "../quantitative";
import { buildImportedPolicyContext } from "./imported-policy-context";
import { blockFormatNote, editPromptBody, editSourceText, isEditableTextType, parseBlockFormat, textSectionName } from "./policy-edit";
import { DIRECTIVE_CONTEXT_NOTE, DIRECTIVE_SYSTEM_RULES, REVIEW_EDIT_RULE, directiveLead, directiveRules, focusTopicGuidance, qualitativeToneRule, reviewPromptInstruction, sdgPromptRule } from "./prompt-rules";
import type { AIContext } from "./prompts";
import { parseRequestedCount } from "./requested-count";
import { buildTemplateContext } from "./template-context";
import { oneRowPrompt, QUANTITATIVE_FIXED, rowEditPrompt, type SentRow } from "./topic-prompts";

/** The prompt of every /api/ai request, kept out of the route so tests can read it. */

const ROLE = "You are a senior sustainability consultant who writes formal sustainability policy documents for companies. You adapt the topic, commitments, measures, and frameworks to the selected policy type.";
const JSON_ONLY = "Always return valid JSON with no markdown fences.";

const SYSTEM_BASE = `${ROLE}
Use the provided reference policies as context for what to write and where to write what, adapting to the specific company's industry and focus areas.
CRITICAL INSTRUCTION: Analyze the reference documents to see exactly how much content is written for the specific section you are generating. Your response MUST match the same length, depth, and structure. Do not generate a 5-paragraph essay for a section that is only 3 sentences in the reference policies.
${JSON_ONLY}`;

/** With a custom prompt, the user's words set the subject and length instead of the reference policies. */
const SYSTEM_DIRECTED = `${ROLE}\n${DIRECTIVE_SYSTEM_RULES}\n${JSON_ONLY}`;

export function buildPolicyPrompt(ctx: AIContext): { user: string; system: string; context: string } {
  const p = ctx.policy;
  const profile = getPolicyProfile(p.policyType);
  const tpl = p.presentationTemplate || "standard";
  let templateContext = "";
  
  if (tpl === "executive") {
    templateContext = "The user has selected an 'Executive Summary' template. Your generated content should be highly concise and focus strictly on high-level targets and immediate responsibilities. Do not overproduce content, take reference from shorter policies.";
  } else if (tpl === "comprehensive") {
    templateContext = "The user has selected a 'Comprehensive ESG' template. Your generated content should be detailed and in-depth, suitable for a comprehensive ESG report. Do not underproduce content, take reference from the more exhaustive policies.";
  } else {
    templateContext = "The user has selected a 'Standard ISO 14001' template. Your generated content should have a traditional length, taking reference from standard-length policies.";
  }

  const activeArea = ctx.areaName
    || (ctx.type === "qualitative" ? p.focusAreas[ctx.areaIndex ?? 0] : undefined)
    || (ctx.type === "quantitative" ? p.quantitative[ctx.areaIndex ?? 0]?.area : undefined);
  const templateReferences = buildTemplateContext({
    policyType: p.policyType,
    requestType: ctx.type,
    areaName: activeArea,
  });
  // An edit changes what is already written, so the "only new points" and quantity rules below do not apply.
  const current = ctx.edit ? editSourceText(ctx.existingContent) : "";
  const currentRows = ctx.edit && Array.isArray(ctx.existingContent) ? ctx.existingContent as SentRow[] : [];
  // The imported policy guides new writing. It is withheld from a real edit: the text being edited
  // may itself have been loaded from that document, and "preserve the source" would echo it back.
  const realEdit = ctx.edit && (current || currentRows.length) ? ctx.edit : undefined;
  // A custom instruction on text that is not there yet is a directive for writing it.
  const directive = realEdit ? undefined : ctx.customPrompt || ctx.edit?.instruction;
  const directed = Boolean(directive || (realEdit?.action === "custom" && realEdit.instruction));
  const importedReference = buildImportedPolicyContext(ctx.referencePolicy, ctx.type, realEdit, directed);
  const co = p.company;
  const classificationContext = getCompanyClassificationContext(co);
  const SYSTEM = directed ? SYSTEM_DIRECTED : SYSTEM_BASE;
  const CONTEXT = `${directed ? `${DIRECTIVE_CONTEXT_NOTE}\n\n` : ""}COMPANY CLASSIFICATION CONTEXT: ${classificationContext || "Not provided"}. Treat these labels as factual company context and use the most specific supplied level when adapting content.\n\n${importedReference ? `${importedReference}\n\n` : ""}SECONDARY TEMPLATE CONTEXT: ${templateContext}\n\n${templateReferences}`;
  const stds = p.standards.join(", ") || profile.standards.join(", ");
  const industry = co.industryDetail || co.subCategory || co.industry || "manufacturing";
  const company = co.name || "a manufacturing company";
  const reportingPeriod = co.reportingPeriod || "FY";
  const quantitativeYears = getQuantitativeYearOptions(reportingPeriod);
  const quantitativeRules = `Use ${reportingPeriod === "FY" ? "fiscal-year labels in the format FY YYYY-YY" : "calendar years"}. reportingFrequency must be either "${REPORTING_FREQUENCY}" or "${TARGET_PERIOD}". For "${REPORTING_FREQUENCY}", baseline and deadline must be empty and the target must explicitly describe an ongoing annual activity. For "${TARGET_PERIOD}", baseline must be one of ${quantitativeYears.baseline.join(", ")} and deadline must be one of ${quantitativeYears.deadline.join(", ")}. Every target must contain a measurable percentage or numeric value; physical units, counts, rates, thresholds, and zero values are valid. Do not rely on baseline or deadline years as the measurement. Mention baseline and achievement timing naturally in the same main target sentence. Use "${TARGET_PERIOD}" unless the target is explicitly an annual activity. Keep exactly one complete measurable target sentence per item; do not add related subtopics or extra supporting points.`;
  const targetShape = '{"target": "one complete measurable target sentence", "baseline": "...", "deadline": "...", "reportingFrequency": "Target period"}';
  const reviewerDesignations = (p.company.reviewerDesignations || []).map((designation) => designation.trim()).filter(Boolean);

  const existingStr =
    ctx.existingContent &&
    (Array.isArray(ctx.existingContent)
      ? ctx.existingContent.length > 0
      : Boolean(ctx.existingContent))
      ? `\n\nEXISTING CONTENT ALREADY WRITTEN IN THIS SECTION:\n${JSON.stringify(
          ctx.existingContent
        )}\nCRITICAL INSTRUCTION: Do NOT duplicate or rewrite any of the points listed above. Generate ONLY NEW, distinct points that complement the existing ones.`
      : "";

  // The directive opens the request and its rules close it, around the section's own task.
  const lead = directive ? directiveLead(directive) : "";
  const rules = (options?: Parameters<typeof directiveRules>[0]) => directive ? `\n\n${directiveRules(options)}` : "";
  const reqCount = parseRequestedCount(directive);
  /** How many items a list gets: what the user asked for, or else the usual number. */
  const quantity = (usual: string, items: string) => {
    if (!directive) return `If no count is specified in the user directive, generate ${usual} ${items}.`;
    if (reqCount) return `CRITICAL QUANTITY REQUIREMENT: Generate EXACTLY ${reqCount} new unique item(s). Do NOT output more than ${reqCount} item(s).`;
    return `Write exactly as many ${items} as the user directive asks for, no more and no fewer. If it does not say how many, write up to ${usual}, every one of them on what the directive asks for.`;
  };

  if (ctx.type === "qualitative" || ctx.type === "quantitative") {
    const topic = { kind: ctx.type, policyType: p.policyType, area: activeArea || "this topic", subject: `a ${profile.label} of ${company}`, quantitativeRules, targetShape };
    if (ctx.edit && currentRows.length) {
      return { system: SYSTEM, context: CONTEXT, user: rowEditPrompt({ ...topic, edit: ctx.edit, rows: currentRows }) };
    }
    if (ctx.single) {
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: oneRowPrompt({ ...topic, others: Array.isArray(ctx.existingContent) ? ctx.existingContent : [], instruction: directive, settings: ctx.rowSettings }),
      };
    }
  }

  if (ctx.edit && current) {
    if (ctx.type === "custom-block") {
      const format = parseBlockFormat(ctx.blockFormat);
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `Edit one block of the custom section "${ctx.areaName || "Untitled"}" in a ${profile.label} of ${company}. ${blockFormatNote(format)}\n\n${editPromptBody(ctx.edit, format === "paragraph" ? "section text" : "list", current)}\nReturn JSON: {"text": "..."}`,
      };
    }
    if (isEditableTextType(ctx.type)) {
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `Edit the ${textSectionName(ctx.type)} section of a ${profile.label} of ${company}.\n\n${editPromptBody(ctx.edit, "section text", current)}${ctx.type === "review" ? `\n${REVIEW_EDIT_RULE}` : ""}\nReturn JSON: {"text": "..."}`,
      };
    }
  }

  switch (ctx.type) {
    case "preface":
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}Write a Preface for a ${profile.label} of ${company} in ${industry}, aligned with ${stds}.${existingStr}${rules()}\nReturn JSON: {"text": "..."}`,
      };
    case "declaration":
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}Write a Policy Declaration for a ${profile.label} of ${company}.${existingStr}${rules()}\nReturn JSON: {"text": "..."}`,
      };
    case "scope":
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}Write a Scope section for a ${profile.label} of ${company} operating at ${co.site || "its covered sites"}.${existingStr}${rules()}\nReturn JSON: {"text": "..."}`,
      };
    case "qualitative": {
      const area = p.focusAreas[ctx.areaIndex ?? 0] || "this focus area";
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}Write qualitative objectives for "${area}" in a ${profile.label} of ${company}.${qualitativeToneRule()}${focusTopicGuidance(p.policyType, area, "qualitative")}${existingStr}${rules({ area })}\n${quantity("3", "new objectives")} Return JSON: {"objectives": ["...", "..."]}`,
      };
    }
    case "quantitative": {
      const area = p.quantitative[ctx.areaIndex ?? 0]?.area || "this area";
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}Write quantitative targets for "${area}" in a ${profile.label} of ${company}. ${quantitativeRules}${focusTopicGuidance(p.policyType, area, "quantitative")}${existingStr}${rules({ area, fixed: QUANTITATIVE_FIXED })}\n${quantity("3", "new targets")} Return JSON: {"targets": [${targetShape}]}`,
      };
    }
    case "quantitative-topic": {
      const area = ctx.areaName || "this area";
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}Write ${directive ? "" : "3 "}quantitative targets for the user-defined topic "${area}" in a ${profile.label} of ${company}. ${quantitativeRules}${focusTopicGuidance(p.policyType, area, "quantitative")}${rules({ area, fixed: QUANTITATIVE_FIXED })}${directive ? `\n${quantity("3", "new targets")}` : ""}\nReturn JSON: {"targets": [${targetShape}]}`,
      };
    }
    case "sdg": {
      const sdgRule = sdgPromptRule(p.policyType);
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}For a ${profile.label} of ${company} in ${industry}, which UN SDG numbers are relevant?${sdgRule.rule}${existingStr}${rules({ fixed: sdgRule.rule ? "the goals that may be suggested" : undefined })}${reqCount ? `\n${quantity("", "goals")}` : ""}\nReturn JSON: {"sdgs": ${sdgRule.example}}`,
      };
    }
    case "responsibilities":
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}Write responsibilities for a ${profile.label} of ${company}.${existingStr}${rules()}\n${quantity("5-6", "responsibilities")} Return JSON: {"responsibilities": [{"role": "...", "duty": "..."}]}`,
      };
    case "monitoring":
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}Write a Monitoring, Reporting & Transparency section for a ${profile.label} of ${company}.${existingStr}${rules()}\nReturn JSON: {"text": "..."}`,
      };
    case "review":
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}${reviewPromptInstruction(`a ${profile.label} of ${company}`, reviewerDesignations)}${existingStr}${rules()}\nReturn JSON: {"text": "..."}`,
      };
    case "definitions":
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}Write a Definitions section for a ${profile.label} of ${company}: define the key terms and the methodology the policy relies on, one term per line in the form "Term: meaning".${existingStr}${rules()}\nReturn JSON: {"text": "..."}`,
      };
    case "custom-block": {
      const format = parseBlockFormat(ctx.blockFormat);
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}Write content for one block of the custom section "${ctx.areaName || "Untitled"}" in a ${profile.label} of ${company}. ${blockFormatNote(format)}${existingStr}${rules({ fixed: "the block format" })}\nReturn JSON: {"text": "..."}`,
      };
    }
    case "all":
    default:
      return {
        system: SYSTEM,
        context: CONTEXT,
        user: `${lead}Write a 2-sentence summary for a ${profile.label} of ${company}.${existingStr}${rules()}\nReturn JSON: {"text": "..."}`,
      };
  }
}
