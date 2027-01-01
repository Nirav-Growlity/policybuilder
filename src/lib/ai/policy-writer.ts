"use client";

import { create } from "zustand";
import { getOpenPolicy, whileThisPolicyIsOpen } from "../policycraft-client-scope";
import { createGenerationQueue, type GenerationQueueHandle } from "../sop/generation-queue";
import { useBuilder } from "../store";
import type { Policy } from "../types";
import { AIRequestError, streamAI } from "./client";
import {
  GOAL_PACE, isSectionEmpty, policySectionItems, sectionFingerprint, sectionPreview, sectionRequest, writtenSection,
  type PolicySectionItem, type WrittenSection,
} from "./policy-sections";
import type { AIContext, AIResponse } from "./prompts";
import { createTextReveal, type TextReveal } from "./text-reveal";

/**
 * Writes the empty sections of the open policy, a few at a time. It belongs to the builder, not to a step, so it goes
 * on while the user moves around. A section is only written into while it is still empty.
 */

export type SectionStatus = "queued" | "writing" | "failed";
/** The AI cover of a policy that was just created. "idle": stopped before it began. "finishing": stopped, but paid for already. */
export type CoverStatus = SectionStatus | "finishing" | "idle";

/** How the builder makes the cover of a new policy. */
export interface CoverMaker {
  /** Whether the policy may still get a cover nobody asked for. */
  wanted: () => boolean;
  /** Makes it once `turn` resolves, and not at all when that rejects. */
  make: (turn: Promise<void>) => Promise<unknown>;
}

interface PolicyWriter {
  statuses: Readonly<Record<string, SectionStatus>>;
  /** The text of sections being written, as the step shows it. It can go on for a moment after the text is saved. */
  reveals: Readonly<Record<string, TextReveal>>;
  /** Sections whose text has just taken the place of its reveal. */
  landed: readonly string[];
  /** Sections their own AI button is writing. */
  claimed: readonly string[];
  /** Set when written text could not be saved, so nothing should be written. */
  blocked: string | null;
  /** Only while a cover belongs to this run. It is no section and counts nowhere. */
  cover: CoverStatus | null;
}

const IDLE: PolicyWriter = { statuses: {}, reveals: {}, landed: [], claimed: [], blocked: null, cover: null };
export const usePolicyWriter = create<PolicyWriter>(() => IDLE);

/** Failures every section would run into, by HTTP status (0: no answer at all), and what the user can do about each. */
export const FATAL_FAILURES: Readonly<Record<number, string>> = {
  0: "The server cannot be reached, so the AI has stopped. Check your internet connection, then press Retry.",
  401: "You are signed out, so the AI has stopped and your changes are not being saved. Sign in again in another tab, then come back and press Retry.",
  403: "You no longer have access to this organization, so nothing can be written or saved. Ask your administrator for access.",
  503: "AI writing is not available yet. You can write by hand, and Retry works once it is.",
};
const NO_COVERS = "AI covers are not available yet. The policy has the standard cover for now, and Retry works once they are.";
const CONCURRENCY = 4;

type Notify = (message: string, type: "info" | "error") => void;
type Answer = { section: WrittenSection | null };
type Written = { section: WrittenSection };

const { getState: get, setState: set } = usePolicyWriter;
const policyNow = () => useBuilder.getState().policy;
const findItem = (policy: Policy, id: string) => policySectionItems(policy).find((item) => item.id === id);
const without = <T,>(record: Readonly<Record<string, T>>, id: string) => Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));
const isActive = (status?: SectionStatus) => status === "queued" || status === "writing";

/** The writing for one open policy. */
let run: { queue: GenerationQueueHandle; notify: Notify; /** A message already said why the AI stopped. */ told: boolean; end: () => void } | null = null;
let cover: { maker: CoverMaker; begin: () => void; callOff: (reason: Error) => void } | null = null;
/** What the writer put in each section whose text is still being revealed. */
const revealing = new Map<string, string>();

function setStatus(id: string, status: SectionStatus | null) {
  set(({ statuses }) => ({ statuses: status ? { ...statuses, [id]: status } : without(statuses, id) }));
}

function endReveal(id: string, landed = false) {
  revealing.delete(id);
  const reveal = get().reveals[id];
  if (!reveal) return;
  set(({ reveals, landed: before }) => ({ reveals: without(reveals, id), landed: landed ? [...before, id] : before }));
  reveal.dispose();
  if (landed) setTimeout(() => set(({ landed: before }) => ({ landed: before.filter((entry) => entry !== id) })), 100);
}

function drop(id: string) {
  run?.queue.drop(id);
  setStatus(id, null);
  endReveal(id);
}

const fatalMessage = (error: unknown) => error instanceof AIRequestError ? FATAL_FAILURES[error.status] : undefined;

