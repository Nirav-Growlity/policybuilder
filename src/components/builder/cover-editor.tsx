"use client";

import * as React from "react";
import { Tooltip } from "radix-ui";
import { Images, Layers, LayoutTemplate, Plus, SlidersHorizontal, X } from "lucide-react";
import { clsx } from "clsx";
import { toAuthoredCover } from "@/lib/authored-cover";
import { policyCraftScopeKey, policyCraftUrl, usePolicyCraftScope } from "@/lib/policycraft-client-scope";
import { coverOrigin } from "@/lib/kept-ai-covers";
import { knownLogoSize, measureLogo } from "@/lib/logo-artwork";
import { savePendingChanges } from "@/lib/policycraft-navigation-flush";
import type { CoverComposition, Policy } from "@/lib/types";
import { coverAssetSource } from "@/components/policy/cover-layers";
import { Canvas } from "./cover-editor/canvas";
import { createCommands } from "./cover-editor/commands";
import { EditorProvider, useEditor, useTools, type EditorTools } from "./cover-editor/context";
import { LeaveDialog, ShortcutsDialog } from "./cover-editor/dialogs";
import { standardDoc, withPrintedText } from "./cover-editor/documents";
import { createCoverEditor, type EditorPanel } from "./cover-editor/editor-store";
import { useCoverGround } from "./cover-editor/ground";
import { Inspector } from "./cover-editor/inspector/inspector";
import { createJobs } from "./cover-editor/jobs";
import { attachKeyboard } from "./cover-editor/keyboard";
import { createLettering } from "./cover-editor/lettering";
import { saveBeforeBack } from "./cover-editor/leaving";
import { AddPanel } from "./cover-editor/panels/add-panel";
import { DesignsPanel } from "./cover-editor/panels/designs-panel";
import { LayersPanel } from "./cover-editor/panels/layers-panel";
import { UploadsPanel } from "./cover-editor/panels/uploads-panel";
import type { PolicyValues } from "./cover-editor/policy-values";
import type { PlacedAsset } from "./cover-editor/starters";
import { keepStored } from "./cover-editor/storing";
import { TopBar } from "./cover-editor/top-bar";
import { uploadCoverImage } from "./cover-editor/uploads";
import { createView } from "./cover-editor/view";
import { chosenFields, coverFields, createCoverWriter, sameDoc, settledComposition, type CoverDoc, type CoverSlot, type CoverSnapshot } from "./cover-editor-state";
import { coverSaveStatus, SaveStatusContext, type Storing } from "./save-status";
import styles from "./cover-editor/cover-editor.module.css";

/** The standard cover as layers, for a policy without a cover of its own. */
export const createInitialCoverComposition = (policy: Policy): CoverComposition => toAuthoredCover(policy);
/** Any saved cover, ready to edit. */
export const prepareCoverEditorComposition = (policy: Policy, composition?: CoverComposition): CoverComposition => toAuthoredCover(policy, composition);

export type CoverEditorProps = {
  policy: Policy;
  slot: CoverSlot;
  /** The cover to open; without one it starts from the template's own cover. */
  composition?: CoverComposition;
  /** `composition` is what the policy has now, not a cover from the library. */
  stored: boolean;
  /**
   * Called with every change, and every now and then while one is in progress; the caller stores it.
   * `change` gives the cover fields to change on the policy as it is by then.
   * `values` are the policy's own details changed from here, empty while there are none.
   */
  onWrite: (change: (current: CoverSnapshot) => Partial<CoverSnapshot>, values: PolicyValues) => void;
  onClose: () => void;
  /** Where closing leads, for the name of the back button. */
  backTo?: "design" | "review";
};

const PANELS: { id: EditorPanel; label: string; icon: typeof Plus }[] = [
  { id: "designs", label: "Designs", icon: LayoutTemplate },
  { id: "add", label: "Add", icon: Plus },
  { id: "uploads", label: "Uploads", icon: Images },
  { id: "layers", label: "Layers", icon: Layers },
  { id: "edit", label: "Edit", icon: SlidersHorizontal },
];

