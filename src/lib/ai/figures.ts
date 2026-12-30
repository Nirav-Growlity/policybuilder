/** Reads the figures in a sentence, so an AI edit that changes one can be caught. */

export interface Figure {
  kind: "number" | "year" | "code";
  /** Value and unit in one spelling: "20 %", "20%" and "twenty per cent" all give "20%". */
  key: string;
}

const DASH = "[-\\u2010-\\u2015\\u2212]";
const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const MULTIPLIERS: Record<string, number> = { hundred: 100, thousand: 1e3, k: 1e3, lakh: 1e5, lac: 1e5, million: 1e6, mn: 1e6, crore: 1e7, cr: 1e7, billion: 1e9, bn: 1e9 };
// "5 m" is five metres and "5 l" five litres, but "₹5 l" is five lakh.
const MONEY_MULTIPLIERS: Record<string, number> = { m: 1e6, l: 1e5, b: 1e9 };

/** Longest spellings first within a group, and groups that contain others before them. */
const UNITS: [string, string][] = [
  ["percentage\\s+points?|pp", "pp"],
  ["%|per\\s?cent|pct", "%"],
  ["(?:kg|kilograms?)\\s*(?:of\\s+)?co2(?:e|eq)?", "kgco2e"],
  ["(?:metric\\s+)?(?:tonnes?|tons?|mt|t)\\s*(?:of\\s+)?co2(?:e|eq)?", "tco2e"],
  ["(?:metric\\s+)?(?:tonnes?|tons?)|mt|t", "t"],
  ["kilograms?|kilos?|kgs?", "kg"],
  ["milligrams?|mg", "mg"],
  ["grams?|g", "g"],
  ["kilowatt[\\s-]hours?|kwh", "kwh"],
  ["megawatt[\\s-]hours?|mwh", "mwh"],
  ["gigawatt[\\s-]hours?|gwh", "gwh"],
  ["kilowatts?|kwp?", "kw"],
  ["megawatts?|mwp?", "mw"],
  ["gigajoules?|gj", "gj"],
  ["megajoules?|mj", "mj"],
  ["cubic\\s+met(?:re|er)s?|cu\\.?\\s?m|m3", "m3"],
  ["square\\s+met(?:re|er)s?|sq\\.?\\s?m|m2", "m2"],
  ["kilolit(?:re|er)s?|kl", "kl"],
  ["millilit(?:re|er)s?|ml", "ml"],
  ["lit(?:re|er)s?|l", "l"],
  ["kilomet(?:re|er)s?|kms?", "km"],
  ["centimet(?:re|er)s?|cm", "cm"],
  ["millimet(?:re|er)s?|mm", "mm"],
  ["met(?:re|er)s?|m", "m"],
  ["minutes?|mins?", "min"],
  ["hours?|hrs?|h", "h"],
  ["days?", "day"],
  ["weeks?", "week"],
  ["months?", "month"],
  ["years?|yrs?", "year"],
  ["ppm", "ppm"],
  ["decibels?|db(?:\\(a\\))?", "db"],
  ["°\\s?c|degrees?\\s+celsius", "c"],
  ["rupees?|inr", "inr"],
  ["dollars?|usd", "usd"],
  ["euros?|eur", "eur"],
  ["pounds?|gbp", "gbp"],
  ["b", "b"],
];
const CURRENCY: Record<string, string> = { "₹": "inr", rs: "inr", inr: "inr", $: "usd", usd: "usd", "€": "eur", eur: "eur", "£": "gbp", gbp: "gbp" };

const unit = (name: string) => `(?<${name}>(?:${UNITS.map(([source]) => source).join("|")})(?![a-z\\d]))`;
const unitTests = UNITS.map(([source, canonical]) => [new RegExp(`^(?:${source})$`), canonical] as const);
const canonicalUnit = (text = "") => unitTests.find(([test]) => test.test(text))?.[1] ?? "";

