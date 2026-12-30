"use client";

import * as React from "react";
import {
  AlignCenter, AlignLeft, AlignRight, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, Bold, CaseUpper, Group, Image as ImageIcon, ImageUp, Italic, Layers2, Link2, Lock, Trash2, Underline, Ungroup,
} from "lucide-react";
import { COVER_BINDINGS, COVER_MAX_TEXT_LENGTH, coverFontHasBold, coverTextValue } from "@/lib/cover-composition";
import { coverAssetSource } from "@/components/policy/cover-layers";
import { isTitleOnly } from "@/lib/cover-text-target";
import type { CoverBinding, CoverDateFormat, CoverElement, CoverGradient, CoverImageElement, CoverLogoElement, CoverShapeElement, CoverTextElement } from "@/lib/types";
import { Segmented, Slider, SwitchRow } from "../../design-studio/controls";
import { runsOffPage } from "../commands";
import { useBackground, useEditor, useSelectedLayers, useTools } from "../context";
import { currentComposition, formerLink } from "../editor-store";
import { ChoiceMenu, ColorControl, FieldRow, IconButton, NumberField, Section } from "../fields";
import { BINDING_LABELS, groupName, isWholeGroup, layerName, mapLayers } from "../layers";
import { MISSING_PICTURE, pictureOf } from "../missing-picture";
import { linkedContent } from "../starters";
import { LinkedValue } from "./linked-value";
import { TextStyles } from "../text-styles";
import { textTarget, titleSelected } from "../title-lettering";
import { FONT_MAX_PT, FONT_MIN_PT } from "../transforms";
import { IMAGE_TYPES } from "../uploads";
import { FocalPicker } from "./focal-picker";
import { FontMenu } from "./font-menu";
import { ArrangeSection, GroupPositionSection, PageAlignSection, SizeSection } from "./geometry-section";
import { useSwatches } from "./swatches";
import { printsColor, TextEffects } from "./text-effects";
import styles from "../cover-editor.module.css";

const percent = (value: number) => `${Math.round(value * 100)}%`;
const TYPE_NAMES = { text: "Text", image: "Image", logo: "Logo", shape: "Shape" } as const;

/** What a set of layers agrees on, or null when they differ. */
function shared<T, V>(items: readonly T[], read: (item: T) => V): V | null {
  if (!items.length) return null;
  const first = read(items[0]);
  return items.every((item) => read(item) === first) ? first : null;
}

export function Inspector() {
  const elements = useSelectedLayers();
  const policy = useEditor((state) => state.policy);
  const { commands } = useTools();
  const group = useEditor((state) => isWholeGroup(currentComposition(state), state.selection));
  const styled = useEditor((state) => {
    const target = textTarget(currentComposition(state), state.selection);
    // The Add panel has the same list for the title, and one next to the other says everything twice.
    return target !== null && !(state.panel === "add" && isTitleOnly(target));
  });
  if (!elements.length) return <PageInspector />;
  const [first] = elements;
  const single = elements.length === 1 ? first : null;
  const locked = elements.every((element) => element.locked);
  const count = `${elements.length} layers`;
  const name = single ? layerName(single, policy) : group ? groupName(elements) : count;
  const type = single ? TYPE_NAMES[single.type] : count;
  return (
    <div className={styles.inspectorBody}>
      <header className={styles.inspectorHead}>
        <h2 className={styles.inspectorTitle}>{name}</h2>
        {name !== type ? <span className={styles.inspectorType}>{type}</span> : null}
      </header>
      {/* The text styles say it for text. */}
      {locked && !styled ? (
        <div className={styles.lockedNote}>
          <Lock size={15} aria-hidden="true" /><span>Locked, so it cannot be moved by accident.</span>
          <button type="button" className={styles.quietButton} onClick={() => commands.toggleLock()}>Unlock</button>
        </div>
      ) : null}
      {/* Outside the parts that belong to one layer, so it stays as it is while styles give the title other layers. */}
      {styled ? <Section title="Text styles"><TextStyles of="selection" /></Section> : null}
      {single ? <SingleInspector element={single} /> : <ManyInspector elements={elements} />}
    </div>
  );
}

