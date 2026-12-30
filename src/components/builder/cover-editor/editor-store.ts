import { createStore, type StoreApi } from "zustand/vanilla";
import type { CoverGround } from "@/lib/ai/cover-ground";
import type { CoverBinding, CoverComposition, CoverElement, CoverTextContent, CoverTextElement, Policy } from "@/lib/types";
import { commitDoc, redoDoc, settledComposition, startHistory, undoDoc, type CoverDoc, type CoverHistory } from "../cover-editor-state";
import { standardDoc } from "./documents";
import type { Box, Point } from "./geometry";
import { changeLinkedText, changeText } from "./follow-title";
import { settlePushedText } from "./pushed-text";
import { rewordTitle, type TitleHome, type TitlePage } from "./title-room";
import { findTitle } from "@/lib/cover-text-styles/title";
import { findLayer, findLayers, isAddedLayer, removeLayers } from "./layers";
import { linkedContent } from "./starters";
import { changedValues, changeValue, valuesNow, withoutUnchanged, valuesPatch, type EditableBinding, type PolicyValues } from "./policy-values";
import type { SnapGap, SnapGuide } from "./snapping";

export type EditorPanel = "designs" | "add" | "uploads" | "layers" | "edit";
export type GestureKind = "move" | "resize" | "rotate" | "marquee" | "pan";
export type NoticeTone = "info" | "error";

export type LinkedContent = Extract<CoverTextContent, { kind: "binding" }>;

export type EditorState = {
  /** The policy whose values the cover shows, without its covers. */
  policy: Policy;
  history: CoverHistory;
  /** A change still in progress: a drag, a slider, typing. Not in the history yet. */
  live: CoverDoc | null;
  /** A cover being tried out while pointing at a text style. Only the canvas shows it; it is never stored. */
  trial: CoverComposition | null;
  /** What each text layer was last linked to, to link it again after typing over it. */
  links: Readonly<Record<string, LinkedContent>>;
  /** The cover before and after the last style, by the texts it was for. While those are as in `after`, the next style starts from `before`, so trying many never drifts. */
  styled: Readonly<Record<string, { before: CoverComposition; after: CoverComposition }>>;
  selection: string[];
  hovered: string | null;
  editing: { id: string; selectAll: boolean } | null;
  gesture: GestureKind | null;
  guides: SnapGuide[];
  gaps: SnapGap[];
  /** Size, position or angle, next to the pointer. */
  badge: { text: string; at: Point } | null;
  marquee: Box | null;
  /** Page zoom: fitted to the window, or a share of real size. */
  zoom: "fit" | number;
  /** Screen pixels per page millimetre. */
  scale: number;
  showMargins: boolean;
  showGrid: boolean;
  snap: boolean;
  preview: boolean;
  panel: EditorPanel | null;
  /** The list of text styles is open in full. */
  allStyles: boolean;
  /** With a `step`, the notice is about that step and offers to undo it. */
  notice: { id: number; text: string; tone: NoticeTone; step?: CoverDoc } | null;
  /** Names of images on their way to the server. */
  uploading: string[];
  /** Pictures on this cover that could not be loaded, by asset id. */
  missing: string[];
};

export const REAL_SIZE_SCALE = 96 / 25.4;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
const SETTLE_MS = 300;

export type EditorOptions = {
  doc: CoverDoc;
  policy: Policy;
  panel?: EditorPanel | null;
};

export type CoverEditorApi = ReturnType<typeof createCoverEditor>;

/** The cover as it looks right now. */
const currentDoc = ({ live, history }: Pick<EditorState, "live" | "history">): CoverDoc => live ?? history.present;
export const currentComposition = (state: EditorState): CoverComposition => currentDoc(state).composition;
/** What the canvas draws: the cover, or the one being tried out. */
export const shownComposition = (state: EditorState): CoverComposition => state.trial ?? currentComposition(state);
export const selectedLayers = (state: EditorState): CoverElement[] => findLayers(currentComposition(state), state.selection);

