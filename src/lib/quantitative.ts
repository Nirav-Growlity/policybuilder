import type { Policy, QuantitativeArea, QuantitativeTarget } from "./types";

export const REPORTING_FREQUENCY = "Annually" as const;
export const TARGET_PERIOD = "Target period" as const;

const PERCENTAGE_SIGNALS = /\b(?:reduce|decrease|increase|improve|achieve|maintain|ensure|cover(?:age)?|divert(?:ed)?|source|adopt|engage|participat(?:e|ion)|compliance|renewab|recycl|reuse|train(?:ing)?|workforce|supplier|spend|certif)\b/i;
const UNIT_SIGNALS = /\b(?:kg|tonnes?|tco2e|co2e|kwh|mwh|lit(?:re|er)s?|hours?|days?|sites?|facilit(?:y|ies)|initiatives?|audits?|incidents?|units?|per\s+(?:employee|unit|tonne|site|product)|rate|intensity|count|number|zero|no\s+exceedance)\b/i;
const NUMERIC_MEASURE = /(?:\b\d+(?:\.\d+)?\b|\bzero\b)/i;
const TIMING_YEAR = /\b(?:FY\s+)?(?:19|20)\d{2}(?:[-\u2010-\u2014/]\d{2,4})?\b/gi;

export function normalizeQuantitativeSubtopics(value?: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item).trim()).filter(Boolean);
}

export type QuantitativeTargetGroup = { area: string; targets: QuantitativeTarget[] };

export function groupQuantitativeTargets(areas: QuantitativeArea[]): QuantitativeTargetGroup[] {
  const groups = new Map<string, QuantitativeTargetGroup>();
  for (const area of areas) {
    const targets = area.targets.filter((target) => target.target.trim());
    if (!targets.length) continue;
    const existing = groups.get(area.area);
    if (existing) existing.targets.push(...targets);
    else groups.set(area.area, { area: area.area, targets: [...targets] });
  }
  return [...groups.values()];
}

export function targetRequiresPercentage(target: string): boolean {
  const text = target.trim();
  return Boolean(text && PERCENTAGE_SIGNALS.test(text) && !UNIT_SIGNALS.test(text));
}

export function targetHasNumericMeasure(target: string): boolean {
  const withoutTimingYears = target.replace(TIMING_YEAR, " ");
  return NUMERIC_MEASURE.test(withoutTimingYears);
}

export function validateQuantitativeTarget(target: Partial<QuantitativeTarget>): string[] {
  const issues: string[] = [];
  const text = (target.target || "").trim();
  if (text && !targetHasNumericMeasure(text)) {
    issues.push("Add a percentage (%) or numeric value so this target can be measured.");
  }
  if (text && target.reportingFrequency !== REPORTING_FREQUENCY && (!target.baseline || !target.deadline)) {
    issues.push("Specify both a baseline year and an achievement year.");
  }
  return issues;
}

type YearRole = "baseline" | "deadline" | "unknown";

type YearMention = {
  start: number;
  end: number;
  /** Start year: 2026 for "FY 2026-27". */
  year: number;
  role: YearRole;
  /** Text before the mention, within its sentence. */
  lead: string;
  prefix: string;
  /** Separator and end year as written, when the mention is a range. */
  range?: { separator: string; fullEnd: boolean };
};

