"use client";

import * as React from "react";
import { DropdownMenu, Popover, Tooltip } from "radix-ui";
import { Check, ChevronDown, Pipette } from "lucide-react";
import { HexColorPicker } from "react-colorful";
import { clsx } from "clsx";
import { normalizeHexColor } from "@/lib/document-themes";
import { clamp, roundTo } from "./geometry";
import styles from "./cover-editor.module.css";

export function Hint({ label, keys, side = "bottom", children }: { label: string; keys?: string; side?: "top" | "right" | "bottom" | "left"; children: React.ReactElement }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content side={side} sideOffset={6} collisionPadding={8} className={clsx("pc-ui", styles.tooltip)}>
          {label}{keys ? <kbd className={styles.kbd}>{keys}</kbd> : null}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

type IconButtonProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> & {
  label: string;
  keys?: string;
  side?: "top" | "right" | "bottom" | "left";
  pressed?: boolean;
  tone?: "danger";
};

/** An icon with a name for screen readers and a tooltip for everyone else. */
export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ label, keys, side, pressed, tone, className, children, ...rest }, ref) {
  return (
    <Hint label={label} keys={keys} side={side}>
      <button ref={ref} type="button" aria-label={label} aria-pressed={pressed} data-tone={tone} className={clsx(styles.iconButton, className)} {...rest}>{children}</button>
    </Hint>
  );
});

export function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className={styles.section}>
      <header className={styles.sectionHead}><h3 className={styles.sectionTitle}>{title}</h3>{action}</header>
      {children}
    </section>
  );
}

export function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className={styles.fieldRow}><span className={styles.fieldLabel}>{label}</span><div className={styles.fieldControl}>{children}</div></div>;
}

/**
 * A number you can type, step with the arrow keys, or change by dragging its
 * label. Shift makes every step ten times larger. `null` shows as mixed.
 * With `row` the label stands in front, like that of other settings.
 */
export function NumberField({ label, name = label, row, value, onChange, unit, min = -Infinity, max = Infinity, step = 1, decimals = 1 }: {
  label: string; name?: string; row?: boolean; value: number | null; onChange: (value: number) => void; unit?: string; min?: number; max?: number; step?: number; decimals?: number;
}) {
  const id = React.useId();
  const [draft, setDraft] = React.useState<string | null>(null);
  const cancelled = React.useRef(false);
  const shown = value === null ? "" : String(roundTo(value, decimals));
  const put = (next: number) => onChange(clamp(roundTo(next, Math.max(decimals, 2)), min, max));
  const commit = () => {
    const typed = draft?.trim().replace(",", ".");
    setDraft(null);
    if (cancelled.current) { cancelled.current = false; return; }
    if (typed && typed !== shown && Number.isFinite(Number(typed))) put(Number(typed));
  };
  const scrub = (event: React.PointerEvent<HTMLLabelElement>) => {
    if (event.button !== 0 || value === null) return;
    const target = event.currentTarget;
    let last = event.clientX;
    let travelled = 0;
    let current = value;
    target.setPointerCapture(event.pointerId);
    const move = (next: PointerEvent) => {
      const by = next.clientX - last;
      last = next.clientX;
      travelled += Math.abs(by);
      if (travelled < 3) return;
      current = clamp(current + by * step * 0.5 * (next.shiftKey ? 10 : 1), min, max);
      put(step < 1 ? current : Math.round(current));
    };
    const stop = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", stop);
      target.removeEventListener("pointercancel", stop);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", stop);
    target.addEventListener("pointercancel", stop);
  };
  const words = (
    <label htmlFor={id} className={row ? styles.rowLabel : styles.numberLabel} onPointerDown={scrub} title={`${name}. Drag to change.`}>
      {name === label ? label : <><span aria-hidden="true">{label}</span><span className="sr-only">{name}</span></>}
    </label>
  );
  const field = (
    <div className={styles.numberField}>
      {row ? null : words}
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        value={draft ?? shown}
        placeholder={value === null ? "Mixed" : undefined}
        className={styles.numberInput}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); commit(); event.currentTarget.select(); }
          else if (event.key === "Escape") { event.preventDefault(); cancelled.current = true; event.currentTarget.blur(); }
          else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && value !== null) {
            event.preventDefault();
            const typed = Number(draft?.replace(",", "."));
            const base = draft !== null && Number.isFinite(typed) ? typed : value;
            setDraft(null);
            put(base + (event.key === "ArrowUp" ? 1 : -1) * step * (event.shiftKey ? 10 : 1));
          }
        }}
      />
      {unit ? <span aria-hidden="true" className={styles.unit}>{unit}</span> : null}
    </div>
  );
  return row ? <div className={styles.fieldRow}>{words}<div className={styles.fieldControl}>{field}</div></div> : field;
}

