import type { PolicySection } from "./types";

/** A new policy always opens and closes with these, in this order. The acknowledgement form comes after them. */
const FIRST: readonly PolicySection["kind"][] = ["preface", "scope"];
const LAST: readonly PolicySection["kind"][] = ["review", "revision"];
/** The objectives and targets already name each focus area, so the list of them starts hidden. */
const HIDDEN: readonly PolicySection["kind"][] = ["focus"];

/** The outline a new policy starts with: everything between the first and last sections in a random order. An existing policy keeps its own. */
export function newPolicySections(sections: readonly PolicySection[] = [], random: () => number = Math.random): PolicySection[] {
  const fixed = (kinds: typeof FIRST) => kinds.flatMap((kind) => sections.filter((section) => section.kind === kind));
  const between = sections.filter(({ kind }) => !FIRST.includes(kind) && !LAST.includes(kind));
  for (let last = between.length - 1; last > 0; last -= 1) {
    const pick = Math.floor(random() * (last + 1));
    [between[last], between[pick]] = [between[pick], between[last]];
  }
  return [...fixed(FIRST), ...between, ...fixed(LAST)].map((section) => HIDDEN.includes(section.kind) ? { ...section, enabled: false } : section);
}
