"use client";

import * as React from "react";
import { Trash2 } from "lucide-react";
import { CoverPage } from "@/components/policy/cover-layers";
import { toAuthoredCover } from "@/lib/authored-cover";
import { coverGallery, type CoverGalleryDesign } from "@/lib/cover-gallery";
import { TEMPLATE_LAYOUT_ID, pictureCover, pictureGround, pictureLayouts, savedOnPicture, type PictureCover, type PictureLayout } from "@/lib/cover-gallery/on-picture";
import type { CoverComposition } from "@/lib/types";
import { useEditor, useTools } from "../context";
import { IconButton } from "../fields";
import { useCoverGround } from "../ground";
import { useSavedCovers, type SavedCover } from "../saved-covers";
import styles from "../cover-editor.module.css";

/** Without a composition it is still being laid out. */
const Thumbnail = React.memo(function Thumbnail({ composition }: { composition?: CoverComposition }) {
  const { assetScope } = useTools();
  const policy = React.useDeferredValue(useEditor((state) => state.policy));
  if (!composition) return <span className={`${styles.thumb} ${styles.thumbWaiting}`} aria-hidden="true" />;
  return <span className={styles.thumb} aria-hidden="true"><CoverPage composition={composition} policy={policy} assetScope={assetScope} thumbnail /></span>;
});

function DesignCard({ name, selected, composition, onClick, children }: { name: string; selected?: boolean; composition?: CoverComposition; onClick: () => void; children?: React.ReactNode }) {
  return (
    <li className={styles.designItem}>
      <button type="button" className={styles.designCard} aria-label={`Use ${name}`} aria-pressed={selected} disabled={!composition} onClick={onClick}>
        <Thumbnail composition={composition} />
        <span className={styles.designName}>{name}</span>
      </button>
      {children}
    </li>
  );
}

const NOT_YET = (cover: SavedCover) => cover.composition;

type Swatches = CoverGalleryDesign["palettes"];

function Palettes({ palettes, value, onChange }: { palettes: Swatches; value?: string; onChange: (id: string) => void }) {
  return (
    <div role="radiogroup" aria-label="Design colors" className={styles.palettes}>
      {palettes.map((palette) => (
        <button key={palette.id} type="button" role="radio" aria-checked={palette.id === value} aria-label={palette.name} title={palette.name} className={styles.palette} onClick={() => onChange(palette.id)}>
          {palette.swatches.map((color, index) => <span key={index} style={{ background: color }} />)}
        </button>
      ))}
    </div>
  );
}

/** On an AI cover the designs are layouts for its picture, which stays. */
export function DesignsPanel() {
  const policy = React.useDeferredValue(useEditor((state) => state.policy));
  const slot = useEditor((state) => state.history.present.slot);
  const composition = useEditor((state) => state.history.present.composition);
  const key = React.useMemo(() => {
    const cover = slot === "ai" ? pictureCover(policy, composition) : undefined;
    return cover ? JSON.stringify(cover) : null;
  }, [slot, policy, composition]);
  // Only another picture or title makes other layouts, not every change to the cover.
  const cover = React.useMemo(() => key ? JSON.parse(key) as PictureCover : null, [key]);
  if (!cover) return <TemplateDesigns />;
  return <PictureDesigns key={JSON.stringify([cover.background, cover.base])} cover={cover} />;
}

/** Lays out one card after the other, so the page answers in between, and none while something is dragged. */
function useBuilt<T extends { id: string }>(items: readonly T[] | null, build: (item: T) => CoverComposition): Readonly<Record<string, CoverComposition>> {
  const { editor } = useTools();
  const [built, setBuilt] = React.useState<Readonly<Record<string, CoverComposition>>>({});
  React.useEffect(() => {
    if (!items?.length) return;
    let index = 0;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      if (editor.get().gesture) return void (timer = setTimeout(next, 100));
      const item = items[index];
      const composition = build(item);
      setBuilt((current) => ({ ...current, [item.id]: composition }));
      index += 1;
      if (index < items.length) timer = setTimeout(next, 0);
    };
    timer = setTimeout(next, 0);
    return () => clearTimeout(timer);
  }, [editor, items, build]);
  return built;
}