const NUMBER = new RegExp(
  "(?<![a-z\\d])(?<!\\d[.,])(?:(?<currency>₹|\\$|€|£|rs\\.?|inr|usd|eur|gbp)\\s?)?"
  + `(?:(?<digits>\\d{1,3}(?:[,\\u00a0\\u202f]\\d{2,3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)(?:(?:st|nd|rd|th)\\b)?|(?<words>(?:${TENS.join("|")})(?:[\\s-](?:${ONES.slice(1, 10).join("|")}))?|${[...ONES].sort((a, b) => b.length - a.length).join("|")})\\b)`
  + `(?:[\\s-]*(?<multiplier>${Object.keys(MULTIPLIERS).join("|")})s?\\b)?`
  + `(?:[\\s-]*${unit("unit")})?`,
  "g",
);
const YEAR_RANGE = new RegExp(`(?<![\\w])(?:[fc]y\\s?)?((?:19|20)\\d{2})\\s?(?:${DASH}|/)\\s?(\\d{4}|\\d{2})(?!\\d)`, "g");
const FISCAL_YEAR = /(?<!\w)([fc]y)\s?'?(\d{4}|\d{2})(?!\d)/g;
const STANDARD = /(?<!\w)(iso(?:\/iec)?|iec|ohsas|sa)[\s-]*(\d+(?:\s*:\s*\d{4})?)/g;
const FRACTION = /(?<!\w)(?:(?:one|a|two|three|four)[\s-](?:third|quarter|fifth)s?(?![\s-]+part(?:y|ies))|half|halv(?:e|es|ed|ing)|doubl(?:e|es|ed|ing)|twice|tripl(?:e|es|ed|ing))(?!\w)/g;
const CODE = /(?<!\w)[a-z][a-z-]*\d\w*/g;
// Names that contain a digit but state no figure.
const NOT_A_CODE = /^(?:t?co2e?|ch4|n2o|h2o|so2|no2|m[23]|km2|pm\d+)$/;

const PERIOD = "(?:years?|yrs?|annum|months?|weeks?|days?|quarters?|hours?|fortnights?)";
const HOW_OFTEN: Record<string, string> = { annually: "year", yearly: "year", annum: "year", monthly: "month", weekly: "week", daily: "day", quarterly: "quarter", hourly: "h", fortnightly: "fortnight" };
const OFTEN = Object.keys(HOW_OFTEN).filter((word) => word !== "annum").join("|");
/** "per year", "a year", "every year" and "annually" say the same. */
const CADENCE = new RegExp(
  `(?<![\\w-])(?:(?<article>an?)\\s+(?<single>${PERIOD})(?!\\s+(?:of|ago|later|earlier|before|after)\\b)`
  + `|(?:per|each(?:\\s+and\\s+every)?|every)\\s+(?:(?:calendar|financial|fiscal|reporting|working|single)\\s+)?(?<period>${PERIOD})`
  + `|(?<prefix>bi|semi|half)[\\s-]?(?<partial>annual|${OFTEN})|(?<often>${OFTEN})|(?<pa>p\\.\\s?a\\.?))(?![\\w-])`,
  "g",
);
const PER = new RegExp(`(?<![\\w-])per\\s+(?!cent)(?:${unit("unit")}|(?<word>[a-z]+))`, "g");
const PLACE = "(?:at|across|for|in|from|to|on)";
// "2 audits at each site", "at all our sites": what the figure counts for, close behind it.
const EACH = new RegExp(`^(?:\\s+[a-z-]+){0,3}?\\s+(?:each|every|(?<=\\b${PLACE}\\s+)all)\\s+(?:of\\s+)?(?:(?:our|the|its|their)\\s+)?(?<word>(?!other\\b|one\\b)[a-z]+)`);
// Words after "one" that show it is not counting what follows.
const NOT_COUNTED = "another|and|or|who|that|which|is|to|in|on|at|by|for|from|with|can|will|must|should|has|as|than|if|when";
const COUNTED_ONE = new RegExp(`^\\s+(?:(?!(?:${NOT_COUNTED})\\b)[a-z]|(?:or|to|and)\\s+(?:\\d|more\\b|${[...ONES.slice(2), ...TENS].map((word) => `${word}\\b`).join("|")}))`);