// Keep in sync with cover-editor.module.css.
const COMPACT_QUERY = "(max-width: 1099px)";
const subscribeCompact = (callback: () => void) => {
  const media = window.matchMedia(COMPACT_QUERY);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
};
const useCompact = () => React.useSyncExternalStore(subscribeCompact, () => window.matchMedia(COMPACT_QUERY).matches, () => false);

const askForLettering = (body: string, signal: AbortSignal) =>
  fetch(policyCraftUrl("/api/policycraft/ai-cover/text-style"), { method: "POST", headers: { "Content-Type": "application/json" }, body, signal, cache: "no-store" });

const currentScopeKey = () => policyCraftScopeKey(usePolicyCraftScope.getState().scope);

function openingDoc(policy: Policy, slot: CoverSlot, composition?: CoverComposition): CoverDoc {
  if (!composition) return standardDoc(policy, slot);
  const opened = withPrintedText(policy, toAuthoredCover(policy, composition));
  // The policy finds the edited cover back by the one it was made from, whatever happens to its picture here.
  return { slot, standard: false, composition: settledComposition(slot === "ai" ? { ...opened, madeFrom: coverOrigin(composition) } : opened) };
}

/** Keeps the page's pixels at hand, for text that a longer title pushes to another part of a picture. */
function PagePixels() {
  const { editor, assetScope } = useTools();
  const policy = useEditor((state) => state.policy);
  const composition = useEditor((state) => state.history.present.composition);
  const { ground } = useCoverGround(policy, composition, assetScope, { layers: true });
  React.useEffect(() => { editor.setGround(ground); }, [editor, ground]);
  return null;
}

/** What Discard goes back to: the start, or the last time the user saved. */
type Baseline = { doc: CoverDoc; stored: boolean; saved: boolean };

/** The standard cover is laid out around the logo as it prints, so the logo's shape is read before anything is placed. */
function useLogoShape(companyLogo: string | undefined): "reading" | "slow" | "ready" {
  const scope = usePolicyCraftScope((state) => state.scope);
  const source = coverAssetSource(companyLogo, scope);
  const [shape, setShape] = React.useState<"reading" | "slow" | "ready">(() => typeof window === "undefined" || !source || knownLogoSize(source) ? "ready" : "reading");
  const ready = shape === "ready";
  React.useEffect(() => {
    if (ready || !source) return undefined;
    let open = true;
    const finish = () => { if (open) setShape("ready"); };
    // A logo that is slow to load does not keep the editor closed.
    const timers = [setTimeout(() => setShape("slow"), 300), setTimeout(finish, 2000)];
    void measureLogo(source).then(finish, finish);
    return () => { open = false; timers.forEach(clearTimeout); };
  }, [ready, source]);
  return shape;
}

export function CoverEditor(props: CoverEditorProps) {
  const shape = useLogoShape(props.policy.company.companyLogo);
  if (shape === "ready") return <OpenCoverEditor {...props} />;
  return shape === "slow" ? <p role="status" className="p-6 text-[13px] text-[var(--pc-muted)]">Opening the cover…</p> : null;
}