function SingleInspector({ element }: { element: CoverElement }) {
  return (
    <React.Fragment key={element.id}>
      {element.type === "text" ? <><TextContent element={element} /><TextStyle elements={[element]} /></> : null}
      {element.type === "image" || element.type === "logo" ? <ImageSections element={element} /> : null}
      {element.type === "shape" ? <ShapeSections element={element} /> : null}
      <OpacitySection elements={[element]} />
      <SizeSection element={element} />
      <PageAlignSection />
    </React.Fragment>
  );
}

function ManyInspector({ elements }: { elements: readonly CoverElement[] }) {
  const { editor, commands } = useTools();
  const swatches = useSwatches();
  const whole = useEditor((state) => isWholeGroup(currentComposition(state), state.selection));
  const texts = elements.filter((element): element is CoverTextElement => element.type === "text");
  const shapes = elements.filter((element): element is CoverShapeElement => element.type === "shape");
  const colorOf = (element: CoverTextElement | CoverShapeElement) => element.type === "text" ? element.color : element.shape === "line" ? element.stroke : element.fill;
  // The title is text first: its words keep every setting, and the color below is for the lines and panels around them.
  const title = useEditor((state) => titleSelected(currentComposition(state), state.selection));
  const words = texts.length > 0 && (title || texts.length === elements.length);
  const colored = words ? shapes : [...texts, ...shapes];
  const color = shared(colored, colorOf);
  return (
    <>
      <ArrangeSection />
      <Section title="Group">
        <button type="button" className={styles.wideButton} onClick={whole ? commands.ungroup : commands.group}>
          {whole ? <Ungroup size={15} aria-hidden="true" /> : <Group size={15} aria-hidden="true" />}{whole ? "Ungroup" : "Group these layers"}
        </button>
      </Section>
      {words ? <TextStyle elements={texts} /> : null}
      {colored.length ? (
        <Section title={words ? "Accents" : "Color"}>
          <FieldRow label="Color">
            <ColorControl label={words ? "Accent color" : "Color"} value={color} mixed={color === null} swatches={swatches} onChange={(next) => {
              if (!next) return;
              editor.adjust(`color:${colored.map((element) => element.id).join()}`, (composition) => mapLayers(composition, colored.map((element) => element.id), (element) =>
                element.type === "text" ? { ...element, color: next } : element.type === "shape" ? (element.shape === "line" ? { ...element, stroke: next } : { ...element, fill: next, gradient: undefined }) : element));
            }} />
          </FieldRow>
        </Section>
      ) : null}
      <OpacitySection elements={elements} />
      <GroupPositionSection elements={elements} />
      <PageAlignSection />
    </>
  );
}

function OpacitySection({ elements }: { elements: readonly CoverElement[] }) {
  const { editor } = useTools();
  const ids = elements.map((element) => element.id);
  const value = shared(elements, (element) => element.opacity);
  return (
    <section className={styles.section}>
      <Slider label={value === null ? "Opacity (mixed)" : "Opacity"} min={0} max={1} step={0.01} value={value ?? Math.max(...elements.map((element) => element.opacity))} format={percent}
        onChange={(opacity) => editor.adjust(`opacity:${ids.join()}`, (composition) => mapLayers(composition, ids, (element) => ({ ...element, opacity })))} />
    </section>
  );
}

/* ── Text ───────────────────────────────────────────── */

type ContentKind = CoverBinding | "own";
const CONTENT_OPTIONS: { value: ContentKind; label: string }[] = [{ value: "own", label: "Own text" }, ...COVER_BINDINGS.map((binding) => ({ value: binding, label: BINDING_LABELS[binding] }))];
const DATE_FORMATS: { value: CoverDateFormat; label: string }[] = [{ value: "short", label: "15-01-2025" }, { value: "long", label: "15 January 2025" }, { value: "iso", label: "2025-01-15" }];

