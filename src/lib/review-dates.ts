import { resolveRevisionHistory } from "./revision-history";
import type { Policy } from "./types";

/**
 * Review dates in the policy's review section. The company's last and next review dates are the
 * source of truth; AI and hand-typed text may carry "Last/Next Review Date" lines of their own.
 */

const PLACEHOLDER_WORDS = /^[[(<{]?\s*(?:to be (?:confirmed|determined|decided|announced|set)|yet to be (?:confirmed|decided|determined|set)|tbc|tbd|tba|n\/?a|not (?:yet )?(?:set|decided|confirmed|specified|available)|pending|date|enter date|insert date|dd[-/.]mm[-/.]yyyy)\s*[\])>}]?$/i;

/** An empty value, a dash or blank line, or words such as [To be confirmed], TBC, TBD. */
export function isPlaceholderDateValue(value: string): boolean {
  const bare = value.replace(/[*_]/g, "").trim();
  if (!bare || /^[-\u2013\u2014.\s]+$/.test(bare)) return true;
  // "[insert the review date]" stands in for a date; "(annually, by the Board)" is the author's text.
  return PLACEHOLDER_WORDS.test(bare)
    || (/^[[<{][^\d[\]<>{}]{0,60}[\]>}]$/.test(bare) && /\b(?:date|insert|enter|confirm(?:ed)?|determined|decided|tb[acd]|pending)\b/i.test(bare));
}

/** YYYY-MM-DD as DD-MM-YYYY; anything else (a hand-typed date) is shown as typed. */
export function formatReviewDate(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  return iso ? `${iso[3]}-${iso[2]}-${iso[1]}` : trimmed;
}

const REVIEW_LABELS = "(?:date[ \\t]+of[ \\t]+(?:the[ \\t]+)?(last|next)[ \\t]+review|(?:(last|next)[ \\t]+)?(?:(?:scheduled|planned)[ \\t]+)?review(?:ed)?(?:[ \\t]+(?:date|due|on))?)";
// A label, a colon or dash, then the value; list markers and **bold** around either are allowed.
const REVIEW_DATE_LINE = new RegExp(`^[ \\t]*(?:[-*\u2022][ \\t]+)?(?:\\*\\*|__)?[ \\t]*${REVIEW_LABELS}[ \\t]*(?:\\*\\*|__)?[ \\t]*[:\uff1a\u2013\u2014-][ \\t]*(.*)$`, "i");

function reviewDateLine(line: string): { kind: "last" | "next" | null; value: string } | null {
  // Runs of spaces are collapsed first: the pattern's optional gaps would otherwise backtrack over them.
  const match = REVIEW_DATE_LINE.exec(line.replace(/\s+/g, " ").trim());
  if (!match) return null;
  const kind = (match[1] ?? match[2])?.toLowerCase();
  return { kind: kind === "last" || kind === "next" ? kind : null, value: match[3].replace(/^(?:\*\*|__)|(?:\*\*|__)$/g, "").trim() };
}

const DATE_WORDS = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|(?:mon|tues|wednes|thurs|fri|satur|sun)day|q[1-4]|fy|of)\b/gi;

/** True for "12 January 2027", "01-02-2027" or "Q1 2027"; false once the value says anything more. */
function isDateValue(value: string): boolean {
  return /\d/.test(value) && !/[a-z]/i.test(value.replace(/(\d)(?:st|nd|rd|th)\b/gi, "$1").replace(DATE_WORDS, ""));
}

const INLINE_PLACEHOLDER = /[[(<{]\s*(?:to be (?:confirmed|determined|decided|announced|set)|yet to be (?:confirmed|decided|determined|set)|tbc|tbd|tba|(?:enter |insert )?(?:next |last )?(?:review )?date|dd[-/.]mm[-/.]yyyy)\s*[\])>}]/i;
const REVIEW_TIMING = /\b(?:last|next|scheduled|due)\b[^.]*\breview|\breview(?:ed)?\b[^.]*\b(?:last|next|scheduled|due|date|on)\b/i;

const CLAUSE_BREAK = /([,;]\s*(?:(?:and|but|while)\s+)?|\s+and\s+(?=(?:the\s+|its\s+)?(?:next|last)\b))/i;