// A bare year or range, optionally with an FY prefix. Digits glued to other numbers ("2,000", "3.2030") are not years.
// \u2010-\u2014 are the hyphens and dashes, including the non-breaking hyphen the starter targets use.
const YEAR_MENTION = /(?:(?<![\w.,$£€₹/\u2010-\u2014-])|(?<=\b(?:end|mid|early|late)[-\u2010-\u2014])|(?<=\b\d{1,2}[/.-]\d{1,2}[/.-]))([FC]Y\s?)?((?:19|20)\d{2})(?:(\s?[-\u2010-\u2014/]\s?)((?:19|20)\d{2}|\d{2}))?(?![\w%]|[.,]\d)/gi;
const PERIOD_LEAD = /(?:(?:\d{1,2}(?:st|nd|rd|th)?\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?:\s+\d{1,2}(?:st|nd|rd|th)?)?|q[1-4]|h[12]),?\s+(?:of\s+)?$|\b\d{1,2}[/.-]\d{1,2}[/.-]$|\b(?:end|mid|early|late)[-\u2010-\u2014]$/i;
const BARE_YEAR_LEAD = /(?:\b|(?=%))(?:by|before|until|till|through|throughout|within|to|from|since|versus|vs\.?|than|against|in|of|during|year|baseline|target|using|end\s+of|%\s+(?:below|above|under|over|on))\s+(?:(?:the|a|an|our|its|their)\s+)?(?:(?:fiscal|financial|calendar)\s+)?(?:year\s+)?$/i;
// A bare 4-digit number followed by a noun ("2000 kWh", "2000 employees") is a quantity, not a year.
const BARE_YEAR_TRAIL = /^\s*(?:$|[,.;:)\]]|(?:and|or|baseline|levels?|base|onwards?|with|for|to|as|from|compared|relative|against|versus|while|but|when|if|which|that|through|until|by)\b)/i;
// "from 2000 to 1500 kL", "from 2500 to 2000 by 2030": the figures being changed, not years.
const QUANTITY_AFTER_TO = /^\s*to\s+(?:[$£€₹]\s?)?(?:zero\b|nil\b|(?!(?:19|20)\d{2}(?![\d.,]*\d))\d)/i;
const BARE_PAIR = /\bfrom\s+(?:the\s+)?(\d{4})\s+to\s+(\d{4})(?!\d|\s?[-\u2010-\u2014/]\s?\d)/gi;
const BASELINE_TRAIL = /^\s*(?:as\s+(?:(?:the|a|our)\s+)?)?(?:baseline|levels?|(?:base|reference)[\s-]year)\b/i;
const DEADLINE_TRAIL = /^\s*(?:(?:is|was|set|established|chosen)\s+)*as\s+(?:the|a|our)\s+target\s+year\b/i;
// Words that make the number before them an amount even when it could be a year.
const UNIT_TRAIL = /^\s*(?:(?:k|m|g|t)?(?:g|l|wh|w|j|m)\b|m[23³²]|mt\b|(?:metric\s+)?tonnes?\b|tons?\b|t?co2e?\b|(?:kilo|mega)?lit(?:re|er)s?\b|(?:kilo)?grams?\b|gallons?\b|barrels?\b|cubic\b|square\b|sq\b|units?\b|pieces?\b|pcs\b|items?\b|boxes\b|bags?\b|bottles?\b|sheets?\b|reams?\b|(?:(?:man|person|staff|labou?r|working|training|volunteer)[\s-]?)?(?:hours?|hrs|days?)\b|km\b|kilomet(?:re|er)s?\b|miles?\b|trips?\b|vehicles?\b|employees\b|workers\b|people\b|persons\b|women\b|staff\b|suppliers\b|customers\b|farmers\b|households\b|beneficiaries\b|sites\b|audits\b|trees\b|saplings\b|incidents\b|(?:million|billion|thousand|lakhs?|crores?)\b|(?:inr|usd|eur|gbp|rs)\b)/i;
// After these a four-digit number is a year whatever follows it, unless that is a unit: "by 2030 across all sites".
const YEAR_ONLY_LEAD = /\b(?:by(?:\s+the\s+end\s+of)?|before|until|till|since|compared\s+(?:to|with|against)|comparison\s+(?:to|with)|relative\s+to|versus|vs\.?|against)\s+(?:the\s+)?(?:year\s+)?$/i;
// "compared to the baseline year (2022)", "baseline year 2024 at 0 programmes".
const NAMED_BASELINE_LEAD = /\b(?:baseline|base|reference)(?:\s+year)?(?:\s+(?:of|is|was)\s+|\s*[:=]\s*|\s+|\s*(?=\())\(?\s*$/i;
// "starting from 2025", "beginning in FY 2026-27": when an activity starts, not what it is measured from.
const START_LEAD = /\b(?:start(?:s|ed|ing)?|begin(?:s|ning)?|began|commenc(?:e|es|ed|ing)|effective)\s+(?:(?:from|in|since)\s+)?(?:the\s+)?(?:(?:fiscal|financial|calendar)\s+)?(?:year\s+)?$/i;
const SPAN_TRAIL = /^\s*(?:through|until|till)\b/i;
const IN_LEAD = /\bin\s+(?:the\s+)?(?:(?:fiscal|financial|calendar)\s+)?(?:year\s+)?$/i;
const SENTENCE_START_LEAD = /^\s*(?:by|before|since)\s+$/i;
// "Environment Protection Act of 1986", "E-Waste Rules, 2022": part of a name.
const LAW_LEAD = /\b(?:Act|Rules?|Code|Regulations?|Law|Bill|Order|Directive|Convention|Ordinance|Standards?)(?:\s*\([^)]*\))?,?\s+(?:of\s+)?$/;
const OPEN_ENDED_TRAIL = /^\s*(?:onwards?|and\s+(?:beyond|after))\b/i;
const BASELINE_LEADS = [
  /\b(?:baseline|base)(?:\s+year)?(?:\s*(?:in|of|at|is|was|:|=))?\s*(?:the\s+)?(?:year\s+)?$/i,
  /\b(?:compared\s+(?:to|with|against)|comparison\s+(?:to|with)|relative\s+to|versus|vs\.?|against|since|than|below|above|under)\s+(?:(?:the|a|our|its|their)\s+)?(?:(?:fiscal|financial|calendar)\s+)?(?:year\s+)?$/i,
  // "20% over FY 2019-20"; without a figure, "over FY 2026-27" means during it.
  /(?:%|\bper\s?cent|\b(?:reduction|decrease|increase|improvement|growth|saving))\s+(?:over|on)\s+(?:(?:the|a|our|its|their)\s+)?(?:(?:fiscal|financial|calendar)\s+)?(?:year\s+)?$/i,
  /\bfrom\s+(?:the\s+|a\s+|an\s+)?(?:year\s+)?$/i,
  // "from 5% in FY 2026-27": the figure being raised or cut, measured in the baseline year.
  /\b(?:from|compared\s+(?:to|with)|relative\s+to|versus|against)\s+(?:(?!\b(?:to|by|until|through|before|from|FY)\b|\b(?:19|20)\d{2}\b)(?:[^,;.]|[.,](?=\d)))*?\b(?:in|of|at)\s+(?:the\s+)?(?:year\s+)?$/i,
];
const DEADLINE_LEAD = /\b(?:by(?:\s+the\s+end\s+of)?|before|until|till|through|throughout|within|no\s+later\s+than|(?:the\s+)?end\s+of)\s+(?:the\s+)?(?:(?:fiscal|financial|calendar)\s+)?(?:year\s+)?$/i;
const TARGET_LEAD = /(?<!\binterim\s+)\btarget(?:\s+year)?(?:\s*(?:of|is|:|=))?\s*$/i;
// "no later than 2030" is a deadline, although "than" alone introduces a comparison.
const NO_LATER_LEAD = /\b(?:no|not)\s+later\s+than\s+(?:the\s+)?(?:end\s+of\s+)?(?:(?:fiscal|financial|calendar)\s+)?(?:year\s+)?$/i;
// "zero fatalities since 2015": usually a fact, so it only moves when it is the year that was selected.
const SINCE_LEAD = /\bsince\s+(?:the\s+)?(?:year\s+)?$/i;
// "more than 2000" is an amount unless a percentage is being compared: "20% less than 2022".
const AMOUNT_LEAD = /^(?!.*(?:%|per\s?cent)).*\b(?:more|fewer|greater|less|higher|lower|later)\s+than\s+$/i;
const TO_LEAD = /\bto\s+(?:the\s+)?(?:year\s+)?$/i;

function classifyYear(lead: string, trail: string): YearRole {
  if (OPEN_ENDED_TRAIL.test(trail) || START_LEAD.test(lead)) return "unknown";
  // "each year from 2026 through 2030"
  if (SPAN_TRAIL.test(trail) && /\bfrom\s+(?:the\s+)?(?:year\s+)?$/i.test(lead)) return "unknown";
  if (NO_LATER_LEAD.test(lead)) return "deadline";
  if (BASELINE_TRAIL.test(trail) || NAMED_BASELINE_LEAD.test(lead) || BASELINE_LEADS.some((pattern) => pattern.test(lead))) return "baseline";
  if (DEADLINE_LEAD.test(lead) || TARGET_LEAD.test(lead) || DEADLINE_TRAIL.test(trail)) return "deadline";
  // "from FY 2024-25 to FY 2030-31". "compared to" already matched above.
  if (TO_LEAD.test(lead) && /\bfrom\b/i.test(lead)) return "deadline";
  return "unknown";
}

/** Positions of four-digit figures in "from A to B" that are quantities rather than a span of years. */
function quantityPairPositions(text: string): Set<number> {
  const positions = new Set<number>();
  for (const match of text.matchAll(BARE_PAIR)) {
    const [whole, first, second] = match;
    const end = (match.index ?? 0) + whole.length;
    const trail = text.slice(end);
    const isYear = (value: string) => /^(?:19|20)/.test(value);
    // Years run forwards, are not followed by a unit, and leave no separate "by <year>" to come.
    if (isYear(first) && isYear(second) && Number(first) < Number(second) && BARE_YEAR_TRAIL.test(trail) && !/^\s*by\b/i.test(trail)) continue;
    positions.add((match.index ?? 0) + whole.indexOf(first)).add(end - second.length);
  }
  return positions;
}

/** Whether a number with no FY and no range reads as a year here. `selected` are the row's own years. */
function isBareYear(year: number, lead: string, trail: string, selected: readonly (number | null)[]): boolean {
  if (LAW_LEAD.test(lead)) return false;
  if (BASELINE_TRAIL.test(trail) || DEADLINE_TRAIL.test(trail)) return true;
  if (NAMED_BASELINE_LEAD.test(lead)) return !UNIT_TRAIL.test(trail);
  if (!BARE_YEAR_LEAD.test(lead)) return false;
  if (NO_LATER_LEAD.test(lead)) return !UNIT_TRAIL.test(trail);
  if (AMOUNT_LEAD.test(lead) && !selected.includes(year)) return false;
  // "from 30% in 2022 to 70%" names a year; "from 2000 to 1500 kL" does not.
  if (/\bfrom\s+(?:the\s+)?$/i.test(lead) && QUANTITY_AFTER_TO.test(trail)) return false;
  if (BARE_YEAR_TRAIL.test(trail) || SENTENCE_START_LEAD.test(lead)) return true;
  if (UNIT_TRAIL.test(trail)) return false;
  if (YEAR_ONLY_LEAD.test(lead)) return year >= 2010 || selected.includes(year);
  return selected.includes(year) && !TO_LEAD.test(lead);
}

function findYearMentions(text: string, selected: readonly (number | null)[] = []): YearMention[] {
  const quantities = quantityPairPositions(text);
  const mentions: YearMention[] = [];
  for (const match of text.matchAll(YEAR_MENTION)) {
    const [whole, prefix = "", startDigits, separator, endDigits] = match;
    const year = Number(startDigits);
    if (endDigits) {
      const consecutive = endDigits.length === 2 ? Number(endDigits) === (year + 1) % 100 : Number(endDigits) === year + 1;
      if (!consecutive) continue;
    }
    const index = match.index ?? 0;
    const before = text.slice(0, index);
    // A month or quarter is dropped so "by March 2030" reads like "by 2030".
    const lead = before.slice(Math.max(before.lastIndexOf(". "), before.lastIndexOf("\n")) + 1).replace(PERIOD_LEAD, "");
    const trail = text.slice(index + whole.length);
    if (!prefix && !endDigits && (quantities.has(index) || !isBareYear(year, lead, trail, selected))) continue;
    mentions.push({
      start: index,
      end: index + whole.length,
      year,
      role: classifyYear(lead, trail),
      lead,
      prefix,
      ...(endDigits ? { range: { separator, fullEnd: endDigits.length === 4 } } : {}),
    });
  }
  return mentions;
}

/** Start year of a dropdown value or year written in a target: "FY 2026-27" and "2026" both give 2026. */
function parseYearValue(value?: string): number | null {
  const match = /^\s*(?:by\s+)?(?:year\s+)?(?:FY\s?)?((?:19|20)\d{2})(?:\s?[-\u2010-\u2014/]\s?(\d{2}|(?:19|20)\d{2}))?\s*$/i.exec(value || "");
  if (!match) return null;
  const year = Number(match[1]);
  const end = match[2];
  if (end && !(end.length === 2 ? Number(end) === (year + 1) % 100 : Number(end) === year + 1)) return null;
  return year;
}

const isFiscalValue = (value: string | undefined) => /FY|\d{4}\s?[-\u2010-\u2014/]/i.test(value || "");

/**
 * How far a written year sits from the selected one while still naming the same period: 0 for its start year,
 * 1 for "by 2030" beside FY 2029-30, which ends in 2030. Null when it names another period.
 */
function yearOffset(mention: YearMention, selectedValue: string | undefined): 0 | 1 | null {
  const selected = parseYearValue(selectedValue);
  if (selected === null) return null;
  if (mention.year === selected) return 0;
  return isFiscalValue(selectedValue) && !mention.range && mention.role !== "baseline" && mention.year === selected + 1 ? 1 : null;
}

function writeYear(mention: YearMention, year: number): string {
  if (!mention.range) return `${mention.prefix}${year}`;
  const end = mention.range.fullEnd ? String(year + 1) : String((year + 1) % 100).padStart(2, "0");
  return `${mention.prefix}${year}${mention.range.separator}${end}`;
}

/** The written years a dropdown controls, whatever they currently say. */
function controlledMentions(mentions: YearMention[], field: "baseline" | "deadline", baselineValue: string | undefined): YearMention[] {
  const own = mentions.filter((mention) => mention.role === field && !SINCE_LEAD.test(mention.lead));
  if (own.length || field === "baseline") return own;
  // "Achieve 50% in FY 2030-31" has no other deadline. A past year after "in" is a fact: "zero incidents in 2024".
  const after = Math.max(parseYearValue(baselineValue) ?? 0, new Date().getFullYear() - 1);
  return mentions.filter((mention) => mention.role === "unknown" && mention.year > after && IN_LEAD.test(mention.lead) && !START_LEAD.test(mention.lead));
}

/**
 * Moves the baseline or deadline year written in a target description to a newly selected year,
 * keeping the text's own style (FY prefix, dash, two- or four-digit end). `baselineValue` is the row's
 * baseline; with it, "in FY 2030-31" can be recognised as the deadline.
 */
export function syncTargetYear(text: string, field: "baseline" | "deadline", previousValue: string | undefined, nextValue: string | undefined, baselineValue?: string): string {
  const next = parseYearValue(nextValue);
  if (next === null) return text;
  const previous = parseYearValue(previousValue);
  const mentions = findYearMentions(text, [previous, previous === null ? null : previous + 1]);
  const other = field === "baseline" ? "deadline" : "baseline";
  const candidates = mentions.filter((mention) => mention.role !== other);
  let offset: 0 | 1 = 0;
  let targets = candidates.filter((mention) => yearOffset(mention, previousValue) === 0);
  if (!targets.length && field === "deadline") {
    targets = candidates.filter((mention) => mention.role === "deadline" && yearOffset(mention, previousValue) === 1);
    if (targets.length) offset = 1;
  }
  if (!targets.length) {
    const pool = controlledMentions(mentions, field, baselineValue);
    const fallback = field === "deadline" ? pool.at(-1) : pool[0];
    targets = fallback ? [fallback] : [];
  }
  let result = text;
  for (const mention of [...targets].reverse()) {
    const year = next + (mention.range ? 0 : offset);
    if (mention.year === year) continue;
    // "FY 2029" can mean either of two years, so a changed one is written in full.
    const written = /FY/i.test(mention.prefix) && !mention.range && isFiscalValue(nextValue) ? `${mention.prefix}${next}-${String((next + 1) % 100).padStart(2, "0")}` : writeYear(mention, year);
    result = result.slice(0, mention.start) + written + result.slice(mention.end);
  }
  return result;
}

type DatedTarget = Pick<QuantitativeTarget, "target" | "baseline" | "deadline" | "reportingFrequency">;

/** Roles in which the description already names a year but not the selected one. */
export function getTargetYearMismatches(target: DatedTarget): { baseline: boolean; deadline: boolean } {
  if (target.reportingFrequency === REPORTING_FREQUENCY) return { baseline: false, deadline: false };
  const mentions = findYearMentions(target.target || "", [parseYearValue(target.baseline), parseYearValue(target.deadline)]);
  const mismatch = (field: "baseline" | "deadline") => {
    const written = controlledMentions(mentions, field, target.baseline);
    return parseYearValue(target[field]) !== null && written.length > 0 && !written.some((mention) => yearOffset(mention, target[field]) !== null);
  };
  return { baseline: mismatch("baseline"), deadline: mismatch("deadline") };
}

/**
 * Rewrites the description's baseline and deadline years to the selected ones. The dropdowns decide the years;
 * the description follows them. Text that names no year, or already agrees, comes back unchanged.
 */
export function alignTargetYears(target: DatedTarget): string {
  const mismatches = getTargetYearMismatches(target);
  let text = target.target;
  for (const field of ["baseline", "deadline"] as const) {
    if (!mismatches[field]) continue;
    const written = controlledMentions(findYearMentions(text, [parseYearValue(target.baseline), parseYearValue(target.deadline)]), field, target.baseline);
    const from = field === "deadline" ? written.at(-1) : written[0];
    text = syncTargetYear(text, field, from && String(from.year), target[field], target.baseline);
  }
  return text;
}

/** A row with a newly selected year, and its description moved to match. */
export function selectTargetYear<T extends DatedTarget>(target: T, field: "baseline" | "deadline", value: string): T {
  const next = { ...target, [field]: value, target: syncTargetYear(target.target, field, target[field], value, target.baseline) };
  return { ...next, target: alignTargetYears(next) };
}

export type YearSelection = { source: DatedTarget; written: string };

/**
 * selectTargetYear for a run of choices on one row. Each works from the description as it was before the first,
 * so picking 2027 and then 2030 again does not leave "30% by 2027 and 50% by 2030" reading 2030 twice.
 * `previous` is what the last call returned; it is ignored once the description has been edited.
 */
export function reselectTargetYear<T extends DatedTarget>(target: T, field: "baseline" | "deadline", value: string, previous?: YearSelection): { row: T; selection: YearSelection } {
  const source = previous && previous.written === target.target ? previous.source : target;
  const chosen = { baseline: target.baseline, deadline: target.deadline, [field]: value };
  const moved = selectTargetYear(selectTargetYear(source, "baseline", chosen.baseline), "deadline", chosen.deadline);
  return { row: { ...target, ...chosen, target: moved.target }, selection: { source, written: moved.target } };
}

export function formatQuantitativeTargetSentence(target: Pick<QuantitativeTarget, "target" | "baseline" | "deadline" | "reportingFrequency">): string {
  const text = target.target.trim();
  if (!text) return text;
  const sentence = text.replace(/[.!?]+\s*$/, "");
  if (target.reportingFrequency === REPORTING_FREQUENCY) {
    return /\b(?:reported\s+annually|annually|ongoing|each\s+year)\b/i.test(text)
      ? text
      : `${sentence}, reported annually.`;
  }
  const baseline = target.baseline || "baseline year not set";
  const achievement = target.deadline || "achievement year not set";
  // Never rewrite the user's text here: a year already written in a role counts, even if it differs from the selected one.
  const baselineYear = parseYearValue(target.baseline);
  const deadlineYear = parseYearValue(target.deadline);
  const mentions = findYearMentions(text, [baselineYear, deadlineYear]);
  // An unclassified year at or before the selected baseline is the text's own reference point, however it is phrased.
  const hasBaseline = mentions.some((mention) => mention.role === "baseline" || (mention.role === "unknown" && baselineYear !== null && mention.year <= baselineYear))
    || /\b(?:from\s+(?:a\s+)?baseline|baseline\s+year)\b/i.test(text);
  const hasAchievement = mentions.some((mention) => mention.role === "deadline" || (mention.role === "unknown" && (mention.year === deadlineYear || (IN_LEAD.test(mention.lead) && !START_LEAD.test(mention.lead)))));
  if (hasBaseline && hasAchievement) return text;
  if (!hasBaseline && !hasAchievement) return `${sentence}, by ${achievement}, measured from the ${baseline} baseline.`;
  if (!hasBaseline) return `${sentence}, measured from the ${baseline} baseline.`;
  return `${sentence}, with achievement by ${achievement}.`;
}

export function formatQuantitativeYear(year: number, reportingPeriod: "FY" | "CY" = "FY") {
  return reportingPeriod === "FY"
    ? `FY ${year}-${String(year + 1).slice(-2)}`
    : String(year);
}

export function getQuantitativeYearOptions(reportingPeriod: "FY" | "CY" = "FY", currentYear = new Date().getFullYear()) {
  return {
    baseline: Array.from({ length: currentYear - 2020 + 1 }, (_, i) => formatQuantitativeYear(2020 + i, reportingPeriod)),
    deadline: Array.from({ length: 2050 - currentYear }, (_, i) => formatQuantitativeYear(currentYear + 1 + i, reportingPeriod)),
  };
}

/** Dropdown options plus the row's own value when it falls outside the standard range (e.g. a deadline that is now this year). */
export function includeCurrentYear(options: string[], current?: string): string[] {
  if (!current || options.includes(current)) return options;
  const year = parseYearValue(current);
  if (year === null) return [current, ...options];
  const index = options.findIndex((option) => (parseYearValue(option) ?? Infinity) > year);
  return index === -1 ? [...options, current] : [...options.slice(0, index), current, ...options.slice(index)];
}

/** True once a streamed value is a whole year in the policy's reporting format, not a half-typed one. */
export function isCompleteQuantitativeYear(value: string, reportingPeriod: "FY" | "CY" = "FY"): boolean {
  const year = parseYearValue(value);
  return year !== null && value === formatQuantitativeYear(year, reportingPeriod);
}

// Keeps any well-formed year, converting FY <-> CY by start year; only empty or malformed values fall back.
export function normalizeYear(value: string | undefined, reportingPeriod: "FY" | "CY"): string | null {
  const year = parseYearValue(value);
  return year === null ? null : formatQuantitativeYear(year, reportingPeriod);
}

/**
 * A year for a row whose own value is missing or is a phrase such as "starting from year 2025": the year its
 * description names, else the one in that phrase. A default would contradict the description.
 */
function inferYear(value: string | undefined, text: string, field: "baseline" | "deadline", reportingPeriod: "FY" | "CY"): string | null {
  // "March 2031" falls in FY 2030-31.
  const endsFiscalYear = reportingPeriod === "FY" && /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?)\b/i.test(value || "") ? 1 : 0;
  const phrase = [...(value || "").matchAll(/(?<!\d)(?:19|20)\d{2}(?!\d|\s?[-\u2010-\u2014/]\s?\d)/g)].map((match) => Number(match[0]) - endsFiscalYear);
  const written = controlledMentions(findYearMentions(text), field, undefined).map((mention) => mention.year);
  const years = written.length ? written : phrase;
  const year = field === "deadline" ? years.at(-1) : years[0];
  return year === undefined ? null : formatQuantitativeYear(year, reportingPeriod);
}