function TextContent({ element }: { element: CoverTextElement }) {
  const { editor, commands } = useTools();
  const policy = useEditor((state) => state.policy);
  const { content } = element;
  const link = useEditor((state) => formerLink(state, element));
  // One visit to a field is one undo step. Going to another window is not the end of it.
  const finish = () => { if (document.hasFocus()) editor.settle(); };
  const isDate = content.kind === "binding" && (content.binding === "effectiveDate" || content.binding === "nextReview");
  return (
    <Section title="Content">
      <FieldRow label="Shows">
        <ChoiceMenu<ContentKind> label="Shows" value={content.kind === "binding" ? content.binding : "own"} options={CONTENT_OPTIONS} onChange={(next) =>
          commands.link(element.id, next === "own" ? { kind: "literal", text: coverTextValue(policy, { content }) || "Text" } : link?.binding === next ? link : linkedContent(next))} />
      </FieldRow>
      {content.kind === "literal" ? (<>
        <textarea aria-label="Text" className={styles.textArea} rows={3} maxLength={COVER_MAX_TEXT_LENGTH} value={content.text}
          onChange={(event) => { const { value } = event.target; editor.adjustText(`text:${element.id}`, [element.id], (current) => ({ ...current, content: { kind: "literal", text: value } }), true); }}
          onBlur={finish} />
        {link ? (
          <div className={styles.unlinked}>
            <span>Only changed on this cover.</span>
            <button type="button" className={styles.quietButton} onClick={() => commands.linkAgain(element.id)}><Link2 size={14} aria-hidden="true" />Link again</button>
          </div>
        ) : null}
      </>) : (
        <>
          <LinkedValue key={content.binding} binding={content.binding} />
          <FieldRow label="Label">
            <input aria-label="Label" className={styles.textInput} value={content.prefix ?? ""} maxLength={80} placeholder="None"
              onChange={(event) => { const prefix = event.target.value; editor.adjustText(`prefix:${element.id}`, [element.id], (current) => current.content.kind === "binding" ? { ...current, content: { ...current.content, prefix: prefix || undefined } } : current, true); }} onBlur={finish} />
          </FieldRow>
          {isDate ? <FieldRow label="Date style"><ChoiceMenu label="Date style" value={content.dateFormat ?? "iso"} options={DATE_FORMATS} onChange={(dateFormat) => commands.link(element.id, { ...content, dateFormat })} /></FieldRow> : null}
        </>
      )}
      {runsOffPage(policy, element) ? <p role="status" className={styles.warning}>Some of this text runs off the page. Make it smaller, wider or move it up.</p> : null}
    </Section>
  );
}