function applySection(id: string, { section }: Written) {
  const item = findItem(policyNow(), id);
  if (!item || !isSectionEmpty(policyNow(), item)) { endReveal(id); return; }
  useBuilder.getState().updatePolicy((policy) => section.patch(policy) ?? undefined);
  const reveal = get().reveals[id];
  if (!reveal) return;
  revealing.set(id, sectionFingerprint(policyNow(), item));
  void reveal.finish(section.preview).then(() => { if (get().reveals[id] === reveal) endReveal(id, true); });
}

/** Keeps the writing in step with what the user does to the policy meanwhile. */
function followPolicy(policy: Policy) {
  const { statuses } = get();
  const active = Object.keys(statuses).filter((id) => isActive(statuses[id]));
  if (!active.length && !revealing.size) return;
  const items = new Map(policySectionItems(policy).map((item) => [item.id, item]));
  for (const id of active) {
    const item = items.get(id);
    if (item && isSectionEmpty(policy, item)) continue;
    if (item && statuses[id] === "writing") run?.notify(`${item.area ?? item.title}: what you entered was kept, and the AI draft was not added.`, "info");
    drop(id);
  }
  for (const [id, written] of revealing) {
    const item = items.get(id);
    if (!item || sectionFingerprint(policy, item) !== written) endReveal(id);
  }
}

/* ── The cover of a new policy ── */

/** The cover's picture is based on these, so it waits until nobody is writing them any more. */
const COVER_WAITS_FOR = ["declaration", "scope"];

function queueCover(maker: CoverMaker) {
  const { cover: status } = get();
  if (status === "queued" || status === "writing" || status === "finishing" || !maker.wanted()) return;
  let begin = () => {};
  let callOff: (reason: Error) => void = () => {};
  const turn = new Promise<void>((resolve, reject) => { begin = resolve; callOff = reject; });
  // Nobody waits for the turn when a cover is being made already.
  turn.catch(() => undefined);
  const mine = { maker, begin, callOff };
  cover = mine;
  set({ cover: "queued" });
  maker.make(turn).then(() => { if (cover === mine) endCover(); }, (error) => {
    const { cover: now } = get();
    if (cover !== mine || now === "idle" || now === "failed") return;
    set({ cover: "failed" });
    // Review & export says it on the page itself.
    if (error instanceof AIRequestError && error.status === 503 && !run?.told && useBuilder.getState().step !== "export") run?.notify(NO_COVERS, "info");
  });
  queueMicrotask(followCover);
}

function endCover() {
  cover = null;
  set({ cover: null });
}

/** Takes a cover that has not begun out of the run. Nothing was asked for, so nothing is paid. */
function callOffCover(status: "idle" | "failed", reason: string) {
  if (get().cover !== "queued") return;
  set({ cover: status });
  cover?.callOff(new Error(reason));
}

/** Begins the cover when its turn has come, and forgets it once the policy has a cover or the user chose one. */
function followCover() {
  const { cover: status, statuses } = get();
  if (!cover || status === "writing" || status === "finishing") return;
  if (!cover.maker.wanted()) {
    cover.callOff(new Error("This policy has a cover already, so no AI cover was made."));
    endCover();
  } else if (status === "queued" && !COVER_WAITS_FOR.some((id) => isActive(statuses[id]))) {
    set({ cover: "writing" });
    cover.begin();
  }
}

/** For Retry in the list. Like every cover it costs money, so only for something the user pressed. */
export function retryPolicyCover(notify: Notify) {
  const { blocked } = get();
  if (blocked) { notify(blocked, "error"); return; }
  if (!run || !cover) return;
  run.notify = notify;
  run.told = false;
  queueCover(cover.maker);
}