function OpenCoverEditor({ policy, slot, composition, stored, onWrite, onClose, backTo = "review" }: CoverEditorProps) {
  const scope = usePolicyCraftScope((state) => state.scope);
  const [opening] = React.useState(() => openingDoc(policy, slot, composition));
  const [baseline, setBaseline] = React.useState<Baseline>({ doc: opening, stored: stored && (slot === "manual" || Boolean(composition)), saved: false });
  const [storing, setStoring] = React.useState<Storing>("done");
  const [finishing, setFinishing] = React.useState(false);
  const [recent, setRecent] = React.useState<PlacedAsset[]>([]);
  const [dialog, setDialog] = React.useState<"shortcuts" | "leave" | null>(null);

  const latest = React.useRef({ baseline, onWrite });
  React.useLayoutEffect(() => { latest.current = { baseline, onWrite }; });

  const [{ editor, view, commands, lettering, writer, jobs }] = React.useState(() => {
    const wide = typeof window !== "undefined" && window.matchMedia("(min-width: 1240px)").matches;
    const editor = createCoverEditor({ doc: opening, policy, panel: wide ? "designs" : null });
    return { editor, view: createView(editor), commands: createCommands(editor, currentScopeKey), lettering: createLettering(editor, currentScopeKey, askForLettering), writer: createCoverWriter(), jobs: createJobs() };
  });

  React.useEffect(() => { editor.updatePolicy(policy); }, [editor, policy]);
  React.useEffect(() => lettering.watch(), [lettering]);
  // Work is stored as it happens, so leaving in any way loses nothing.
  React.useEffect(() => {
    const { flush, stop } = keepStored(editor, (doc) => {
      const { baseline: from, onWrite: write } = latest.current;
      write((covers) => writer.write(covers, sameDoc(doc, from.doc) ? {} : coverFields(doc)), editor.valuesOf(doc));
    });
    const stopBack = saveBeforeBack(window, { flush, onFailure: (cause) => editor.notify(cause instanceof Error ? cause.message : "Could not save this policy. Stay here and try again.", "error") });
    // The builder warns about unsaved work in its own listener, so the last words must be stored before that runs.
    window.addEventListener("beforeunload", flush, true);
    return () => {
      stopBack();
      window.removeEventListener("beforeunload", flush, true);
      // Typing or a slider still in progress is part of the work too.
      editor.rest();
      stop();
    };
  }, [editor, writer]);

  const open = React.useRef(true);
  React.useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  const changed = () => !sameDoc(editor.get().history.present, baseline.doc);

  /** Makes this cover the one the document uses. */
  const store = (): CoverDoc => {
    editor.rest();
    const doc = editor.get().history.present;
    // An older cover nobody changed keeps its own form.
    const same = !changed();
    const fields = same && baseline.stored ? {} : same && slot === "ai" && composition ? { aiCoverComposition: composition } : coverFields(doc);
    onWrite((covers) => writer.write(covers, { ...fields, ...chosenFields(doc) }), editor.valuesOf(doc));
    writer.keep();
    return doc;
  };
  const saves = React.useRef(0);
  const save = () => {
    setBaseline({ doc: store(), stored: true, saved: true });
    saves.current += 1;
    const turn = saves.current;
    setStoring("now");
    void savePendingChanges().then(() => {
      if (turn === saves.current) setStoring("done");
    }, (cause) => {
      if (turn !== saves.current || !open.current) return;
      setStoring("failed");
      if (cause instanceof Error && /conflict|another window/.test(cause.message)) return editor.notify("This policy changed in another window. Reload it before continuing.", "error");
      editor.notify("The cover could not be saved. Check your connection, then save again.", "error");
      // Hands it back to the builder's own saving, which tries again and shows in the header how that goes.
      latest.current.onWrite(() => ({}), {});
    });
  };
  /** Waits for uploads first: their pictures belong to the cover. If one fails, the editor stays open and says so. */
  const done = async () => {
    setDialog(null);
    if (finishing) return;
    if (jobs.busy()) {
      setFinishing(true);
      const fine = await jobs.finished();
      if (!open.current) return;
      setFinishing(false);
      if (!fine) return;
    }
    store();
    onClose();
  };
  const leave = () => {
    editor.rest();
    if (changed() || jobs.busy()) setDialog("leave");
    else onClose();
  };

  const uploadImage = React.useCallback<EditorTools["uploadImage"]>((file, place) => jobs.add((async () => {
    const key = currentScopeKey();
    const name = file.name || "image";
    editor.set((state) => ({ uploading: [...state.uploading, name] }));
    try {
      const { embedded, ...asset } = await uploadCoverImage(file, usePolicyCraftScope.getState().scope);
      if (currentScopeKey() !== key) return false;
      if (embedded) editor.notify("The image library is unavailable, so a smaller copy is kept inside this policy.");
      setRecent((assets) => [asset, ...assets]);
      await editor.whenIdle();
      place(asset);
      return true;
    } catch (cause) {
      editor.notify(cause instanceof Error ? cause.message : "The image could not be uploaded.", "error");
      return false;
    } finally {
      editor.set((state) => ({ uploading: state.uploading.filter((_, index) => index !== state.uploading.indexOf(name)) }));
    }
  })()), [editor, jobs]);

  const placeImages = React.useCallback<EditorTools["placeImages"]>((files, at) => {
    void jobs.add((async () => {
      let fine = true;
      for (const [index, file] of files.entries()) {
        fine = await uploadImage(file, (asset) => commands.addImage(asset, at && { x: at.x + index * 5, y: at.y + index * 5 })) && fine;
      }
      return fine;
    })());
  }, [commands, jobs, uploadImage]);

  const openShortcuts = React.useCallback(() => setDialog("shortcuts"), []);
  const keyboard = React.useRef({ editor, commands, view, save, openShortcuts, placeImages });
  React.useLayoutEffect(() => { keyboard.current = { editor, commands, view, save, openShortcuts, placeImages }; });
  React.useEffect(() => attachKeyboard(() => keyboard.current), []);
  React.useEffect(() => view.focus(), [view]);

  const tools: EditorTools = { editor, commands, view, lettering, assetScope: scope, placeImages, uploadImage, save, openShortcuts };
  return (
    <EditorProvider value={tools}>
      <PagePixels />
      <Tooltip.Provider delayDuration={450} skipDelayDuration={250}>
        <Workspace recent={recent} baseline={baseline} storing={storing} finishing={finishing} backTo={backTo} onBack={leave} onDone={() => void done()} />
        {dialog === "shortcuts" ? <ShortcutsDialog onClose={() => setDialog(null)} /> : null}
        {dialog === "leave" ? <LeaveDialog saved={baseline.saved} onStay={() => setDialog(null)} onKeep={() => void done()} onDiscard={() => {
          onWrite((covers) => writer.write(covers, {}), editor.valuesOf(baseline.doc));
          onClose();
        }} /> : null}
      </Tooltip.Provider>
    </EditorProvider>
  );
}