function TextStyle({ elements }: { elements: readonly CoverTextElement[] }) {
  const { editor } = useTools();
  const swatches = useSwatches();
  const ids = elements.map((element) => element.id);
  const key = ids.join();
  const read = <V,>(get: (element: CoverTextElement) => V) => shared(elements, get);
  const set = (patch: Partial<CoverTextElement>) => editor.commitText(ids, (element) => ({ ...element, ...patch }));
  const drag = (name: string, patch: Partial<CoverTextElement>) => editor.adjustText(`${name}:${key}`, ids, (element) => ({ ...element, ...patch }));
  const all = (get: (element: CoverTextElement) => boolean | undefined) => elements.every((element) => Boolean(get(element)));
  const color = read((element) => element.color);
  const light = elements.filter((element) => !coverFontHasBold(element.fontFamily));
  const noBold = light.length === elements.length;
  return (
    <>
      <Section title="Type">
        <div className={styles.typeRow}>
          <FontMenu value={read((element) => element.fontFamily)} onChange={(fontFamily) => set({ fontFamily })} />
          <NumberField label="Size" name="Font size" unit="pt" min={FONT_MIN_PT} max={FONT_MAX_PT} value={read((element) => element.fontSize)} onChange={(fontSize) => drag("size", { fontSize })} />
        </div>
        <div className={styles.styleRow}>
          <div role="group" aria-label="Letters" className={styles.toggleRow}>
            <IconButton label="Bold" side="top" disabled={noBold} pressed={!noBold && all((element) => element.bold)} onClick={() => set({ bold: !all((element) => element.bold) })}><Bold size={15} aria-hidden="true" /></IconButton>
            <IconButton label="Italic" side="top" pressed={all((element) => element.italic)} onClick={() => set({ italic: !all((element) => element.italic) })}><Italic size={15} aria-hidden="true" /></IconButton>
            <IconButton label="Underline" side="top" pressed={all((element) => element.underline)} onClick={() => set({ underline: !all((element) => element.underline) })}><Underline size={15} aria-hidden="true" /></IconButton>
            <IconButton label="All capitals" side="top" pressed={all((element) => element.uppercase)} onClick={() => set({ uppercase: !all((element) => element.uppercase) || undefined })}><CaseUpper size={17} aria-hidden="true" /></IconButton>
          </div>
          {elements.some(printsColor) ? <ColorControl label="Text color" value={color} mixed={color === null} swatches={swatches} onChange={(next) => { if (next) drag("color", { color: next }); }} /> : null}
        </div>
        {noBold ? <p className={styles.quietText}>{read((element) => element.fontFamily) ?? "Each of these fonts"} comes in one weight, so there is no bold.</p> : null}
        <div className={styles.pairRow}>
          <Segmented label="Text alignment" size="small" iconOnly value={read((element) => element.align) ?? ("" as "left")} onChange={(align) => set({ align })} options={[
            { value: "left", label: "Align text left", icon: <AlignLeft size={15} aria-hidden="true" /> },
            { value: "center", label: "Center text", icon: <AlignCenter size={15} aria-hidden="true" /> },
            { value: "right", label: "Align text right", icon: <AlignRight size={15} aria-hidden="true" /> },
          ]} />
          <Segmented label="Place in the box" size="small" iconOnly value={read((element) => element.verticalAlign ?? "top") ?? ("" as "top")} onChange={(verticalAlign) => set({ verticalAlign })} options={[
            { value: "top", label: "Top of the box", icon: <AlignVerticalJustifyStart size={15} aria-hidden="true" /> },
            { value: "middle", label: "Middle of the box", icon: <AlignVerticalJustifyCenter size={15} aria-hidden="true" /> },
            { value: "bottom", label: "Bottom of the box", icon: <AlignVerticalJustifyEnd size={15} aria-hidden="true" /> },
          ]} />
        </div>
        <div className={styles.numberGrid}>
          <NumberField label="Line" name="Line spacing" min={0.8} max={3} step={0.05} decimals={2} value={read((element) => element.lineHeight)} onChange={(lineHeight) => drag("line", { lineHeight })} />
          <NumberField label="Letter" name="Letter spacing" unit="pt" min={-2} max={20} step={0.1} decimals={2} value={read((element) => element.letterSpacing)} onChange={(letterSpacing) => drag("letter", { letterSpacing })} />
        </div>
      </Section>
      <TextEffects elements={elements} />
    </>
  );
}

/* ── Images and logo ────────────────────────────────── */

function FileButton({ label, onFile }: { label: string; onFile: (file: File) => void }) {
  const input = React.useRef<HTMLInputElement>(null);
  const busy = useEditor((state) => state.uploading.length > 0);
  return (
    <>
      <input ref={input} type="file" accept={IMAGE_TYPES} hidden onChange={(event) => {
        const [file] = event.target.files ?? [];
        event.target.value = "";
        if (file) onFile(file);
      }} />
      <button type="button" disabled={busy} className={styles.wideButton} onClick={() => input.current?.click()}><ImageUp size={15} aria-hidden="true" />{busy ? "Uploading…" : label}</button>
    </>
  );
}

