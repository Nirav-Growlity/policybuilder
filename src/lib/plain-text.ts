// What XML 1.0 cannot hold: control characters, two non-characters and half an
// emoji. Word refuses a file with a single one of them, and Typst's JSON reader
// stops at half an emoji.
const UNPRINTABLE = /[\0-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|\p{Cs}/gu;

/** Text without the characters no output can print. Word's own line and page breaks become a space. */
export function printableText(value: string): string {
  return value.replace(UNPRINTABLE, (character) => character === "\v" || character === "\f" ? " " : "");
}

/** The same for every text in plain data, keys included. Parts that need no change are not copied. */
export function printableData<T>(value: T): T {
  if (typeof value === "string") return printableText(value) as T;
  if (Array.isArray(value)) {
    const items = value.map(printableData);
    return items.some((item, index) => item !== value[index]) ? items as T : value;
  }
  if (!value || typeof value !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return value;
  const entries = Object.entries(value);
  const cleaned = entries.map(([key, item]) => [printableText(key), printableData(item)] as const);
  return cleaned.some(([key, item], index) => key !== entries[index][0] || item !== entries[index][1]) ? Object.fromEntries(cleaned) as T : value;
}

const XML_ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

/** Text for an XML element or attribute. */
export function escapeXml(value: string): string {
  return printableText(value).replace(/[&<>"']/g, (character) => XML_ENTITIES[character]);
}

/** At most `length` UTF-16 units, without half an emoji at the end. */
export function cutText(value: string, length: number): string {
  return value.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The characters a reader sees: a family emoji, a flag or a letter with its accents is one. */
export function visibleCharacters(value: string): string[] {
  return Array.from(graphemes.segment(value), ({ segment }) => segment);
}

/** A table entry by a name that comes from a document, where "constructor" is just an unknown name. */
export function entryOf<T>(table: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}