function PictureDesigns({ cover }: { cover: PictureCover }) {
  const { editor, commands, assetScope } = useTools();
  const policy = React.useDeferredValue(useEditor((state) => state.policy));
  const layout = useEditor((state) => state.history.present.layout);
  const page = React.useMemo(() => pictureGround(cover), [cover]);
  const { ground, loading } = useCoverGround(policy, page, assetScope, { layers: true });
  const layouts = React.useMemo(() => loading ? null : pictureLayouts(policy, cover, ground, editor.opened), [loading, policy, cover, ground, editor]);
  const [chosen, setChosen] = React.useState<string | undefined>(layout?.paletteId);
  const palettes = React.useMemo(() => coverGallery(policy)[0]?.palettes ?? [], [policy]);
  const paletteId = chosen ?? palettes[0]?.id;
  const built = useBuilt(layouts, React.useCallback((item: PictureLayout) => item.build(paletteId), [paletteId]));
  const lay = React.useCallback(({ composition }: SavedCover) => composition.sourceTemplateId === "ai-generated" && composition.background.assetId
    ? toAuthoredCover(policy, composition)
    : savedOnPicture(policy, cover, ground, editor.opened, composition), [policy, cover, ground, editor]);

  const apply = (item: PictureLayout, palette = paletteId) => commands.applyLayout(item.build(palette), { designId: item.id, paletteId: palette });
  const use = (id: string) => {
    const item = layouts?.find((entry) => entry.id === id);
    if (item) apply(item);
  };
  const [template, ...designs] = layouts ?? [];
  const cards = designs.length ? designs : coverGallery(policy);
  return (
    <div className={styles.panelBody}>
      <button type="button" className={styles.templateCard} aria-label="Use Template layout" aria-pressed={layout?.designId === TEMPLATE_LAYOUT_ID} disabled={!template} onClick={() => use(TEMPLATE_LAYOUT_ID)}>
        <Thumbnail composition={built[TEMPLATE_LAYOUT_ID]} />
        <span className={styles.templateText}><strong>Template layout</strong><span>The template’s text layout on your AI picture.</span></span>
      </button>
      <h3 className={styles.panelTitle}>Ready-made designs</h3>
      <Palettes palettes={palettes} value={paletteId} onChange={(id) => {
        setChosen(id);
        // Trying colors on a design that was just applied should change the page as well.
        const current = layouts?.find((item) => item.id === layout?.designId && item.id !== TEMPLATE_LAYOUT_ID);
        if (current) apply(current, id);
      }} />
      <ul className={styles.designGrid} aria-busy={loading}>
        {cards.map(({ id, name }) => <DesignCard key={id} name={name} selected={layout?.designId === id} composition={built[id]} onClick={() => use(id)} />)}
      </ul>
      <SavedCovers lay={loading ? null : lay} use={(composition) => commands.applyLayout(cover.madeFrom ? { ...composition, madeFrom: cover.madeFrom } : composition)} />
    </div>
  );
}

function TemplateDesigns() {
  const { commands } = useTools();
  // Every design is laid out again for a new company name, which must not slow down typing it.
  const policy = React.useDeferredValue(useEditor((state) => state.policy));
  const standard = useEditor(({ history: { present } }) => present.standard || present.layout?.designId === TEMPLATE_LAYOUT_ID);
  const designs = React.useMemo(() => coverGallery(policy), [policy]);
  const palettes = designs[0]?.palettes ?? [];
  const [paletteId, setPaletteId] = React.useState<string | undefined>(palettes[0]?.id);
  const [used, setUsed] = React.useState<string | null>(null);
  const template = React.useMemo(() => toAuthoredCover(policy), [policy]);
  const built = React.useMemo(() => designs.map((design) => ({ design, composition: design.build(paletteId) })), [designs, paletteId]);
  // Trying colours on a design that was just applied should change the page as well.
  const applied = useEditor((state) => used !== null && state.history.present.composition.sourceTemplateId === `design:${used}`);

  const lay = React.useCallback(({ composition }: SavedCover) => toAuthoredCover(policy, composition), [policy]);

  const apply = (design: CoverGalleryDesign, palette = paletteId) => {
    commands.applyDesign(design.build(palette));
    setUsed(design.id);
  };
  return (
    <div className={styles.panelBody}>
      <button type="button" className={styles.templateCard} aria-label="Use Template default" aria-pressed={standard} onClick={() => { commands.useTemplateDefault(); setUsed(null); }}>
        <Thumbnail composition={template} />
        <span className={styles.templateText}><strong>Template default</strong><span>The cover this template prints without any changes.</span></span>
      </button>
      <h3 className={styles.panelTitle}>Ready-made designs</h3>
      <Palettes palettes={palettes} value={paletteId} onChange={(id) => {
        setPaletteId(id);
        const current = applied ? designs.find((design) => design.id === used) : undefined;
        if (current) apply(current, id);
      }} />
      <ul className={styles.designGrid}>
        {built.map(({ design, composition }) => <DesignCard key={design.id} name={design.name} selected={applied && design.id === used} composition={composition} onClick={() => apply(design)} />)}
      </ul>
      <SavedCovers lay={lay} use={commands.applyDesign} />
    </div>
  );
}