function Workspace({ recent, baseline, storing, finishing, backTo, onBack, onDone }: { recent: PlacedAsset[]; baseline: Baseline; storing: Storing; finishing: boolean; backTo: "design" | "review"; onBack: () => void; onDone: () => void }) {
  const { editor } = useTools();
  const header = React.useContext(SaveStatusContext);
  const { dropping, handlers } = useImageDrop();
  const compact = useCompact();
  const preview = useEditor((state) => state.preview);
  const chosen = useEditor((state) => state.panel);
  const present = useEditor((state) => state.history.present);
  const changed = React.useMemo(() => !sameDoc(present, baseline.doc), [present, baseline.doc]);
  const selected = useEditor((state) => state.selection.length > 0);
  // Wide windows have room for the inspector, so "Edit" is only a tab on small ones.
  const panel = preview || (!compact && chosen === "edit") ? null : chosen;
  const tabs = compact ? PANELS : PANELS.filter(({ id }) => id !== "edit");
  const label = PANELS.find(({ id }) => id === panel)?.label;

  return (
    <section data-cover-editor aria-label="Cover editor" className={styles.editor} data-compact={compact || undefined} {...handlers}>
      <TopBar status={coverSaveStatus({ changed, saved: baseline.saved, storing, header })} finishing={finishing} backTo={backTo} onBack={onBack} onDone={onDone} />
      <div className={styles.body}>
        {preview ? null : (
          <nav aria-label="Cover tools" className={styles.rail}>
            {tabs.map(({ id, label: name, icon: Icon }) => (
              <button key={id} type="button" aria-expanded={panel === id} aria-controls="cover-panel" className={clsx(styles.railTab, id === "edit" && selected && styles.railTabReady)}
                onClick={() => editor.set({ panel: panel === id ? null : id })}>
                <Icon size={18} strokeWidth={1.8} aria-hidden="true" /><span>{name}</span>
              </button>
            ))}
          </nav>
        )}
        {panel ? (
          <aside id="cover-panel" data-cover-panel={panel} aria-label={label} className={styles.panel}>
            {panel === "edit" ? null : <header className={styles.panelHead}><h2>{label}</h2></header>}
            <button type="button" aria-label={`Close ${label}`} className={clsx(styles.iconButton, styles.panelClose)} onClick={() => editor.set({ panel: null })}><X size={16} aria-hidden="true" /></button>
            <div className={styles.panelScroll} data-studio-scroll>
              {panel === "designs" ? <DesignsPanel /> : null}
              {panel === "add" ? <AddPanel /> : null}
              {panel === "uploads" ? <UploadsPanel recent={recent} /> : null}
              {panel === "layers" ? <LayersPanel /> : null}
              {panel === "edit" ? <Inspector /> : null}
            </div>
          </aside>
        ) : null}
        <div className={styles.centre}>
          <Canvas />
          {dropping ? <div className={styles.dropHint} aria-hidden="true">Drop images to place them on the page</div> : null}
          <Notice />
          {preview ? <button type="button" className={styles.previewExit} onClick={() => editor.set({ preview: false })}>Back to editing</button> : null}
        </div>
        {compact || preview ? null : <aside data-cover-inspector aria-label="Settings" className={styles.inspector}><div className={styles.panelScroll} data-studio-scroll><Inspector /></div></aside>}
      </div>
    </section>
  );
}