const singular = (word: string) => (/ies$/.test(word) ? `${word.slice(0, -3)}y` : word.replace(/(?<!s)s$/, ""));
const baseName = (word: string) => HOW_OFTEN[word] ?? (canonicalUnit(word) || singular(word));

/** One spelling for a fraction, whatever the form of the word: "halves", "halved" and "in half" are all "half". */
function fractionName(match: string): string {
  if (/^hal[fv]/.test(match)) return "half";
  if (/^(?:doubl|twice)/.test(match)) return "double";
  if (/^tripl/.test(match)) return "triple";
  return match.replace(/[\s-]+/g, "-").replace(/^a-/, "one-").replace(/s$/, "");
}

function wordValue(words: string): number {
  return words.split(/[\s-]+/).reduce((sum, word) => sum + (TENS.includes(word) ? (TENS.indexOf(word) + 2) * 10 : ONES.indexOf(word)), 0);
}

export function figuresIn(source: string): Figure[] {
  // Thousands may be grouped with a narrow space, which NFKC would turn into an ordinary one.
  let text = source.replace(/(?<=\d)[\u00a0\u202f](?=\d{3}(?!\d))/g, ",").normalize("NFKC").toLowerCase();
  const figures: Figure[] = [];
  const blank = (match: string) => " ".repeat(match.length);
  const take = (pattern: RegExp, read: (...groups: string[]) => Figure | null) => {
    text = text.replace(pattern, (match: string, ...groups: string[]) => {
      const figure = read(match, ...groups);
      if (!figure) return match;
      figures.push(figure);
      return blank(match);
    });
  };

  take(STANDARD, (_, name, number) => ({ kind: "code", key: `${name}${number.replace(/\s/g, "")}` }));
  take(YEAR_RANGE, (_, start, end) => Number(end) % 100 === (Number(start) + 1) % 100 ? { kind: "year", key: `${start}-${end.slice(-2)}` } : null);
  take(FISCAL_YEAR, (_, prefix, year) => ({ kind: "year", key: `${prefix}${year.length === 2 ? `20${year}` : year}` }));
  // Spellings that hide a number or a period: "twice a year", "within a year", "every other year".
  text = text
    .replace(new RegExp(`(?<![\\w-])every\\s+other\\s+(?=${PERIOD}\\b)`, "g"), "every 2 ")
    .replace(new RegExp(`(?<![\\w-])once\\s+(?:in\\s+)?an?\\s+(?=${PERIOD}\\b)`, "g"), "every ")
    .replace(new RegExp(`(?<![\\w-])(once|twice|thrice)\\s+(?:in\\s+)?(?=(?:an?|per|each|every)\\s+${PERIOD}\\b|(?:${OFTEN})\\b)`, "g"), (_, word) => ({ once: "", twice: "2 times ", thrice: "3 times " })[word as string]!)
    .replace(new RegExp(`(?<![\\w-])(within|in|for|after|over)\\s+an?\\s+(?=${PERIOD}(?!\\s+of\\b)\\b)`, "g"), "$1 1 ");

  const often: { base: string; at: number; needsNumber: boolean }[] = [];
  text = text.replace(CADENCE, (match: string, ...rest: unknown[]) => {
    const at = rest.at(-3) as number;
    const { article, single, period, prefix, partial, often: adverb, pa } = rest.at(-1) as Record<string, string | undefined>;
    // "by a quarter" is a fraction, and "than a year" a length of time.
    if (article && /(?<!\w)(?:by|of|than|about|around|least|under|is|takes?|lasts?|lasting)\s+$/.test(text.slice(0, at))) return match;
    often.push({ base: prefix ? `${prefix}-${partial === "annual" ? "year" : HOW_OFTEN[partial!]}` : pa ? "year" : baseName((single ?? period ?? adverb)!), at, needsNumber: Boolean(article) });
    return blank(match);
  });
  text = text.replace(PER, (match: string, ...rest: unknown[]) => {
    const { unit: measure, word } = rest.at(-1) as Record<string, string | undefined>;
    often.push({ base: baseName((measure ?? word)!), at: rest.at(-3) as number, needsNumber: true });
    return blank(match);
  });

  const numbers: { value: string; unit: string; start: number; end: number; year: boolean; bases: Set<string> }[] = [];
  text = text.replace(FRACTION, (match: string, start: number) => {
    numbers.push({ value: fractionName(match), unit: "", start, end: start + match.length, year: false, bases: new Set() });
    return blank(match);
  });
  for (const match of text.matchAll(NUMBER)) {
    const { currency, digits, words, multiplier, unit: unitText } = match.groups!;
    const end = match.index + match[0].length;
    // "no one" and "as one" count nothing; "one meeting" and "one of our sites" do.
    if (words === "one" && !multiplier && !unitText && (/(?<!\w)(?:no|any|every|each|some|this|that|which|the)\s+$/.test(text.slice(0, match.index)) || !COUNTED_ONE.test(text.slice(end)))) continue;
    const base = digits ? Number(digits.replace(/,/g, "")) : wordValue(words);
    const money = currency && unitText ? MONEY_MULTIPLIERS[unitText] : undefined;
    const measure = [money ? "" : canonicalUnit(unitText), CURRENCY[(currency ?? "").replace(".", "")] ?? ""].filter(Boolean).join("");
    numbers.push({
      value: String(Number((base * (multiplier ? MULTIPLIERS[multiplier] : 1) * (money ?? 1)).toPrecision(12))),
      unit: measure,
      start: match.index,
      end,
      year: !measure && !multiplier && /^(?:19|20)\d{2}$/.test(digits ?? ""),
      bases: new Set(),
    });
  }
  numbers.sort((a, b) => a.start - b.start);
  // In "10-15%" both numbers are percentages.
  const link = new RegExp(`^\\s*(?:${DASH}|to|and|or)\\s*$`);
  for (let index = numbers.length - 2; index >= 0; index -= 1) {
    const [current, next] = [numbers[index], numbers[index + 1]];
    if (!current.unit && !current.year && next.unit && link.test(text.slice(current.end, next.start))) current.unit = next.unit;
  }
  const counts = numbers.filter((item) => !item.year);
  for (const item of counts) {
    const rest = text.slice(item.end);
    const base = rest.match(/^\s*\/\s*([a-z]+\d?)(?!\w)/)?.[1] ?? rest.match(EACH)?.groups!.word;
    if (base) item.bases.add(baseName(base));
  }
  // A period belongs to the number before it. One that opens the sentence belongs where it would stand at the end.
  const joined = (start: number, end: number) => !/[.;!?]\s/.test(text.slice(start, end));
  for (const { base, at, needsNumber } of often) {
    const owner = counts.findLast((item) => item.end <= at && joined(item.end, at)) ?? counts.findLast((item) => item.start >= at && joined(at, item.start));
    if (owner) owner.bases.add(base);
    else if (!needsNumber) figures.push({ kind: "number", key: `/${base}` });
  }
  figures.push(...numbers.map((item): Figure => ({ kind: item.year ? "year" : "number", key: [`${item.value}${item.unit}`, ...[...item.bases].sort()].join("/") })));
  text = text.replace(NUMBER, blank);
  take(CODE, (match) => NOT_A_CODE.test(match) ? null : { kind: "code", key: match });
  return figures;
}

/** Whether two texts state the same figures, in any order. With `kind`, only figures of that kind are compared. */
export function sameFigures(left: string, right: string, kind?: Figure["kind"]): boolean {
  const keys = (text: string) => figuresIn(text).filter((figure) => !kind || figure.kind === kind).map((figure) => figure.key).sort().join("|");
  return keys(left) === keys(right);
}