export function normalizeQuantitativeTarget(
  target: Partial<QuantitativeTarget>,
  reportingPeriod: "FY" | "CY" = "FY"
): QuantitativeTarget {
  const years = getQuantitativeYearOptions(reportingPeriod);
  // Earlier versions assigned "Annually" to every target while retaining dates.
  // Treat those persisted rows as date-based targets so the new default is preserved.
  const isLegacyAnnualWithDates =
    target.reportingFrequency === REPORTING_FREQUENCY &&
    Boolean(target.baseline || target.deadline);
  const reportingFrequency = target.reportingFrequency === REPORTING_FREQUENCY && !isLegacyAnnualWithDates
    ? REPORTING_FREQUENCY
    : TARGET_PERIOD;
  return {
    target: target.target || "",
    baseline: reportingFrequency === REPORTING_FREQUENCY ? "" : (normalizeYear(target.baseline, reportingPeriod) ?? inferYear(target.baseline, target.target || "", "baseline", reportingPeriod) ?? years.baseline.at(-1)!),
    deadline: reportingFrequency === REPORTING_FREQUENCY ? "" : (normalizeYear(target.deadline, reportingPeriod) ?? inferYear(target.deadline, target.target || "", "deadline", reportingPeriod) ?? years.deadline[0]),
    reportingFrequency,
    ...(Array.isArray(target.subtopics) ? { subtopics: normalizeQuantitativeSubtopics(target.subtopics) } : {}),
  };
}

export function normalizePolicyQuantitative(policy: Policy): Policy {
  const reportingPeriod = policy.company.reportingPeriod || "FY";
  return {
    ...policy,
    quantitative: (policy.quantitative || []).map((area) => ({
      ...area,
      targets: (area.targets || []).map((target) => normalizeQuantitativeTarget(target, reportingPeriod)),
    })),
  };
}

export function syncQuantitativeAreas(
  quantitative: Policy["quantitative"],
  focusAreas: string[],
  reportingPeriod: "FY" | "CY" = "FY"
): Policy["quantitative"] {
  const areas = focusAreas.filter(Boolean);
  const focusAreaTargets = new Map(quantitative.map((area) => [area.area, area.targets]));
  const syncedFocusAreas = areas.map((area) => ({
    area,
    targets: (focusAreaTargets.get(area) || []).map((target) => normalizeQuantitativeTarget(target, reportingPeriod)),
  }));
  const customAreas = quantitative
    .filter((area) => !areas.includes(area.area))
    .map((area) => ({
      ...area,
      targets: area.targets.map((target) => normalizeQuantitativeTarget(target, reportingPeriod)),
    }));
  return [...syncedFocusAreas, ...customAreas];
}
