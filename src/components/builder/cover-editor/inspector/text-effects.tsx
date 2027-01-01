"use client";

import * as React from "react";
import { COVER_MAX_OUTLINE_PT, coverFontTakesOutline, getCoverTextPresentation } from "@/lib/cover-composition";
import { coverContrast } from "@/lib/cover-gallery/palettes";
import type { CoverTextElement } from "@/lib/types";
import { Segmented, Switch } from "../../design-studio/controls";
import { AUTHORED_FRAME, useTheme, useTools } from "../context";
import { ColorControl, FieldRow, NumberField, Section } from "../fields";
import { useSwatches } from "./swatches";
import styles from "../cover-editor.module.css";

type Letters = "solid" | "gradient" | "outline";
type Shadow = "none" | "edge" | "soft" | "offset";
type Patch = (element: CoverTextElement) => Partial<CoverTextElement>;

const LEAST_OUTLINE_PT = 0.25;
/** The thickest outline that prints at this size. */
const widestOutline = (element: CoverTextElement) => Math.max(LEAST_OUTLINE_PT, Math.min(COVER_MAX_OUTLINE_PT, Math.round(element.fontSize / 24 * 100) / 100));
const printed = (element: CoverTextElement) => getCoverTextPresentation(element, AUTHORED_FRAME);

const lettersOf = (element: CoverTextElement): Letters => {
  const { hollow, gradient } = printed(element);
  return hollow ? "outline" : gradient ? "gradient" : "solid";
};
const shadowOf = (element: CoverTextElement): Shadow => element.offsetShadow ? "offset" : element.shadow === "edge" ? "edge" : element.shadow ? "soft" : "none";

/** Whether the text's own color prints, rather than a gradient or only an outline. */
export const printsColor = (element: CoverTextElement) => lettersOf(element) === "solid";

function OnOff({ label, checked, onChange, disabled, reason }: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; reason?: string }) {
  const id = React.useId();
  return (
    <>
      <FieldRow label={label}><span className={styles.switchEnd}><Switch label={label} checked={checked} onChange={onChange} disabled={disabled} describedBy={reason ? id : undefined} /></span></FieldRow>
      {reason ? <p id={id} className={styles.quietText}>{reason}</p> : null}
    </>
  );
}

