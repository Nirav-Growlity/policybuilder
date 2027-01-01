"use client";

import * as React from "react";
import { Popover } from "radix-ui";
import { Check, ChevronDown, Search } from "lucide-react";
import { clsx } from "clsx";
import { COVER_FONT_FAMILIES } from "@/lib/cover-composition";
import { useEditor } from "../context";
import styles from "../cover-editor.module.css";

/** Every cover font, shown in its own face. The faces load when the list first opens. */
export function FontMenu({ value, onChange }: { value: string | null; onChange: (family: string) => void }) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [active, setActive] = React.useState(0);
  const listId = React.useId();
  const list = React.useRef<HTMLDivElement>(null);
  const used = useEditor((state) => [...new Set(state.history.present.composition.elements.flatMap((element) => element.type === "text" ? [element.fontFamily] : []))]);
  const matches = (family: string) => family.toLowerCase().includes(query.trim().toLowerCase());
  const onCover = query ? [] : used.filter((family) => COVER_FONT_FAMILIES.includes(family));
  const options = [...onCover.map((family) => ({ family, group: "On this cover" })), ...COVER_FONT_FAMILIES.filter((family) => matches(family) && !onCover.includes(family)).map((family) => ({ family, group: query ? "Results" : "All fonts" }))];

  const choose = (family: string) => {
    onChange(family);
    setOpen(false);
  };
  const go = (index: number) => {
    const next = Math.max(0, Math.min(options.length - 1, index));
    setActive(next);
    list.current?.querySelectorAll('[role="option"]')[next]?.scrollIntoView({ block: "nearest" });
  };
  return (
    <Popover.Root open={open} onOpenChange={(next) => {
      setOpen(next);
      setQuery("");
      setActive(Math.max(0, options.findIndex((option) => option.family === value)));
    }}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={`Font: ${value ?? "Mixed"}`} className={styles.menuButton}>
          <span className={styles.menuValue} style={value ? { fontFamily: `"${value}"` } : undefined}>{value ?? "Mixed"}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} collisionPadding={10} className={clsx("pc-ui", styles.fontPopover)}
          onOpenAutoFocus={() => requestAnimationFrame(() => list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "center" }))}>
          <div className={styles.fontSearch}>
            <Search size={14} aria-hidden="true" />
            <input role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={options.length ? `${listId}-${active}` : undefined} aria-label="Search fonts" placeholder="Search fonts" value={query}
              onChange={(event) => { setQuery(event.target.value); setActive(0); }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") { event.preventDefault(); go(active + 1); }
                else if (event.key === "ArrowUp") { event.preventDefault(); go(active - 1); }
                else if (event.key === "Enter") { event.preventDefault(); if (options[active]) choose(options[active].family); }
              }} />
          </div>
          <div ref={list} id={listId} role="listbox" aria-label="Fonts" className={styles.fontList}>
            {options.map(({ family, group }, index) => (
              <React.Fragment key={family}>
                {group !== options[index - 1]?.group ? <p className={styles.swatchTitle}>{group}</p> : null}
                <div id={`${listId}-${index}`} role="option" aria-selected={family === value} data-active={index === active || undefined} className={styles.fontOption} style={{ fontFamily: `"${family}"` }} onPointerMove={() => setActive(index)} onClick={() => choose(family)}>
                  <span>{family}</span>
                  {family === value ? <Check size={14} aria-hidden="true" /> : null}
                </div>
              </React.Fragment>
            ))}
            {options.length ? null : <p className={styles.quietText}>No font matches.</p>}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