type EyeDropperWindow = Window & { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } };

/** Swatches first, then a free picker. `null` means no colour. */
export function ColorControl({ label, value, mixed, swatches, onChange, allowNone, compact }: {
  label: string; value: string | null; mixed?: boolean; swatches: SwatchGroup[]; onChange: (value: string | null) => void; allowNone?: string; compact?: boolean;
}) {
  const [typed, setTyped] = React.useState<string | null>(null);
  const canPick = typeof window !== "undefined" && Boolean((window as EyeDropperWindow).EyeDropper);
  const text = mixed ? "Mixed" : value ? value.toUpperCase() : allowNone ?? "None";
  const commitTyped = () => {
    const color = typed && normalizeHexColor(typed.startsWith("#") ? typed : `#${typed}`);
    if (color) onChange(color);
    setTyped(null);
  };
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" aria-label={`${label}: ${text}`} className={clsx(styles.colorButton, compact && styles.colorButtonCompact)}>
          <span className={styles.chip} data-empty={!value || undefined} style={value && !mixed ? { background: value } : undefined} />
          {compact ? null : <span className={styles.colorText}>{text}</span>}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-pc-color-picker aria-label={label} side="bottom" align="end" sideOffset={6} collisionPadding={10} className={clsx("pc-ui", styles.colorPopover)}>
          {swatches.filter((group) => group.colors.length).map((group) => (
            <div key={group.name}>
              <p className={styles.swatchTitle}>{group.name}</p>
              <div className={styles.swatches}>
                {group.colors.map((color) => (
                  <button key={color} type="button" aria-label={color} aria-pressed={!mixed && value?.toUpperCase() === color} title={color} onClick={() => onChange(color)} className={styles.swatch} style={{ background: color }} />
                ))}
              </div>
            </div>
          ))}
          <HexColorPicker color={value ?? "#FFFFFF"} onChange={(color) => onChange(color.toUpperCase())} />
          <div className={styles.hexRow}>
            <input aria-label={`${label} hex value`} className={styles.textInput} value={typed ?? value ?? ""} placeholder="#000000" maxLength={7} spellCheck={false}
              onChange={(event) => setTyped(event.target.value)} onBlur={commitTyped} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commitTyped(); } }} />
            {canPick ? (
              <button type="button" aria-label="Pick a color from the screen" title="Pick a color from the screen" className={styles.iconButton} onClick={() => {
                const { EyeDropper } = window as EyeDropperWindow;
                if (EyeDropper) void new EyeDropper().open().then(({ sRGBHex }) => { const color = normalizeHexColor(sRGBHex); if (color) onChange(color); }).catch(() => undefined);
              }}><Pipette size={15} aria-hidden="true" /></button>
            ) : null}
          </div>
          {allowNone ? <button type="button" className={styles.quietButton} onClick={() => onChange(null)}>{allowNone}</button> : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export type SwatchGroup = { name: string; colors: string[] };

/** A small dropdown for a short list of choices. */
export function ChoiceMenu<T extends string>({ label, value, options, onChange }: { label: string; value: T | null; options: readonly { value: T; label: string; hint?: string }[]; onChange: (value: T) => void }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button type="button" aria-label={`${label}: ${options.find((option) => option.value === value)?.label ?? "Mixed"}`} className={styles.menuButton}>
          <span className={styles.menuValue}>{options.find((option) => option.value === value)?.label ?? "Mixed"}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={10} className={clsx("pc-ui", styles.menu)}>
          <DropdownMenu.RadioGroup value={value ?? undefined} onValueChange={(next) => onChange(next as T)}>
            {options.map((option) => (
              <DropdownMenu.RadioItem key={option.value} value={option.value} className={styles.menuItem}>
                <span className={styles.menuCheck}>{option.value === value ? <Check size={14} aria-hidden="true" /> : null}</span>
                <span className={styles.menuText}>{option.label}{option.hint ? <span className={styles.menuHint}>{option.hint}</span> : null}</span>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
