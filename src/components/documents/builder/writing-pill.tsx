"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, Check, Loader2, RefreshCw, Sparkles, Square } from "lucide-react";
import styles from "./builder.module.css";

export type WritingRowStatus = "queued" | "writing" | "failed" | "idle";

export interface WritingRow {
  id: string;
  title: string;
  status: WritingRowStatus;
  /** Replaces "Not written" on a failed row. */
  failedText?: string;
  /** Replaces the status, such as what the row waits for. */
  statusText?: string;
  onOpen: () => void;
  /** Without it the row has no action, such as while something else writes it. */
  onWrite?: () => void;
}

interface WritingPillProps {
  written: number;
  total: number;
  /** Something is queued or being written. */
  running: boolean;
  /** Something is being made that Stop cannot end. */
  busy?: boolean;
  failed: boolean;
  /** The panel's heading. */
  heading: string;
  /** Rows still to write. Titled groups list the parts of one section. */
  groups: { title?: string; rows: WritingRow[] }[];
  onStop: () => void;
  writeAll?: { count: number; onClick: () => void };
  /** Shown when nothing is left. */
  doneText: string;
}

const STATUS_TEXT: Record<WritingRowStatus, string> = { queued: "Queued", writing: "Writing…", failed: "Not written", idle: "Not started" };

/** Longer than a double click or a double tap. */
const SETTLE_MS = 1000;

/** Lines the panel up with the pill's right edge, then moves and shortens it to stay inside the window. */
function panelPlace(pill: DOMRect): React.CSSProperties {
  const width = Math.min(360, window.innerWidth - 24);
  const left = Math.min(Math.max(pill.right - width, 12), window.innerWidth - width - 12);
  return { width, left: left - pill.left, maxHeight: Math.max(160, Math.min(440, window.innerHeight - pill.bottom - 20)) };
}

/** "9 of 14 written": opens a list of what is still to write, each with Retry or Write. */
export function WritingPill({ written, total, running, busy = false, failed, heading, groups, onStop, writeAll, doneText }: WritingPillProps) {
  const [open, setOpen] = React.useState(false);
  const [place, setPlace] = React.useState<React.CSSProperties>();
  const wrapper = React.useRef<HTMLDivElement>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const panel = React.useRef<HTMLDivElement>(null);

  // Stop and "Write all" share one place, so the second click of a double click, or a click just as the writing ends,
  // would land on the other one. After each change the new button waits.
  const [seenRunning, setSeenRunning] = React.useState(running);
  const [settling, setSettling] = React.useState(false);
  if (seenRunning !== running) {
    setSeenRunning(running);
    setSettling(true);
  }
  React.useEffect(() => {
    if (!settling) return;
    const timer = window.setTimeout(() => setSettling(false), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [settling, running]);
  /** The pressed button goes away. The focus moves to the list, so a key that is held down presses nothing else. */
  const focusPanel = () => panel.current?.focus({ preventScroll: true });

  React.useEffect(() => {
    if (!open) return;
    const resize = () => { if (wrapper.current) setPlace(panelPlace(wrapper.current.getBoundingClientRect())); };
    const outside = (event: PointerEvent) => { if (!wrapper.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (wrapper.current?.contains(document.activeElement)) trigger.current?.focus();
      setOpen(false);
    };
    window.addEventListener("resize", resize);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => { window.removeEventListener("resize", resize); document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", key); };
  }, [open]);

  const toggle = () => {
    if (!open && wrapper.current) setPlace(panelPlace(wrapper.current.getBoundingClientRect()));
    setOpen(!open);
  };

  if (!total) return null;
  const shown = groups.filter((group) => group.rows.length);
  const tone = failed ? "error" : running || busy ? "busy" : written === total ? "done" : "idle";

  return (
    <div ref={wrapper} className={styles.pillWrap} data-writing-pill>
      <button ref={trigger} type="button" className={styles.pill} data-tone={tone} aria-expanded={open} aria-haspopup="dialog" onClick={toggle}>
        {tone === "busy" ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : tone === "error" ? <AlertTriangle size={13} aria-hidden="true" /> : tone === "done" ? <Check size={13} aria-hidden="true" /> : null}
        {/* As wide as its longest text, so the header does not move when the count gets another digit. */}
        <span className={styles.pillCount} data-longest={`${total} of ${total} written`}>{written} of {total} written</span>
        <span className={styles.pillTrack} data-pill-track aria-hidden="true"><span style={{ width: `${(written / total) * 100}%` }} /></span>
      </button>
      <AnimatePresence>
        {open ? (
          <motion.div ref={panel} tabIndex={-1} role="dialog" aria-label="Writing progress" className={styles.pillPanel} style={place} initial={{ opacity: 0, y: -6, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -4, scale: 0.98 }} transition={{ duration: 0.16 }}>
            <div className={styles.pillHead}>
              <strong>{heading}</strong>
              {running ? <button key="stop" type="button" className={styles.linkButton} disabled={settling} onClick={() => { onStop(); focusPanel(); }}><Square size={11} aria-hidden="true" />Stop</button>
                : writeAll && writeAll.count > 1 ? <button key="write" type="button" className={styles.linkButton} disabled={settling} onClick={() => { writeAll.onClick(); focusPanel(); }}><Sparkles size={12} aria-hidden="true" />Write all {writeAll.count}</button> : null}
            </div>
            {shown.length ? shown.map((group, index) => (
              <React.Fragment key={group.title ?? index}>
                {group.title ? <p className={styles.pillGroup}>{group.title}</p> : null}
                <ul className={styles.pillList} aria-label={group.title}>
                  {group.rows.map((row) => (
                    <li key={row.id}>
                      <button type="button" className={styles.pillSop} onClick={() => { row.onOpen(); setOpen(false); }}>
                        <span className={styles.pillTitle}>{row.title}</span>
                        <span className={styles.pillState} data-tone={row.status === "failed" ? "error" : undefined}>{row.statusText ?? ((row.status === "failed" && row.failedText) || STATUS_TEXT[row.status])}</span>
                      </button>
                      {row.onWrite && row.status === "failed" ? <button type="button" className={styles.pillAction} onClick={row.onWrite}><RefreshCw size={12} aria-hidden="true" />Retry</button>
                        : row.onWrite && row.status === "idle" ? <button type="button" className={styles.pillAction} onClick={row.onWrite}><Sparkles size={12} aria-hidden="true" />Write</button> : null}
                    </li>
                  ))}
                </ul>
              </React.Fragment>
            )) : <p className={styles.pillEmpty}>{doneText}</p>}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