type Change = (composition: CoverComposition) => CoverComposition;

/** Layers every cover starts with keep their id, so their link is known without having seen it. */
const USUAL_LINKS: Readonly<Record<string, CoverBinding>> = {
  "cover-policy-title": "policyTitle",
  "ai-cover-policyTitle": "policyTitle",
  "cover-company-name": "companyName",
  "ai-cover-companyName": "companyName",
  "cover-document-number": "documentNumber",
  "cover-effective-date": "effectiveDate",
  "cover-revision": "revision",
  "cover-next-review": "nextReview",
};

const TITLE_LINK: LinkedContent = { kind: "binding", binding: "policyTitle" };

/** What a text layer showed before its words were changed on this cover only. */
export function formerLink({ links }: EditorState, element: CoverElement): LinkedContent | null {
  if (element.type !== "text" || element.content.kind === "binding") return null;
  const seen = links[element.id];
  if (seen) return seen;
  if (element.role === "title") return TITLE_LINK;
  if (element.role === "titleLead") return { ...TITLE_LINK, part: "lead" };
  if (element.role === "titleLast") return { ...TITLE_LINK, part: "last" };
  const usual = USUAL_LINKS[element.id];
  return usual ? linkedContent(usual) : null;
}

function withLinks(links: EditorState["links"], composition: CoverComposition): EditorState["links"] {
  const found = composition.elements.flatMap((element) =>
    element.type === "text" && element.content.kind === "binding" && links[element.id] !== element.content ? [[element.id, element.content] as const] : []);
  return found.length ? { ...links, ...Object.fromEntries(found) } : links;
}

/**
 * The editor's state and the few ways to change it. Everything the user does to
 * the cover goes through `commit` (one undo step at once) or `adjust` (shown at
 * once, one undo step when it comes to rest).
 */