function startRun(notify: Notify) {
  const policy = getOpenPolicy();
  if (!policy) return null;
  const isOpen = whileThisPolicyIsOpen();
  const queue = createGenerationQueue<Policy, { item: PolicySectionItem; context: AIContext }, Answer, Written, never, string>({
    getManual: policyNow,
    sopIds: [],
    includeFrontMatter: false,
    concurrency: CONCURRENCY,
    // There is no shared cache to warm, and the typing sets its own pace.
    warmupMs: 0,
    partialIntervalMs: 0,
    adapter: {
      itemRequest: (current, id) => {
        const item = findItem(current, id);
        if (!item) throw new Error("This section is gone.");
        return { item, context: sectionRequest(current, item) };
      },
      isItemResult: (answer): answer is Written => answer.section !== null,
      partialSections: (partial, current, id) => {
        const item = findItem(current, id);
        return item ? sectionPreview(partial as Partial<AIResponse>, item, current) : "";
      },
    },
    stream: async ({ item, context }, options) => ({ section: writtenSection(await streamAI(context, options), item, context.policy) }),
    onState: ({ sopId: id, status, partialSections: text }) => {
      if (!isOpen()) return;
      if (text !== undefined) { get().reveals[id]?.set(text); return; }
      if (status !== "done") {
        endReveal(id);
        if (status === "writing") set(({ reveals }) => ({ reveals: { ...reveals, [id]: createTextReveal(id === "sdg" ? GOAL_PACE : undefined) } }));
      }
      setStatus(id, status === "done" ? null : status);
    },
    onSopDone: (id, written) => { if (isOpen()) applySection(id, written); },
    isFatal: (error) => fatalMessage(error) !== undefined,
    onFatal: (error) => {
      if (!isOpen() || !run) return;
      run.told = true;
      run.notify(fatalMessage(error)!, "error");
      // Without a key for the text there can still be one for pictures. The other causes would stop the cover as well.
      if (error instanceof AIRequestError && error.status !== 503) callOffCover("failed", "The AI stopped before it made a cover.");
    },
  });
  // Afterwards, because a section stops being "writing" a moment before its text is in the policy.
  const checkCover = () => { if (cover) queueMicrotask(followCover); };
  const unsubscribe = [
    useBuilder.subscribe((state, before) => {
      if (state.policy !== before.policy && isOpen()) followPolicy(state.policy);
      if (state.policy !== before.policy || state.coverEditorOpened !== before.coverEditorOpened) checkCover();
    }),
    usePolicyWriter.subscribe((state, before) => { if (state.statuses !== before.statuses) checkCover(); }),
  ];
  policy.closed.add(resetPolicyWriter);
  return { queue, notify, told: false, end: () => { unsubscribe.forEach((stop) => stop()); policy.closed.delete(resetPolicyWriter); } };
}

/** The sections that could be written now: empty, and nobody is writing them. */
export function sectionsToWrite(policy: Policy, { statuses, claimed }: Pick<PolicyWriter, "statuses" | "claimed">) {
  return policySectionItems(policy).filter((item) => isSectionEmpty(policy, item) && !isActive(statuses[item.id]) && !claimed.includes(item.id));
}

/**
 * Writes the given sections, or every empty one, and makes a cover when it is told how. Only ever call this for
 * something the user pressed: it costs money.
 */
export function writePolicySections(notify: Notify, options: { ids?: string[]; cover?: CoverMaker } = {}) {
  const { blocked } = get();
  if (blocked) { notify(blocked, "error"); return; }
  const ids = sectionsToWrite(policyNow(), get()).map((item) => item.id).filter((id) => !options.ids || options.ids.includes(id));
  if (!ids.length && !options.cover) return;
  run ??= startRun(notify);
  if (!run) return;
  run.notify = notify;
  run.told = false;
  run.queue.add(ids);
  if (options.cover) queueCover(options.cover);
}

/** Stops one section. Nothing half finished is kept; text that is already saved stays. */
export const stopPolicySection = drop;

/** Stops all the writing. The sections not written yet can be started again. A cover being made is paid for, so it still arrives. */
export function stopPolicyWriting() {
  // First, or the sections that stop would look like the end of its wait.
  callOffCover("idle", "The AI was stopped before it made a cover.");
  if (get().cover === "writing") set({ cover: "finishing" });
  const { statuses, reveals } = get();
  for (const id of new Set([...Object.keys(statuses).filter((id) => isActive(statuses[id])), ...Object.keys(reveals)])) drop(id);
}

/** Another policy opens, or the builder closes. */
export function resetPolicyWriter() {
  stopPolicyWriting();
  run?.end();
  run = null;
  cover = null;
  // A button that is still running releases its own claim.
  set({ ...IDLE, claimed: get().claimed });
}

/** For a section's own AI button: takes the section out of the queue, and keeps it out until the returned function is called. */
export function claimPolicySection(id: string): () => void {
  if (isActive(get().statuses[id])) drop(id);
  else if (get().statuses[id]) setStatus(id, null);
  set(({ claimed }) => ({ claimed: [...claimed, id] }));
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    set(({ claimed }) => {
      const at = claimed.indexOf(id);
      return { claimed: claimed.filter((_, index) => index !== at) };
    });
  };
}

/** While a save conflict is open nothing can be saved, so writing stops and stays stopped. */
export function blockPolicyWriting(reason: string | null) {
  if (get().blocked === reason) return;
  if (reason) stopPolicyWriting();
  set({ blocked: reason });
}

/* ── The writing that follows "Create policy" ── */

let writeOnOpen: string | null = null;

/** The new draft is written once it is open. Kept in memory only, so a reload, a link or Back never starts anything. */
export function writeWhenOpened(draftId: string | null) { writeOnOpen = draftId; }

/** True once, for the draft that was just created. Opening any other draft forgets it. */
export function takeWriteWhenOpened(draftId: string) {
  const mine = writeOnOpen === draftId;
  writeOnOpen = null;
  return mine;
}