/** What can be done to the letters. How effects go together is decided by `getCoverTextPresentation`, which every export uses. */
export function TextEffects({ elements }: { elements: readonly CoverTextElement[] }) {
  const { editor } = useTools();
  const swatches = useSwatches();
  const { colors } = useTheme();
  const ids = elements.map((element) => element.id);
  const key = ids.join();
  const set = (patch: Patch) => editor.commitText(ids, (element) => ({ ...element, ...patch(element) }));
  const drag = (name: string, patch: Patch) => editor.adjustText(`${name}:${key}`, ids, (element) => ({ ...element, ...patch(element) }));
  function read<V>(get: (element: CoverTextElement) => V): V | null {
    const first = get(elements[0]);
    return elements.every((element) => get(element) === first) ? first : null;
  }
  /** The first theme color that stands out enough from `from`. */
  const against = (from: string, contrast: number) => [colors.accent, colors.primary, colors.primaryDark, colors.soft, colors.ink].find((color) => coverContrast(color, from) >= contrast) ?? (coverContrast("#FFFFFF", from) > coverContrast("#000000", from) ? "#FFFFFF" : "#000000");

  const letters = read(lettersOf);
  const shadow = read(shadowOf);
  const barred = elements.filter((element) => !coverFontTakesOutline(element.fontFamily));
  const noOutline = barred.length === elements.length;
  const kept = barred.some((element) => element.outline);
  const outlined = elements.every((element) => element.outline);
  const highlighted = elements.every((element) => element.highlight);
  const noShadow = elements.every((element) => !printsColor(element));
  // Only text from an older AI cover has the thin edge. The choice stays while that text is selected, so it can be taken back.
  const [edged, setEdged] = React.useState<string | null>(null);
  if (edged !== key && elements.some((element) => element.shadow === "edge")) setEdged(key);
  const thickest = Math.min(...elements.map(widestOutline));

  /** Letters filled again: an outline in their own color was only there because they were empty. */
  const filled = (element: CoverTextElement): Partial<CoverTextElement> => ({ hollow: undefined, ...(element.hollow && element.outline?.color === element.color ? { outline: undefined } : {}) });
  const chooseLetters = (next: Letters) => set((element) => {
    if (next === "solid") return { ...filled(element), gradient: undefined };
    if (next === "gradient") return { ...filled(element), gradient: element.gradient ?? { from: element.color, to: against(element.color, 1.6) } };
    return { hollow: true, outline: element.outline ?? { color: element.color, width: widestOutline(element) } };
  });
  const chooseShadow = (next: Shadow) => set((element) => ({
    shadow: next === "edge" ? "edge" : next === "soft" || undefined,
    offsetShadow: next === "offset" ? element.offsetShadow ?? { color: against(element.color, 1.8), x: 0.8, y: 0.8 } : undefined,
  }));

  const from = read((element) => element.gradient?.from ?? null);
  const to = read((element) => element.gradient?.to ?? null);
  const outlineColor = read((element) => element.outline?.color ?? null);
  const offsetColor = read((element) => element.offsetShadow?.color ?? null);
  const highlightColor = read((element) => element.highlight?.color ?? null);
  const shadows = (
    <Segmented<Shadow> label="Shadow" size="small" value={noShadow ? "none" : shadow ?? ("" as Shadow)} onChange={chooseShadow} options={[
      { value: "none", label: "None", disabled: noShadow },
      ...(edged === key ? [{ value: "edge" as const, label: "Edge", disabled: noShadow }] : []),
      { value: "soft", label: "Soft", disabled: noShadow },
      { value: "offset", label: "Offset", disabled: noShadow },
    ]} />
  );

  return (
    <Section title="Effects">
      <Segmented<Letters> label="Letters" size="small" value={letters ?? ("" as Letters)} onChange={chooseLetters} options={[
        { value: "solid", label: "Solid" },
        { value: "gradient", label: "Gradient" },
        { value: "outline", label: "Outline only", disabled: noOutline },
      ]} />
      {letters === "gradient" ? (
        <>
          <FieldRow label="Top"><ColorControl label="Gradient top" value={from} mixed={from === null} swatches={swatches} onChange={(color) => { if (color) drag("gradient-from", ({ gradient }) => gradient ? { gradient: { ...gradient, from: color } } : {}); }} /></FieldRow>
          <FieldRow label="Bottom"><ColorControl label="Gradient bottom" value={to} mixed={to === null} swatches={swatches} onChange={(color) => { if (color) drag("gradient-to", ({ gradient }) => gradient ? { gradient: { ...gradient, to: color } } : {}); }} /></FieldRow>
        </>
      ) : null}

      {letters === "outline" ? null : (
        <OnOff label="Outline" disabled={noOutline} checked={outlined && !noOutline} reason={noOutline ? `Not possible in ${read((element) => element.fontFamily) ?? "these fonts"}.${kept ? " Your outline is kept for when you pick another font." : ""}` : undefined}
          onChange={(on) => set((element) => ({ outline: on ? element.outline ?? { color: against(element.color, 3), width: widestOutline(element) } : undefined, hollow: undefined }))} />
      )}
      {outlined && !noOutline ? (
        <>
          <FieldRow label="Outline color"><ColorControl label="Letter outline color" value={outlineColor} mixed={outlineColor === null} swatches={swatches} onChange={(color) => { if (color) drag("outline-color", ({ outline }) => outline ? { outline: { ...outline, color } } : {}); }} /></FieldRow>
          <NumberField row label="Thickness" name="Letter outline thickness" unit="pt" min={LEAST_OUTLINE_PT} max={thickest} step={0.05} decimals={2} value={read((element) => Math.min(element.outline!.width, widestOutline(element)))} onChange={(width) => drag("outline-width", ({ outline }) => outline ? { outline: { ...outline, width } } : {})} />
        </>
      ) : null}

      {/* Four choices need the whole width. */}
      {edged === key ? <><span className={styles.fieldLabel}>Shadow</span>{shadows}</> : <FieldRow label="Shadow">{shadows}</FieldRow>}
      {noShadow ? <p className={styles.quietText}>Only solid letters can have a shadow.</p> : null}
      {shadow === "offset" && !noShadow ? (
        <>
          <FieldRow label="Shadow color"><ColorControl label="Shadow color" value={offsetColor} mixed={offsetColor === null} swatches={swatches} onChange={(color) => { if (color) drag("offset-color", ({ offsetShadow }) => offsetShadow ? { offsetShadow: { ...offsetShadow, color } } : {}); }} /></FieldRow>
          <div className={styles.numberGrid}>
            <NumberField label="X" name="Shadow to the right" unit="mm" min={-5} max={5} step={0.1} decimals={1} value={read((element) => element.offsetShadow!.x)} onChange={(x) => drag("offset-x", ({ offsetShadow }) => offsetShadow ? { offsetShadow: { ...offsetShadow, x } } : {})} />
            <NumberField label="Y" name="Shadow down" unit="mm" min={-5} max={5} step={0.1} decimals={1} value={read((element) => element.offsetShadow!.y)} onChange={(y) => drag("offset-y", ({ offsetShadow }) => offsetShadow ? { offsetShadow: { ...offsetShadow, y } } : {})} />
          </div>
        </>
      ) : null}

      <OnOff label="Highlight" checked={highlighted} onChange={(on) => set((element) => ({ highlight: on ? element.highlight ?? { color: against(element.color, 4.5), padding: 1.5, radius: 0 } : undefined }))} />
      {highlighted ? (
        <>
          <FieldRow label="Highlight color"><ColorControl label="Highlight color" value={highlightColor} mixed={highlightColor === null} swatches={swatches} onChange={(color) => { if (color) drag("highlight-color", ({ highlight }) => highlight ? { highlight: { ...highlight, color } } : {}); }} /></FieldRow>
          <NumberField row label="Padding" name="Highlight padding" unit="mm" min={0} max={20} step={0.5} value={read((element) => element.highlight!.padding)} onChange={(padding) => drag("highlight-padding", ({ highlight }) => highlight ? { highlight: { ...highlight, padding } } : {})} />
          <NumberField row label="Round corners" name="Highlight round corners" unit="mm" min={0} max={50} step={0.5} value={read((element) => element.highlight!.radius)} onChange={(radius) => drag("highlight-radius", ({ highlight }) => highlight ? { highlight: { ...highlight, radius } } : {})} />
        </>
      ) : null}
    </Section>
  );
}
