/**
 * How many items a custom prompt asks for. The answer is cut to this number, so a wrong one loses text, while a missed
 * one costs nothing: the AI reads the prompt too. It therefore counts only a plain request, such as "give me 3 targets
 * on water" or "Focus on solar. Only 3.", and nothing that is about more than one number of items.
 */

const WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const MOST = 20;

const NUMBER = `(?:\\d{1,2}|single|${WORDS.join("|")})`;
/** Not part of a longer number, a range or a percentage. */
const ALONE = `(?<![\\w.,%/–-])(${NUMBER})(?![\\w%/–-]|[.,]\\d)`;

/** "1. Focus on solar", "2) Name the suppliers". */
const LIST_MARKER = /^[ \t]*\d{1,2}[.)][ \t]+(?=\S)/gm;
/** Numbers that name something: "Scope 1 and 2", "SDG 7", "phase 2". */
const NAMED = /\b(?:scopes?|sdgs?|goals?|iso|phases?|tiers?|levels?|categor(?:y|ies)|class|sections?|clauses?|articles?|chapters?|annex|units?|plants?|sites?|lines?|types?|stages?|steps?|zones?|years?|fy|cy)\s+(?:no\.?\s*)?\d+(?:\s*(?:,|and|&|or|to|-|–|\/)\s*\d+)*/g;
/** "3 to 5", "two or three". */
const RANGE = new RegExp(`\\b${NUMBER}\\s*(?:to|or|and|-|–)\\s*${NUMBER}\\b`, "g");

/** The number is a minimum, holds for a part of the items, or is one of several. */
const UNCLEAR = /\b(?:at least|minimum|min|more than|or more|or so|each|every|per|both|some|several|few|another|others?|rest|remaining|also|plus)\b/;

const ITEMS = "(?:objectives?|targets?|goals?|sdgs?|kpis?|points?|items?|bullets?|rows?|entry|entries|statements?|commitments?|responsibility|responsibilities|roles?|metrics?|qualitatives?|quantitatives?|ones)";
/** Words after which the number counts something else: "2 sites", "5 year targets", "one of the objectives". */
const OTHER = "(?:of|in|for|the|on|at|to|and|or|with|by|from|per|percent|years?|months?|weeks?|days?|hours?|tonnes?|tons?|kg|kwh|mwh|litres?|liters?|kl|sites?|plants?|units?|factory|factories|facility|facilities|suppliers?|employees?|workers?|people)";
const DESCRIBED = `\\s+(?:(?!${OTHER}\\b)[a-z][a-z-]*\\s+){0,3}${ITEMS}\\b`;
const ABOUT = "(?:more|on|about|for|covering|that|which|related|focused|focusing)\\b";

const POLITE = "(?:(?:please|pls|plz|so|ok|okay|now|then|can you|could you)\\s+)*";
const VERB = "(?:(?:write|give|add|create|generate|draft|make|suggest|list|(?:i|we)\\s+(?:need|want))\\s+(?:me\\s+|us\\s+)?)";
const ONLY = "(?:(?:only|just|exactly|up to|at most|a)\\s+)*";
const ASK = `${POLITE}${VERB}?${ONLY}`;
/** A sentence that opens with the request. "One objective should name…" is about one of them, not a number to write. */
const REQUEST = new RegExp(`(?:(?:^|[.!;\\n])\\s*${ASK}|(?:,|\\band)\\s+${POLITE}${VERB}${ONLY})${ALONE}(?:${DESCRIBED}(?!\\s+(?:should|must|shall|has|have|needs?|is|are|can|may|will)\\b)|(?=\\s+${ABOUT})|(?=\\s*(?:$|[.!;\\n])))`);
/** "Giv me 2 qualitativ objectivs": after "me", the number is what the user wants, however the rest is spelled. */
const FOR_ME = new RegExp(`(?<!\\b(?:not|never|don't|dont)\\s+)\\b[a-z]+\\s+(?:me|us)\\s+${ONLY}${ALONE}(?!\\s+(?:${OTHER}|new|paragraphs?|sentences?|words?|lines?)\\b)`);
/** "Focus on solar, 3 objectives." */
const CLOSING = new RegExp(`,\\s*${ASK}${ALONE}(?:${DESCRIBED})?\\s*[.!]?\\s*$`);
/** Every place that speaks of a number of items. */
const MENTIONS = new RegExp(`${ALONE}(?=${DESCRIBED}|\\s+${ABOUT})`, "g");

const toNumber = (word: string) => (/^\d/.test(word) ? Number(word) : word === "single" ? 1 : WORDS.indexOf(word) + 1);

export function parseRequestedCount(prompt?: string): number | null {
  if (!prompt) return null;
  const text = prompt.toLowerCase().replace(LIST_MARKER, "").replace(NAMED, "#").replace(RANGE, "#");
  if (UNCLEAR.test(text) || (text.match(MENTIONS)?.length ?? 0) > 1) return null;
  const count = toNumber((REQUEST.exec(text) ?? FOR_ME.exec(text) ?? CLOSING.exec(text))?.[1] ?? "0");
  // "One objective about solar and a wind target" asks for two.
  if (count === 1 && /\band\b|[,;\n]/.test(text.trim())) return null;
  return count >= 1 && count <= MOST ? count : null;
}