export function createCoverEditor({ doc, policy, panel = null }: EditorOptions) {
  const store: StoreApi<EditorState> = createStore(() => ({
    policy, history: startHistory(doc), live: null, trial: null, links: withLinks({}, doc.composition), styled: {}, selection: [], hovered: null, editing: null, gesture: null,
    guides: [], gaps: [], badge: null, marquee: null, zoom: "fit" as const, scale: 2, showMargins: false, showGrid: false, snap: true,
    preview: false, panel, allStyles: false, notice: null, uploading: [], missing: [],
  }));
  const { getState: get, setState: set } = store;
  let adjusting: { key: string; timer: ReturnType<typeof setTimeout> | undefined } | null = null;
  let noticeId = 0;
  /** Where the style being put on some texts started from. */
  let restyled: { before: CoverComposition; target: string } | null = null;
  /** The page's pixels, once they are read. */
  let ground: CoverGround | null = null;
  /** Covers that come from changing texts, which may have moved others. `own` keep their colors; `from` is what a new title was laid out from. */
  const textChanges = new WeakMap<CoverComposition, { own: readonly string[]; from?: TitlePage }>();
  /** For the covers in the history: where their title came from, and whether the user chose its size. */
  const titles = new WeakMap<CoverComposition, { home?: TitleHome; sized?: boolean }>();
  /** The policy as it is stored, and what the details changed from here were before. */
  let stored = policy;
  let own: PolicyValues = {};
  /** Layers that came with a design or a saved cover, so not from the user's own hand. */
  const brought = new Set<string>();

  /** Every value changed from here, as `doc` has it: its own change, or what it was before. */
  const valuesOf = (doc: CoverDoc): PolicyValues => ({ ...own, ...doc.values });

  /** The policy with the values `doc` has, which is what the cover shows. */
  function policyWith(doc: CoverDoc): Policy {
    const current = get().policy;
    const next = { ...stored, ...valuesPatch(stored, valuesOf(doc)) };
    return Object.keys(changedValues(current, next)).length ? next : current;
  }

  /** The one way to change what is on the page: the policy the cover shows always goes with it. */
  function show(change: Partial<EditorState>) {
    set({ trial: null, ...change, policy: policyWith(currentDoc({ ...get(), ...change })) });
  }

  function writeHistory(history: CoverHistory, selection = get().selection) {
    const ids = new Set(history.present.composition.elements.map((element) => element.id));
    show({
      history,
      live: null,
      links: withLinks(get().links, history.present.composition),
      selection: selection.filter((id) => ids.has(id)),
      ...(restyled ? { styled: { ...get().styled, [restyled.target]: { before: restyled.before, after: history.present.composition } } } : {}),
      hovered: null,
      ...(get().editing && !ids.has(get().editing!.id) ? { editing: null } : {}),
    });
  }

  /** The sizes of the title's letters, by layer and font: another style is another title. */
  const titleSizes = (composition: CoverComposition) => findTitle(composition).texts.map((text) => ({ key: `${text.id} ${text.fontFamily}`, size: text.fontSize }));

  /** What the next change of the title has to know. `byHand` is for changes the user made to the layers themselves. */
  function noteTitle(before: CoverComposition, after: CoverComposition, byHand: boolean, from?: TitlePage) {
    const known = titles.get(before);
    const was = new Map(titleSizes(before).map(({ key, size }) => [key, size]));
    const now = titleSizes(after);
    if (from) titles.set(after, { ...known, home: { from, to: after } });
    else if (now.every(({ key }) => was.has(key))) titles.set(after, { ...known, sized: now.some(({ key, size }) => was.get(key) !== size) ? byHand : known?.sized });
  }

  function record(next: CoverDoc, selection?: string[], byHand = false) {
    const { history } = get();
    // Layers nobody touched keep their identity, so they are not drawn again.
    const before = new Map(history.present.composition.elements.map((element) => [element.id, element]));
    const change = next.standard ? undefined : textChanges.get(next.composition);
    const settled = settledComposition(change ? settlePushedText(change.from ?? { policy: policyWith(history.present), composition: history.present.composition }, { policy: policyWith(next), composition: next.composition }, change.own, ground) : next.composition);
    const composition = { ...settled, elements: settled.elements.map((element) => {
      const old = before.get(element.id);
      return old && JSON.stringify(old) === JSON.stringify(element) ? old : element;
    }) };
    // There and back again: the template's cover is still the template's cover.
    const standard = next.standard || (history.present.standard && JSON.stringify(composition) === JSON.stringify(settledComposition(history.present.composition)));
    const recorded = commitDoc(history, { ...next, standard, composition: standard && !next.standard ? history.present.composition : composition });
    if (recorded.present.composition !== history.present.composition) noteTitle(history.present.composition, recorded.present.composition, byHand || Boolean(change), change?.from);
    writeHistory(recorded, selection);
  }

  /** Changes texts and lets what hangs under them follow. Colors are settled when it is recorded, not at every key. */
  function reword(policy: Policy, ids: readonly string[], change: (element: CoverTextElement) => CoverTextElement, composition = get().history.present.composition) {
    const title = new Set(findTitle(composition).texts.map((text) => text.id));
    const own = ids.filter((id) => !title.has(id));
    const wordsOnly = findLayers(composition, ids).every((element) => element.type !== "text" || JSON.stringify({ ...change(element), content: null }) === JSON.stringify({ ...element, content: null }));
    const { home, sized } = titles.get(composition) ?? {};
    const reworded = wordsOnly ? rewordTitle({ policy, composition }, ids, (element) => change(element).content, { home, ground, free: !sized }) : null;
    if (reworded) {
      textChanges.set(reworded.composition, { own, from: reworded.from });
      return reworded.composition;
    }
    const changed = changeText(policy, composition, ids, change);
    if (changed !== composition) textChanges.set(changed, { own });
    return changed;
  }

  /** Puts a change in progress into the history. Safe to call at any time. */
  function settle() {
    if (adjusting) clearTimeout(adjusting.timer);
    adjusting = null;
    const { live, editing } = get();
    // Typing and dragging decide for themselves when they are finished.
    if (!live || editing || get().gesture) return;
    record(live);
  }

  /** Ends typing. The whole edit is one undo step; text left empty removes its layer. */
  function finishEditing(keep: boolean) {
    const { editing, live, history } = get();
    if (!editing) return;
    set({ editing: null });
    const element = findLayer(currentComposition(get()), editing.id);
    if (!keep) show({ live: null });
    else if (element?.type === "text" && element.content.kind === "literal" && !element.content.text.trim()) {
      record({ ...history.present, composition: removeLayers(history.present.composition, [editing.id]), standard: false });
    } else if (live) record(live);
  }

  /** Finishes whatever is in progress, so the next change starts from the full picture. */
  function rest() {
    finishEditing(true);
    settle();
  }

  /** One undo step. `selection` is what to select afterwards. */
  function commit(change: Change, selection?: string[]) {
    rest();
    const { history } = get();
    const composition = change(history.present.composition);
    if (composition === history.present.composition) {
      if (selection) set({ selection });
      return;
    }
    record({ ...history.present, composition, standard: false }, selection);
  }

  /** One undo step that puts a style on the texts of `target`, made from the cover `before`. */
  function restyle(target: string, before: CoverComposition, after: CoverComposition, selection: string[]) {
    restyled = { before, target };
    commit(() => after, selection);
    restyled = null;
  }

  /**
   * Repeated small changes, such as a slider or arrow keys. The same `key` keeps adding to one undo step.
   * With `held` that goes on until `settle`, however long the pauses: one visit to a text field is one step.
   */
  function adjust(key: string, change: Change, held = false) {
    adjustDoc(key, (doc) => ({ ...doc, composition: change(doc.composition), standard: false }), held);
  }
  function adjustDoc(key: string, change: (doc: CoverDoc) => CoverDoc, held: boolean) {
    if (get().editing || (adjusting && adjusting.key !== key)) rest();
    if (adjusting) clearTimeout(adjusting.timer);
    adjusting = { key, timer: held ? undefined : setTimeout(settle, SETTLE_MS) };
    show({ live: change(currentDoc(get())) });
  }

  /**
   * Changes one of the policy's own details, for the whole policy. Everything
   * that follows from it (review dates, revision history) is in the same step.
   * `settle` must follow.
   */
  function adjustValue(binding: EditableBinding, value: string) {
    adjustDoc(`value:${binding}`, (doc) => {
      const before = get().policy;
      const after = { ...before, ...changeValue(before, binding, value) };
      const changed = changedValues(before, after);
      own = { ...valuesNow(before, changed), ...own };
      const composition = doc.standard ? standardDoc(after).composition : changeLinkedText(get().history.present.composition, policyWith(get().history.present), after);
      if (composition !== get().history.present.composition) textChanges.set(composition, { own: [] });
      return {
        ...doc,
        values: withoutUnchanged({ ...doc.values, ...changed }, own),
        // The template's cover stays the template's cover, laid out for the new words.
        composition,
      };
    }, true);
  }

  function notify(text: string, tone: NoticeTone = "info", step?: CoverDoc) {
    noticeId += 1;
    set({ notice: { id: noticeId, text, tone, ...(step ? { step } : {}) } });
  }

  return {
    store,
    /** The cover as it was when the editor opened. */
    opened: doc.composition,
    get,
    set,
    settle,
    rest,
    commit,
    restyle,
    adjust,
    adjustValue,
    valuesOf,
    /** For text that a change moves to another part of the page. Null while the pixels cannot be read. */
    setGround(next: CoverGround | null) {
      ground = next;
    },
    /** The cover `after`, with the text it moved in colors that read in its new place. */
    settlePushed(policy: Policy, before: CoverComposition, after: CoverComposition, own: readonly string[]): CoverComposition {
      return settlePushedText({ policy, composition: before }, { policy, composition: after }, own, ground);
    },

    /** Shows a change without recording it; `commitLive` or `dropLive` must follow. */
    showLive(composition: CoverComposition, extra: Partial<EditorState> = {}) {
      show({ live: { ...get().history.present, composition, standard: false }, ...extra });
    },
    commitLive(selection?: string[]) {
      const { live } = get();
      if (live) record(live, selection, true);
      else if (selection) set({ selection });
    },
    dropLive(selection?: string[]) {
      show({ live: null, ...(selection ? { selection } : {}) });
    },

    /** Replaces the whole cover in one undo step, and says so when that takes layers the user added. The policy's details stay as they are. */
    replace(next: CoverDoc) {
      rest();
      const before = get().history.present.composition.elements;
      const had = new Set(before.map(({ id }) => id));
      const has = new Set(next.composition.elements.map(({ id }) => id));
      const lost = before.filter(({ id }) => !has.has(id) && isAddedLayer(id) && !brought.has(id)).length;
      for (const id of has) if (!had.has(id)) brought.add(id);
      record({ ...next, values: get().history.present.values }, []);
      if (lost) notify(`${lost} ${lost > 1 ? "layers" : "layer"} you added ${lost > 1 ? "were" : "was"} removed.`, "info", get().history.present);
    },
    undo() {
      rest();
      writeHistory(undoDoc(get().history));
    },
    redo() {
      rest();
      writeHistory(redoDoc(get().history));
    },

    select(ids: string[]) {
      if (ids.length === get().selection.length && ids.every((id, index) => id === get().selection[index])) return;
      settle();
      set({ selection: ids, trial: null });
    },

    /** Shows a cover without changing anything, until the next change or `null`. */
    tryOut(make: ((policy: Policy, composition: CoverComposition) => CoverComposition) | null) {
      const { policy: shown, editing, gesture, trial } = get();
      if (!make || editing || gesture) {
        if (trial) set({ trial: null });
        return;
      }
      settle();
      const { composition } = get().history.present;
      const next = make(shown, composition);
      set({ trial: next === composition ? null : next });
    },

    /** Changes text and lets its box, and what hangs under it, follow the lines. */
    adjustText(key: string, ids: readonly string[], change: (element: CoverTextElement) => CoverTextElement, held = false) {
      // Always laid out from the last finished step, so dragging a value or typing words there and back moves nothing.
      adjust(key, () => reword(get().policy, ids, change), held);
    },
    commitText(ids: readonly string[], change: (element: CoverTextElement) => CoverTextElement) {
      commit((composition) => reword(get().policy, ids, change, composition));
    },
    /** Shows the words being typed. `null` is the text as it was. */
    typeText(id: string, text: string | null) {
      const { policy: shown, history } = get();
      show({ live: text === null ? null : { ...history.present, standard: false, composition: reword(shown, [id], (element) => ({ ...element, content: { kind: "literal", text } })) } });
    },

    startEditing(id: string, selectAll = false) {
      settle();
      const element = findLayer(currentComposition(get()), id);
      if (element?.type !== "text" || element.locked) return;
      set({ editing: { id, selectAll }, selection: [id], hovered: null, trial: null });
    },
    finishEditing,

    notify,
    /** A picture could not be loaded; the page shows that instead of a broken image. */
    pictureMissing(assetId: string) {
      if (!get().missing.includes(assetId)) set({ missing: [...get().missing, assetId] });
    },
    dismissNotice(id: number) {
      if (get().notice?.id === id) set({ notice: null });
    },

    /** Values such as the company name can change while the editor is open. */
    updatePolicy(next: Policy) {
      if (JSON.stringify(next) === JSON.stringify(stored)) return;
      stored = next;
      const shown = { ...next, ...valuesPatch(next, valuesOf(currentDoc(get()))) };
      if (JSON.stringify(shown) !== JSON.stringify(get().policy)) set({ policy: shown });
    },

    /** Resolves once no drag is going on, for work that finishes on its own time. */
    whenIdle(): Promise<void> {
      if (!get().gesture) return Promise.resolve();
      return new Promise((resolve) => {
        const stop = store.subscribe((state) => {
          if (state.gesture) return;
          stop();
          resolve();
        });
      });
    },
  };
}