/** The builder treats dropped files as Word documents; anywhere in the editor they are pictures. */
function useImageDrop() {
  const { view, placeImages } = useTools();
  const [dropping, setDropping] = React.useState(false);
  const depth = React.useRef(0);
  /** Whether the drag carries files; the builder does not see it then. */
  const takes = (event: React.DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
  const handlers = {
    onDragEnter: (event: React.DragEvent) => {
      if (!takes(event)) return;
      depth.current += 1;
      setDropping(true);
    },
    onDragOver: (event: React.DragEvent) => {
      if (takes(event)) event.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (event: React.DragEvent) => {
      if (!takes(event)) return;
      depth.current -= 1;
      if (depth.current <= 0) setDropping(false);
    },
    // In the capture phase, because the drop zone in Uploads keeps its own drops to itself.
    onDropCapture: () => {
      depth.current = 0;
      setDropping(false);
    },
    onDrop: (event: React.DragEvent) => {
      if (!takes(event)) return;
      const onCanvas = event.target instanceof Element && event.target.closest("[data-cover-canvas]");
      placeImages([...event.dataTransfer.files], onCanvas ? view.pagePoint({ x: event.clientX, y: event.clientY }) : undefined);
    },
  };
  return { dropping, handlers };
}

function Notice() {
  const { editor } = useTools();
  // An Undo button takes back the last step, so it goes when there is a newer one.
  const notice = useEditor((state) => state.notice?.step && state.notice.step !== state.history.present ? null : state.notice);
  React.useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => editor.dismissNotice(notice.id), notice.tone === "error" || notice.step ? 9000 : 5000);
    return () => window.clearTimeout(timer);
  }, [editor, notice]);
  return (
    <div aria-live="polite" className={styles.noticeArea}>
      {notice ? (
        <p key={notice.id} role={notice.tone === "error" ? "alert" : undefined} data-tone={notice.tone} className={styles.noticeStrip}>
          <span>{notice.text}</span>
          {notice.step ? <button type="button" className={styles.noticeAction} onClick={() => {
            editor.rest();
            if (editor.get().history.present === notice.step) editor.undo();
            editor.dismissNotice(notice.id);
          }}>Undo</button> : null}
          <button type="button" aria-label="Dismiss" className={styles.iconButton} onClick={() => editor.dismissNotice(notice.id)}><X size={14} aria-hidden="true" /></button>
        </p>
      ) : null}
    </div>
  );
}