function ImageSections({ element }: { element: CoverImageElement | CoverLogoElement }) {
  const { editor, commands, assetScope, uploadImage } = useTools();
  const company = useEditor((state) => state.policy.company.companyLogo);
  const image = element.type === "image";
  const missing = useEditor((state) => state.missing.includes(pictureOf(element, state.policy) ?? ""));
  const source = missing ? undefined : coverAssetSource(image ? element.assetId : element.assetId || company, assetScope, true);
  const patch = (key: string, change: Partial<CoverImageElement>) => editor.adjust(`${key}:${element.id}`, (composition) => mapLayers(composition, [element.id], (current) => ({ ...current, ...change }) as CoverElement));
  return (
    <Section title={image ? "Image" : "Logo"}>
      {missing ? <p role="status" className={styles.warning}>{MISSING_PICTURE}. {image ? "Replace it, or delete this layer." : "Use another image, or delete this layer."}</p> : null}
      {image && source && element.fit === "cover" ? <FocalPicker source={source} value={element.focalPoint} onChange={(focalPoint) => patch("focal", { focalPoint })} /> : null}
      {!image && !element.assetId ? <p className={styles.quietText}>{company ? "Follows the company logo." : "There is no company logo yet, so nothing prints here."}</p> : null}
      {image ? (
        <FieldRow label="In its box">
          <Segmented label="In its box" size="small" value={element.fit} onChange={(fit) => commands.change([element.id], { fit } as Partial<CoverElement>)} options={[{ value: "cover", label: "Fill" }, { value: "contain", label: "Fit" }]} />
        </FieldRow>
      ) : (
        <FieldRow label="Side">
          <Segmented label="Side of its box" size="small" iconOnly value={element.focalPoint.x < 34 ? "0" : element.focalPoint.x > 66 ? "100" : "50"} onChange={(x) => commands.change([element.id], { focalPoint: { ...element.focalPoint, x: Number(x) } } as Partial<CoverElement>)} options={[
            { value: "0", label: "Left", icon: <AlignLeft size={15} aria-hidden="true" /> },
            { value: "50", label: "Center", icon: <AlignCenter size={15} aria-hidden="true" /> },
            { value: "100", label: "Right", icon: <AlignRight size={15} aria-hidden="true" /> },
          ]} />
        </FieldRow>
      )}
      {image ? <NumberField row label="Round corners" unit="mm" min={0} max={105} value={element.cornerRadius ?? 0} onChange={(cornerRadius) => patch("radius", { cornerRadius })} /> : null}
      <FileButton label={image ? "Replace image" : "Use another image"} onFile={(file) => {
        void uploadImage(file, (asset) => image ? commands.change([element.id], { assetId: asset.assetId, altText: asset.name.replace(/\.[a-z]+$/i, "").slice(0, 180) } as Partial<CoverElement>) : commands.changeLogo(element.id, asset));
      }} />
      {image && !missing ? <button type="button" className={styles.wideButton} onClick={() => commands.layerToBackground(element.id)}><ImageIcon size={15} aria-hidden="true" />Use as background</button> : null}
      {!image && element.assetId ? <button type="button" className={styles.quietButton} onClick={() => commands.changeLogo(element.id)}>Use the company logo again</button> : null}
    </Section>
  );
}

/* ── Shapes ─────────────────────────────────────────── */

type FillKind = "none" | "solid" | "gradient";

function GradientFields({ gradient, onChange }: { gradient: CoverGradient; onChange: (gradient: CoverGradient) => void }) {
  const swatches = useSwatches();
  return (
    <>
      <FieldRow label="From"><ColorControl label="Gradient start" value={gradient.from} swatches={swatches} onChange={(from) => { if (from) onChange({ ...gradient, from }); }} /></FieldRow>
      <FieldRow label="To"><ColorControl label="Gradient end" value={gradient.to} swatches={swatches} onChange={(to) => { if (to) onChange({ ...gradient, to }); }} /></FieldRow>
      <Slider label="Direction" min={0} max={360} step={5} value={gradient.angle} format={(value) => `${value}°`} onChange={(angle) => onChange({ ...gradient, angle })} />
    </>
  );
}