/** Drops the clause that gives a review date as "[To be confirmed]", and what only makes sense with it. */
function stripPlaceholderClauses(sentence: string): string {
  const [, body, end] = /^([\s\S]*?)([.!?]*)$/.exec(sentence)!;
  const pieces = body.split(CLAUSE_BREAK);
  let result = "";
  let started = false;
  for (let index = 0; index < pieces.length; index += 2) {
    const clause = pieces[index];
    const separator = index ? pieces[index - 1] : "";
    if (INLINE_PLACEHOLDER.test(clause) && REVIEW_TIMING.test(clause)) continue;
    if (started) result += separator + clause;
    // With the opening clause gone, only a clause that stands on its own can start the sentence.
    else if (!index || /;|\b(?:and|but|while)\b/i.test(separator)) {
      result = index ? clause.charAt(0).toUpperCase() + clause.slice(1) : clause;
      started = true;
    }
  }
  return result.trim() ? result.trimEnd() + end : "";
}

function stripInlinePlaceholder(line: string): string {
  if (!INLINE_PLACEHOLDER.test(line)) return line;
  return line.split(/(?<=[.!?])\s+/)
    .map((sentence) => INLINE_PLACEHOLDER.test(sentence) ? stripPlaceholderClauses(sentence) : sentence)
    .filter(Boolean).join(" ");
}

function withoutPlaceholders(text: string): string[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const date = reviewDateLine(line);
    if (date && isPlaceholderDateValue(date.value)) return [];
    const stripped = stripInlinePlaceholder(line);
    return stripped || !line.trim() ? [stripped] : [];
  });
}

/** Removes review dates that are only placeholders, and nothing else. */
export function stripPlaceholderReviewDateLines(text: string): string {
  if (!text) return text;
  return withoutPlaceholders(text).join("\n").trim();
}

/**
 * The review section's text as documents print it: placeholder date lines and lines for a date that is
 * set are dropped, then the set dates follow as "Last Review Date: DD-MM-YYYY". A real date typed into the
 * text stays while its field is empty. Empty text stays empty, so the section stays hidden.
 */
export function reviewMechanismText(policy: Pick<Policy, "reviewMechanism" | "company">): string {
  const lastSet = Boolean(policy.company.lastReviewDate?.trim());
  const nextSet = Boolean(policy.company.reviewDate?.trim());
  const text = (policy.reviewMechanism || "").trim();
  if (!text) return "";
  const body = withoutPlaceholders(text).filter((line) => {
    const date = reviewDateLine(line);
    // Only a line that is nothing but a date is replaced; "Next review: the Board reviews this annually" stays.
    if (!date?.kind || !isDateValue(date.value)) return true;
    return !(date.kind === "last" ? lastSet : nextSet);
  }).join("\n").trim();
  const dates = [
    lastSet ? `Last Review Date: ${formatReviewDate(policy.company.lastReviewDate)}` : "",
    nextSet ? `Next Review Date: ${formatReviewDate(policy.company.reviewDate)}` : "",
  ].filter(Boolean);
  return [body, ...dates].filter(Boolean).join("\n");
}

/** The review-date fields of the builder, shared by the Document Header and the Review panel. */
export function reviewDateErrors(company: Pick<Policy["company"], "effectiveDate" | "lastReviewDate" | "reviewDate">) {
  const before = (date?: string) => company.effectiveDate && date && date < company.effectiveDate
    ? "Cannot precede effective date"
    : undefined;
  return { last: before(company.lastReviewDate), next: before(company.reviewDate) };
}

/** Last review date: also moves the scheduled revision entries. */
export function withLastReviewDate(policy: Policy, date: string): Partial<Policy> {
  return {
    company: { ...policy.company, lastReviewDate: date },
    revisionHistory: resolveRevisionHistory(policy.revisionHistory, policy.company.effectiveDate, date, policy.company.reviewFrequency),
  };
}

export function withNextReviewDate(policy: Policy, date: string): Partial<Policy> {
  return { company: { ...policy.company, reviewDate: date } };
}
