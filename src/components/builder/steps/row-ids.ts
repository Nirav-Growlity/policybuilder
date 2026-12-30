import type { Entry } from "@/lib/ai/topic-edit";
import { getOpenPolicy } from "@/lib/policycraft-client-scope";

/**
 * Gives the rows of a topic ids that stay with them while they are edited, moved, added and removed.
 * The saved policy holds plain rows, so the ids live here, in memory. A change made through `topicRows` says which
 * row is which. A change from elsewhere (an import, a renamed area) is matched by content.
 */

let last = 0;
export const newRowId = () => `r${++last}`;

const same = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right);

/** Carries ids over to rows that changed elsewhere: equal rows keep theirs, and so does a row edited in place between them. */
export function matchRows<T>(known: Entry<T>[], rows: T[]): Entry<T>[] {
  if (known.length === rows.length && rows.every((row, index) => same(row, known[index].row))) {
    return rows.every((row, index) => row === known[index].row) ? known : rows.map((row, index) => ({ id: known[index].id, row }));
  }
  const oldKeys = known.map((entry) => JSON.stringify(entry.row));
  const newKeys = rows.map((row) => JSON.stringify(row));
  // Longest run of equal rows, in order.
  const length = Array.from({ length: known.length + 1 }, () => new Array<number>(rows.length + 1).fill(0));
  for (let i = known.length - 1; i >= 0; i -= 1) {
    for (let j = rows.length - 1; j >= 0; j -= 1) {
      length[i][j] = oldKeys[i] === newKeys[j] ? length[i + 1][j + 1] + 1 : Math.max(length[i + 1][j], length[i][j + 1]);
    }
  }
  const result: Entry<T>[] = [];
  const gap = (fromOld: number, toOld: number, fromNew: number, toNew: number) => {
    const inPlace = toOld - fromOld === toNew - fromNew;
    for (let j = fromNew; j < toNew; j += 1) result.push({ id: inPlace ? known[fromOld + j - fromNew].id : newRowId(), row: rows[j] });
  };
  let [i, j, startOld, startNew] = [0, 0, 0, 0];
  while (i < known.length && j < rows.length) {
    if (oldKeys[i] === newKeys[j]) {
      gap(startOld, i, startNew, j);
      result.push({ id: known[i].id, row: rows[j] });
      i += 1; j += 1;
      [startOld, startNew] = [i, j];
    } else if (length[i + 1][j] >= length[i][j + 1]) i += 1;
    else j += 1;
  }
  gap(startOld, known.length, startNew, rows.length);
  return result;
}

export interface TopicRows<T> {
  /** The ids of rows that were just read from the policy, for rendering. */
  entries: (topic: string, rows: T[]) => Entry<T>[];
  /** The topic as it is now, or null when it was renamed or removed. */
  read: (topic: string) => Entry<T>[] | null;
  write: (topic: string, entries: Entry<T>[]) => void;
  /** Adds rows at the end and returns their ids, or null when the topic is gone. */
  add: (topic: string, rows: T[]) => string[] | null;
  remove: (topic: string, id: string) => void;
  /** Changes one row, wherever it is now. False when it is gone. */
  update: (topic: string, id: string, change: (row: T) => T) => boolean;
}

export function topicRows<T>(store: { read: (topic: string) => T[] | null; write: (topic: string, rows: T[]) => void }): TopicRows<T> {
  const known = new Map<string, Entry<T>[]>();
  let owner = getOpenPolicy();
  const entries = (topic: string, rows: T[]) => {
    // Another policy can have a topic with the same name. Its rows are not these rows.
    const policy = getOpenPolicy();
    if (policy && policy !== owner) {
      known.clear();
      owner = policy;
    }
    const matched = matchRows(known.get(topic) ?? [], rows);
    known.set(topic, matched);
    return matched;
  };
  const read = (topic: string) => {
    const rows = store.read(topic);
    return rows && entries(topic, rows);
  };
  const write = (topic: string, next: Entry<T>[]) => {
    known.set(topic, next);
    store.write(topic, next.map((entry) => entry.row));
  };
  return {
    entries,
    read,
    write,
    add: (topic, rows) => {
      const current = read(topic);
      if (!current) return null;
      const added = rows.map((row) => ({ id: newRowId(), row }));
      write(topic, [...current, ...added]);
      return added.map((entry) => entry.id);
    },
    remove: (topic, id) => {
      const current = read(topic);
      if (current?.some((entry) => entry.id === id)) write(topic, current.filter((entry) => entry.id !== id));
    },
    update: (topic, id, change) => {
      const current = read(topic);
      if (!current?.some((entry) => entry.id === id)) return false;
      write(topic, current.map((entry) => entry.id === id ? { id, row: change(entry.row) } : entry));
      return true;
    },
  };
}