function ShapeSections({ element }: { element: CoverShapeElement }) {
  const { editor } = useTools();
  const swatches = useSwatches();
  const line = element.shape === "line";
  const [accent] = swatches[0].colors;
  const apply = (current: CoverElement, change: Partial<CoverShapeElement>) => ({ ...current, ...change }) as CoverElement;
  const put = (change: Partial<CoverShapeElement>) => editor.commit((composition) => mapLayers(composition, [element.id], (current) => apply(current, change)));
  const drag = (key: string, change: Partial<CoverShapeElement>) => editor.adjust(`${key}:${element.id}`, (composition) => mapLayers(composition, [element.id], (current) => apply(current, change)));
  const kind: FillKind = element.gradient ? "gradient" : element.fill ? "solid" : "none";
  if (line) {
    return (
      <Section title="Line">
        <FieldRow label="Color"><ColorControl label="Line color" value={element.stroke} swatches={swatches} onChange={(stroke) => { if (stroke) drag("stroke", { stroke }); }} /></FieldRow>
        <NumberField row label="Thickness" unit="pt" min={0.25} max={72} step={0.5} decimals={2} value={element.strokeWidth} onChange={(strokeWidth) => drag("width", { strokeWidth })} />
      </Section>
    );
  }
  return (
    <>
      <Section title="Fill">
        <Segmented<FillKind> label="Fill" size="small" value={kind} options={[{ value: "none", label: "None" }, { value: "solid", label: "Solid" }, { value: "gradient", label: "Gradient" }]} onChange={(next) => {
          const color = element.fill ?? element.gradient?.from ?? accent;
          if (next === "none") put({ fill: null, gradient: undefined, ...(element.stroke && element.strokeWidth ? {} : { stroke: color, strokeWidth: 1 }) });
          else if (next === "solid") put({ fill: color, gradient: undefined });
          else put({ gradient: { from: color, to: "#FFFFFF", angle: 180 } });
        }} />
        {kind === "solid" ? <FieldRow label="Color"><ColorControl label="Fill color" value={element.fill} swatches={swatches} onChange={(fill) => drag("fill", { fill })} /></FieldRow> : null}
        {element.gradient ? <GradientFields gradient={element.gradient} onChange={(gradient) => drag("gradient", { gradient })} /> : null}
      </Section>
      <Section title="Outline">
        <FieldRow label="Color"><ColorControl label="Outline color" allowNone="No outline" value={element.strokeWidth ? element.stroke : null} swatches={swatches} onChange={(stroke) => drag("stroke", { stroke, strokeWidth: stroke ? element.strokeWidth || 1 : 0 })} /></FieldRow>
        {element.stroke && element.strokeWidth ? <NumberField row label="Thickness" name="Outline thickness" unit="pt" min={0.25} max={72} step={0.5} decimals={2} value={element.strokeWidth} onChange={(strokeWidth) => drag("width", { strokeWidth })} /> : null}
        {element.shape === "rectangle" ? <NumberField row label="Round corners" unit="mm" min={0} max={105} value={element.cornerRadius} onChange={(cornerRadius) => drag("radius", { cornerRadius })} /> : null}
      </Section>
    </>
  );
}

/* ── Page ───────────────────────────────────────────── */

type OverlayKind = "none" | "full" | "top" | "bottom";
const OVERLAYS: { value: OverlayKind; label: string }[] = [{ value: "none", label: "None" }, { value: "full", label: "Whole page" }, { value: "top", label: "Fade from the top" }, { value: "bottom", label: "Fade from the bottom" }];

