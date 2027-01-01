import type { CoverBinding, CoverComposition, CoverElement, CoverShapeElement, CoverShapeKind, CoverTextContent, Policy } from "@/lib/types";
import { toAuthoredCover } from "@/lib/authored-cover";
import { TEMPLATE_LAYOUT_ID } from "@/lib/cover-gallery/on-picture";
import { plateBehind } from "@/lib/logo-mark";
import { knownLogoSize, rememberLogoSize } from "@/lib/logo-artwork";
import { copyToSystem, COVER_CLIPBOARD_TYPE, readSystem, usableIn, writeClipboard, type CoverClipboard } from "./clipboard";
import { standardDoc, withPrintedText } from "./documents";
import { coverTargetKey, type CoverTextTarget } from "@/lib/cover-text-target";
import type { CoverDoc } from "../cover-editor-state";
import type { CoverEditorApi } from "./editor-store";
import { currentComposition, formerLink, selectedLayers } from "./editor-store";
import type { Point } from "./geometry";
import {
  addLayers, alignTogether, alignToPage, copyLayers, distribute, findLayer, findLayers, groupLayers, isReachable, isWholeGroup, mapLayers, moveAbove, moveInStack, removeLayers, roomProblem, stackOf, ungroupLayers, unitCount, withGroups, without,
  type AlignEdge, type StackMove,
} from "./layers";
import { fillsPage, missingDetails, newDetailsBlock, newImage, newLinkedText, newLogo, newShape, newText, pageTint, pictureLayer, type PlacedAsset, type TextStarter } from "./starters";
import { textLayout } from "./text-fit";
import { styleSource, titleLocked, titleParts, titleSelection, withoutTitleRoles } from "./title-lettering";
import { moveLayers } from "./transforms";

/** Set by the "photo" design in cover-gallery while the policy has no picture. */
const PHOTO_STAND_IN = "cover-frieze";

/** The last layers copied in this tab. `current` until something else may have been put on the system clipboard. */
let copied: (CoverClipboard & { pasted: number; current: boolean }) | null = null;
/** Copied elsewhere, or in a field: the menu's Paste has to ask the system clipboard. */
export const clipboardMayDiffer = () => { if (copied) copied.current = false; };

/** Text layers paste as plain text elsewhere. */
const plainText = (elements: readonly CoverElement[]) => elements.flatMap((element) => element.type === "text" && element.content.kind === "literal" ? [element.content.text] : []).join("\n");

export type CoverCommands = ReturnType<typeof createCommands>;