/** `lay` shows a saved cover as it will be on this one, null while that cannot be said yet. */
function SavedCovers({ lay, use }: { lay: ((cover: SavedCover) => CoverComposition) | null; use: (composition: CoverComposition) => void }) {
  const { editor } = useTools();
  const policy = React.useDeferredValue(useEditor((state) => state.policy));
  const { covers, loading, problem, save, remove } = useSavedCovers();
  const [naming, setNaming] = React.useState(false);
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [deleting, setDeleting] = React.useState<string | null>(null);
  const previews = useBuilt(lay && covers, lay ?? NOT_YET);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || busy) return;
    editor.settle();
    setBusy(true);
    const saved = await save(name.trim(), editor.get().history.present.composition, policy.policyType);
    setBusy(false);
    if (!saved) return editor.notify("The cover could not be saved. Try again.", "error");
    setNaming(false);
    setName("");
    editor.notify("Cover saved for your organization.");
  };
  return (
    <>
      <h3 className={styles.panelTitle}>Saved covers</h3>
      {naming ? (
        <form onSubmit={submit} className={styles.inlineForm}>
          <label className={styles.fieldLabel} htmlFor="cover-save-name">Name</label>
          <input id="cover-save-name" autoFocus maxLength={80} value={name} onChange={(event) => setName(event.target.value)} className={styles.textInput}
            onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setNaming(false); } }} />
          <div className={styles.buttonRow}>
            <button type="submit" disabled={!name.trim() || busy} className={styles.primaryButton}>{busy ? "Saving…" : "Save"}</button>
            <button type="button" className={styles.quietButton} onClick={() => setNaming(false)}>Cancel</button>
          </div>
        </form>
      ) : <button type="button" className={styles.wideButton} onClick={() => setNaming(true)}>Save this cover</button>}
      {problem ? <p role="alert" className={styles.problem}>{problem}</p> : null}
      {loading ? <p className={styles.quietText}>Loading saved covers…</p> : null}
      {!loading && !problem && !covers.length ? <p className={styles.quietText}>Covers you save here can be used in any policy of your organization.</p> : null}
      <ul className={styles.designGrid}>
        {covers.map((cover) => (
          <DesignCard key={cover.id} name={cover.name} composition={previews[cover.id]} onClick={() => use(previews[cover.id])}>
            {cover.canDelete ? (deleting === cover.id ? (
              <div className={styles.confirmDelete}>
                <span>Delete for everyone?</span>
                <span className={styles.buttonRow}>
                  <button type="button" autoFocus className={styles.dangerButton} onClick={async () => {
                    setDeleting(null);
                    if (!await remove(cover.id)) editor.notify("The saved cover could not be deleted. Try again.", "error");
                  }}>Delete</button>
                  <button type="button" className={styles.quietButton} onClick={() => setDeleting(null)}>Keep</button>
                </span>
              </div>
            ) : <IconButton label={`Delete ${cover.name}`} side="top" tone="danger" className={styles.cardDelete} onClick={() => setDeleting(cover.id)}><Trash2 size={14} aria-hidden="true" /></IconButton>) : null}
          </DesignCard>
        ))}
      </ul>
    </>
  );
}