function PageInspector() {
  const { editor, commands, assetScope, uploadImage } = useTools();
  const background = useBackground();
  const swatches = useSwatches();
  const margins = useEditor((state) => state.showMargins);
  const grid = useEditor((state) => state.showGrid);
  const snap = useEditor((state) => state.snap);
  const source = coverAssetSource(background.assetId, assetScope, true);
  const missing = useEditor((state) => state.missing.includes(background.assetId ?? ""));
  const { overlay } = background;
  const replace = (file: File) => { void uploadImage(file, (asset) => commands.changeBackground({ assetId: asset.assetId, fit: "cover", focalPoint: { x: 50, y: 50 } })); };
  return (
    <div className={styles.inspectorBody}>
      <header className={styles.inspectorHead}><h2 className={styles.inspectorTitle}>Page</h2></header>
      <Section title="Background">
        <Segmented label="Background" size="small" value={background.gradient ? "gradient" : "solid"} options={[{ value: "solid", label: "Solid" }, { value: "gradient", label: "Gradient" }]} onChange={(next) =>
          commands.changeBackground({ gradient: next === "gradient" ? { from: background.color, to: swatches[0].colors[0], angle: 180 } : undefined })} />
        {background.gradient
          ? <GradientFields gradient={background.gradient} onChange={(gradient) => commands.adjustBackground("gradient", { gradient })} />
          : <FieldRow label="Color"><ColorControl label="Background color" value={background.color} swatches={swatches} onChange={(color) => { if (color) commands.adjustBackground("color", { color }); }} /></FieldRow>}
      </Section>
      <Section title="Background image" action={source ? <IconButton label="Remove background image" side="top" onClick={() => commands.changeBackground({ assetId: undefined, overlay: undefined })}><Trash2 size={14} aria-hidden="true" /></IconButton> : null}>
        {missing ? <p role="status" className={styles.warning}>{MISSING_PICTURE}. Replace it, or remove it with the button above.</p> : null}
        {source && !missing ? (
          <>
            {background.fit === "cover" ? <FocalPicker source={source} value={background.focalPoint} onChange={(focalPoint) => commands.adjustBackground("focal", { focalPoint })} /> : null}
            <FieldRow label="On the page"><Segmented label="On the page" size="small" value={background.fit} onChange={(fit) => commands.changeBackground({ fit })} options={[{ value: "cover", label: "Fill" }, { value: "contain", label: "Fit" }]} /></FieldRow>
            <FieldRow label="Tint"><ChoiceMenu<OverlayKind> label="Tint" value={overlay?.from ?? "none"} options={OVERLAYS} onChange={(next) =>
              commands.changeBackground({ overlay: next === "none" ? undefined : { color: overlay?.color ?? "#000000", opacity: overlay?.opacity ?? 0.45, from: next } })} /></FieldRow>
            {overlay ? (
              <>
                <FieldRow label="Tint color"><ColorControl label="Tint color" value={overlay.color} swatches={swatches} onChange={(color) => { if (color) commands.adjustBackground("overlay", { overlay: { ...overlay, color } }); }} /></FieldRow>
                <Slider label="Tint strength" min={0} max={1} step={0.01} value={overlay.opacity} format={percent} onChange={(opacity) => commands.adjustBackground("overlay", { overlay: { ...overlay, opacity } })} />
              </>
            ) : null}
          </>
        ) : null}
        <FileButton label={source ? "Replace image" : "Upload an image"} onFile={replace} />
        {source && !missing ? (
          <>
            <button type="button" className={styles.wideButton} onClick={commands.backgroundToLayer}><Layers2 size={15} aria-hidden="true" />Turn into a picture layer</button>
            <p className={styles.quietText}>A layer can be moved, resized, turned and faded.</p>
          </>
        ) : null}
      </Section>
      <Section title="View">
        <SwitchRow label="Print margins" checked={margins} onChange={(showMargins) => editor.set({ showMargins })} />
        <SwitchRow label="Grid" hint="Every 5 mm" checked={grid} onChange={(showGrid) => editor.set({ showGrid })} />
        <SwitchRow label="Snap while moving" hint="Hold Ctrl to turn it off for a moment" checked={snap} onChange={(next) => editor.set({ snap: next })} />
      </Section>
    </div>
  );
}