/** Everything a button, menu item or shortcut can do. */
export function createCommands(editor: CoverEditorApi, scopeKey: () => string) {
  const { get, commit, adjust } = editor;
  const composition = () => currentComposition(get());
  const unlocked = () => selectedLayers(get()).filter((element) => !element.locked).map((element) => element.id);

  /** Adds layers on top and selects them, or says why they do not fit. */
  function add(elements: readonly CoverElement[]): boolean {
    editor.settle();
    const problem = roomProblem(composition(), elements);
    if (problem) {
      editor.notify(problem, "error");
      return false;
    }
    commit((current) => addLayers(current, elements), elements.map((element) => element.id));
    return true;
  }

  /** Copies the selection to the system clipboard: with the data of a copy event, or by asking the browser for one. */
  function copy(data?: DataTransfer): boolean {
    const elements = [...selectedLayers(get())].sort((a, b) => a.zIndex - b.zIndex);
    if (!elements.length) return false;
    const clipboard = { scope: scopeKey(), elements: structuredClone(elements) };
    const fill = (target: DataTransfer) => {
      target.setData(COVER_CLIPBOARD_TYPE, writeClipboard(clipboard));
      target.setData("text/plain", plainText(elements));
    };
    if (data) fill(data);
    copied = { ...clipboard, pasted: 0, current: data ? true : copyToSystem(fill) };
    return true;
  }

  function paste(clipboard: CoverClipboard | null = copied) {
    if (!clipboard) return;
    const elements = usableIn(clipboard, scopeKey());
    if (!elements.length) return editor.notify("Images from another workspace cannot be pasted here.", "error");
    if (elements.length < clipboard.elements.length) editor.notify("Images from another workspace were left out.");
    // Each paste lands a little further on, starting in place when the originals are gone.
    const present = elements.some((element) => findLayer(composition(), element.id));
    const steps = copied && JSON.stringify(copied.elements) === JSON.stringify(clipboard.elements) ? copied.pasted : 0;
    const offset = 5 * (steps + (present ? 1 : 0));
    if (add(withoutTitleRoles(composition(), copyLayers(elements, { x: offset, y: offset }))) && copied) copied.pasted += 1;
  }
  function pasteText(text: string) {
    add([newText(get().policy, composition(), "body", text.slice(0, 5000))]);
  }

  /** A title style, with the text it pushes away in colors that read in their new place. */
  function withPushedText(make: (policy: Policy, composition: CoverComposition) => CoverComposition) {
    return (policy: Policy, before: CoverComposition) => {
      const after = make(policy, before);
      return editor.settlePushed(policy, before, after, titleParts(after).map((part) => part.id));
    };
  }

  function remove() {
    const ids = unlocked();
    if (!ids.length) {
      if (get().selection.length) editor.notify("This layer is locked. Unlock it to delete it.");
      return;
    }
    commit((current) => removeLayers(current, ids), []);
  }

  return {
    add,
    copy,
    remove,
    cut(data?: DataTransfer) {
      if (copy(data)) remove();
    },
    paste,
    pasteText,
    /** Paste from a menu, which gets no clipboard data: the layers copied last, or whatever was copied after them. */
    async pasteLatest(placeImages: (files: File[]) => void) {
      if (copied?.current) return paste();
      const found = await readSystem();
      if (!found) return editor.notify("The browser did not let this menu read the clipboard. Press Ctrl V to paste.");
      if (found.files.length) return placeImages(found.files);
      if (copied && found.text === plainText(copied.elements).trim()) return paste();
      if (found.text) return pasteText(found.text);
      editor.notify("There is nothing to paste.");
    },
    duplicate() {
      const elements = selectedLayers(get());
      if (elements.length) add(withoutTitleRoles(composition(), copyLayers(elements, { x: 5, y: 5 })));
    },

    withPushedText,
    /** Sets the title in another style, as one undo step, and keeps it selected. */
    letterTitle(make: (policy: Policy, composition: CoverComposition) => CoverComposition) {
      editor.rest();
      const { policy, history: { present: { composition: before } }, selection } = get();
      const after = withPushedText(make)(policy, before);
      if (after === before) {
        return editor.notify(titleLocked(before) ? "The title is locked. Unlock it to change its style." : "There is no room for the layers of this style. Delete some layers first.", "error");
      }
      commit(() => after, titleSelection(before, after, selection));
    },
    /** The same for other texts, or for the title with other texts. What was selected stays selected. */
    styleText(target: CoverTextTarget, make: (policy: Policy, composition: CoverComposition) => CoverComposition) {
      editor.rest();
      const { policy, history: { present: { composition: present } }, selection } = get();
      const before = styleSource(get(), target);
      const after = make(policy, before);
      if (after === before) return editor.notify("This style does not fit here. Unlock the text or give it more room first.", "error");
      const title = new Set(titleParts(present).map((part) => part.id));
      const parts = selection.filter((id) => title.has(id));
      editor.restyle(coverTargetKey(target), before, after, parts.length ? [...titleSelection(present, after, parts), ...selection.filter((id) => !title.has(id))] : selection);
    },
    unlock(ids: readonly string[]) {
      commit((current) => mapLayers(current, ids, (element) => element.locked ? { ...element, locked: false } : element));
    },

    selectAll() {
      editor.select(stackOf(composition()).filter(isReachable).map((element) => element.id));
    },
    /** The next layer up or down the stack, and round again from the other end. */
    cycle(step: 1 | -1) {
      const units: string[][] = [];
      for (const element of stackOf(composition()).filter(isReachable)) {
        if (!units.some((unit) => unit.includes(element.id))) units.push(withGroups(composition(), [element.id]));
      }
      const { selection } = get();
      const current = units.findIndex((unit) => unit.some((id) => selection.includes(id)));
      const next = current < 0 ? (step === 1 ? 0 : units.length - 1) : (current + step + units.length) % units.length;
      if (units[next]) editor.select(units[next]);
    },

    nudge(by: Point) {
      const ids = unlocked();
      if (ids.length) adjust(`nudge:${ids.join()}`, (current) => moveLayers(current, ids, by));
    },
    align(edge: AlignEdge) {
      const ids = get().selection;
      commit((current) => unitCount(current, ids) > 1 ? alignTogether(current, ids, edge) : alignToPage(current, ids, edge));
    },
    alignPage(edge: AlignEdge) {
      commit((current) => alignToPage(current, get().selection, edge));
    },
    distribute(axis: "x" | "y") {
      commit((current) => distribute(current, get().selection, axis));
    },
    order(move: StackMove) {
      commit((current) => moveInStack(current, get().selection, move));
    },
    reorder(ids: readonly string[], belowId: string | null) {
      commit((current) => moveAbove(current, ids, belowId));
    },
    toggleGroup() {
      const ids = get().selection;
      commit((current) => isWholeGroup(current, ids) ? ungroupLayers(current, ids) : groupLayers(current, ids));
    },
    group() {
      commit((current) => groupLayers(current, get().selection));
    },
    ungroup() {
      commit((current) => ungroupLayers(current, get().selection));
    },

    change(ids: readonly string[], patch: Partial<CoverElement>) {
      commit((current) => mapLayers(current, ids, (element) => ({ ...element, ...patch }) as CoverElement));
    },
    /** Puts another picture in a logo layer, or the company logo again. The plate made for the logo takes the new shape. */
    changeLogo(id: string, asset?: PlacedAsset) {
      const { companyLogo, logoPalette } = get().policy.company;
      if (asset) rememberLogoSize(asset.assetId, asset);
      const shapeOf = (assetId?: string) => assetId || !logoPalette?.mark ? knownLogoSize(assetId || companyLogo) : logoPalette.mark;
      commit((current) => {
        const logo = findLayer(current, id);
        if (logo?.type !== "logo") return current;
        const plate = plateBehind(current.elements, logo, shapeOf(logo.assetId), shapeOf(asset?.assetId));
        return mapLayers(current, plate ? [id, plate.id] : [id], (element) => element.id === id ? { ...logo, assetId: asset?.assetId } : plate!);
      });
    },
    toggleLock(ids: readonly string[] = get().selection) {
      const locked = findLayers(composition(), ids).some((element) => !element.locked);
      commit((current) => mapLayers(current, ids, (element) => ({ ...element, locked })));
    },
    toggleVisible(ids: readonly string[] = get().selection) {
      const visible = !findLayers(composition(), ids).some((element) => element.visible);
      commit((current) => mapLayers(current, ids, (element) => ({ ...element, visible })));
    },
    rename(id: string, name: string) {
      commit((current) => mapLayers(current, [id], (element) =>
        name.trim() ? { ...element, name: name.trim().slice(0, 80) } : without(element, "name")));
    },
    link(id: string, content: CoverTextContent) {
      editor.commitText([id], (element) => ({ ...element, content }));
    },

    /** Undoes typing over a linked text: the link comes back with its label and date style. */
    linkAgain(id: string) {
      const element = findLayer(composition(), id);
      const content = element && formerLink(get(), element);
      if (content) editor.commitText([id], (current) => ({ ...current, content }));
    },
    /** A new date for the whole policy. Says so when a review date had to go with it. */
    setPolicyDate(binding: "effectiveDate" | "nextReview", date: string) {
      const before = get().policy.company;
      editor.adjustValue(binding, date);
      editor.settle();
      const { lastReviewDate, reviewDate } = get().policy.company;
      const cleared = binding !== "effectiveDate" ? [] : [before.lastReviewDate && !lastReviewDate ? "last review" : "", before.reviewDate && !reviewDate ? "next review" : ""].filter(Boolean);
      if (cleared.length) editor.notify(`The ${cleared.join(" and ")} came before the new effective date, so ${cleared.length > 1 ? "they were" : "it was"} cleared.`);
    },

    addText(kind: TextStarter) {
      const element = newText(get().policy, composition(), kind);
      if (add([element])) editor.startEditing(element.id, true);
    },
    addLinked(binding: CoverBinding) {
      add([newLinkedText(get().policy, composition(), binding)]);
    },
    addMissingDetails() {
      add(missingDetails(get().policy, composition()));
    },
    addDetailsBlock() {
      add(newDetailsBlock(get().policy, composition()));
    },
    addShape(shape: CoverShapeKind) {
      add([newShape(get().policy, composition(), shape)]);
    },
    addLogo() {
      if (!get().policy.company.companyLogo) return editor.notify("Add a company logo in Company details first, or upload an image.");
      add([newLogo(get().policy, composition())]);
    },
    addImage(asset: PlacedAsset, at?: Point) {
      add([newImage(composition(), asset, at)]);
    },

    changeBackground(patch: Partial<CoverComposition["background"]>) {
      commit((current) => withBackground(current, patch));
    },
    /** The background picture becomes a layer at the same place, under all others. */
    backgroundToLayer() {
      editor.settle();
      const { background } = composition();
      const picture = pictureLayer(background);
      if (!picture) return;
      const { overlay } = background;
      // The tint belongs over the picture. Shapes have no see-through gradient, so a fading one cannot come along.
      const tint: CoverShapeElement | null = overlay && overlay.from === "full" && overlay.opacity ? pageTint(overlay) : null;
      const added = tint ? [picture, tint] : [picture];
      const problem = roomProblem(composition(), added);
      if (problem) return editor.notify(problem, "error");
      commit((current) => moveInStack(addLayers(withBackground(current, { assetId: undefined, overlay: undefined }), added), added.map(({ id }) => id), "back"), [picture.id]);
      if (tint) editor.notify("The tint is now a locked layer over the picture.");
      else if (overlay?.opacity) editor.notify("The fading tint only works on a background, so it was taken off. Undo brings it back.");
    },
    layerToBackground(id: string) {
      const picture = findLayer(composition(), id);
      if (picture?.type !== "image") return;
      const replaced = composition().background.assetId;
      // On the page a turned, faded or cropped picture has its own box; as the background it fills the page.
      commit((current) => withBackground(removeLayers(current, [id]), { assetId: picture.assetId, fit: fillsPage(picture) ? picture.fit : "cover", focalPoint: picture.focalPoint }), []);
      if (replaced && replaced !== picture.assetId) editor.notify("It took the place of the background picture. Undo brings that back.");
    },
    adjustBackground(key: string, patch: Partial<CoverComposition["background"]>) {
      adjust(`background:${key}`, (current) => ({ ...current, background: { ...current.background, ...patch } }));
    },

    /** Uses a design or a saved cover for the cover being edited. */
    applyDesign(design: CoverComposition) {
      const authored = toAuthoredCover(get().policy, design);
      const { slot, composition: { madeFrom } } = get().history.present;
      editor.replace({ slot, standard: false, composition: withPrintedText(get().policy, slot === "ai" && madeFrom ? { ...authored, madeFrom } : authored) });
    },
    /** Sets the text of an AI cover in another layout. It is an AI cover with the same picture before and after. */
    applyLayout(composition: CoverComposition, layout?: CoverDoc["layout"]) {
      editor.replace({ slot: get().history.present.slot, standard: false, composition: withPrintedText(get().policy, composition), ...(layout ? { layout } : {}) });
    },
    /** Back to the cover the template draws. An AI cover stays in its own place, also without its picture. */
    useTemplateDefault() {
      const { slot, composition: { madeFrom } } = get().history.present;
      const doc = standardDoc(get().policy, slot);
      editor.replace(slot === "ai" ? { ...doc, layout: { designId: TEMPLATE_LAYOUT_ID }, composition: { ...doc.composition, ...(madeFrom ? { madeFrom } : {}) } } : doc);
    },
  };
}

function withBackground(current: CoverComposition, patch: Partial<CoverComposition["background"]>): CoverComposition {
  return {
    ...current,
    background: { ...current.background, ...patch },
    // This group stands in for a photo and would cover a real one.
    elements: patch.assetId && current.elements.some((element) => element.groupId === PHOTO_STAND_IN && element.visible)
      ? current.elements.map((element) => element.groupId === PHOTO_STAND_IN ? { ...element, visible: false } : element)
      : current.elements,
  };
}

/** Text whose lines run past the page, which would be cut off in print. */
export function runsOffPage(policy: Parameters<typeof toAuthoredCover>[0], element: CoverElement): boolean {
  if (element.type !== "text" || element.rotation) return false;
  const { contentHeightMm } = textLayout(policy, element);
  return element.y < 0 || element.y + Math.max(contentHeightMm, 0) > 297.2;
}
