"use client";

import * as React from "react";
import { Lock, LoaderCircle, Sparkles } from "lucide-react";
import { clsx } from "clsx";
import { useStore } from "zustand";
import { CoverPage } from "@/components/policy/cover-layers";
import { applyAICoverText, type AICoverTextSuggestion } from "@/lib/ai/cover-looks";
import type { CoverGround } from "@/lib/ai/cover-ground";
import { COVER_HEIGHT_MM, COVER_WIDTH_MM, coverTextValue } from "@/lib/cover-composition";
import { coverElementAreaMm } from "@/lib/cover-renderer";
import { applyCoverTextLook, applyCoverTextSet, coverTextCount, coverTextLooks, coverTextLooksFor } from "@/lib/cover-text-looks";
import { applyCoverTextStyle, coverTextStyles } from "@/lib/cover-text-styles";
import { ALL_TEXT, TITLE_TEXT, coverTargetKey, coverTextPlan, isTitleOnly, type CoverTextTarget } from "@/lib/cover-text-target";
import type { CoverComposition, CoverElement, Policy } from "@/lib/types";
import { Segmented } from "../design-studio/controls";
import { useEditor, useTools } from "./context";
import type { EditorState } from "./editor-store";
import { inkOf } from "./follow-title";
import { unionOf, type Box } from "./geometry";
import { useCoverGround } from "./ground";
import { IDLE_LETTERING, letteringKey } from "./lettering";
import { aiArtwork, styleSource, targetLayers, textTarget } from "./title-lettering";
import styles from "./cover-editor.module.css";

type Restyle = (policy: Policy, composition: CoverComposition) => CoverComposition;
type Drawing = { policy: Policy; composition: CoverComposition };
/** What the cards are made from: the cover a style starts from, and the one on the page. */
type Source = Drawing & { present: CoverComposition; target: CoverTextTarget; ground: CoverGround | null; ready: boolean };

/** Wide enough to read the text at panel size, whatever its shape. */
const ASPECT = 1.6;
const LEAST_TITLE_WIDTH = 72;
const LEAST_TEXT_WIDTH = 35;
const WHOLE_PAGE: Box = { x: 0, y: 0, width: COVER_WIDTH_MM, height: COVER_HEIGHT_MM };
const FEW = 6;

type Settled = Pick<EditorState, "policy" | "history" | "styled">;

/** The cover at its last finished step, so the pictures do not follow every key and every drag. */
function useSettledCover(): Settled {
  const { editor } = useTools();
  const [settled, setSettled] = React.useState<Settled>(() => editor.get());
  React.useEffect(() => {
    const read = () => {
      const state = editor.get();
      if (state.live || state.editing || state.gesture) return;
      setSettled((current) => current.policy === state.policy && current.history.present === state.history.present && current.styled === state.styled ? current : state);
    };
    read();
    return editor.store.subscribe(read);
  }, [editor]);
  return settled;
}

/** The texts being styled on their background and shapes, without the other words and logos. All text is shown on the whole cover. */
function onlyTarget(composition: CoverComposition, target: CoverTextTarget): CoverComposition {
  if (!target.ids) return composition;
  const own = new Set(targetLayers(composition, target));
  // A hidden text that is selected is still shown in its styles.
  return { ...composition, elements: composition.elements.flatMap((element) => own.has(element) ? { ...element, visible: true } : element.type === "shape" || element.type === "image" ? element : []) };
}

/** The part of the page a picture shows: the texts as they are now and in the new style. */
function frameOf({ policy, composition, target }: Source, styled: CoverComposition): Box {
  if (!target.ids) return WHOLE_PAGE;
  const parts = [...(target.title ? [] : targetLayers(composition, target)), ...targetLayers(styled, target)];
  if (!parts.length) return { x: 0, y: 0, width: COVER_WIDTH_MM, height: COVER_WIDTH_MM / ASPECT };
  const area = unionOf(parts.map((part) => part.type === "text" && !part.rotation ? inkOf(policy, part) : coverElementAreaMm(part)));
  const room = Math.max(area.width, area.height * ASPECT) * 0.05 + 1;
  const width = Math.max(target.title ? LEAST_TITLE_WIDTH : LEAST_TEXT_WIDTH, area.width + room * 2, (area.height + room * 2) * ASPECT);
  // Texts far apart: a crop would show more empty table than cover.
  if (!isTitleOnly(target) && width > COVER_WIDTH_MM) return WHOLE_PAGE;
  const height = width / ASPECT;
  const place = (middle: number, size: number, page: number) => size >= page ? (page - size) / 2 : Math.min(page - size, Math.max(0, middle - size / 2));
  return { x: place(area.x + area.width / 2, width, COVER_WIDTH_MM), y: place(area.y + area.height / 2, height, COVER_HEIGHT_MM), width, height };
}

/** Whether two pictures look the same. Pictures inside a cover can be long data URLs, so those are compared as they are. */
export function sameDrawing(left: Drawing & { frame: Box }, right: Drawing & { frame: Box }): boolean {
  if (JSON.stringify(left.frame) !== JSON.stringify(right.frame)) return false;
  if (left.composition === right.composition && left.policy === right.policy) return true;
  const plain = (value: unknown) => JSON.stringify(value, (key, item: unknown) => key === "assetId" ? undefined : item);
  const pictures = ({ policy, composition: { background, elements } }: Drawing) => [background.assetId, ...elements.map((element) => element.type === "logo" ? element.assetId || policy.company.companyLogo : element.type === "image" ? element.assetId : undefined)];
  const words = ({ policy, composition: { elements } }: Drawing) => JSON.stringify(elements.map((element) => element.type === "text" ? coverTextValue(policy, element) : ""));
  const [a, b] = [pictures(left), pictures(right)];
  return a.length === b.length && a.every((picture, index) => picture === b[index]) && words(left) === words(right)
    && plain(left.composition.background) === plain(right.composition.background) && plain(left.composition.elements) === plain(right.composition.elements);
}

const StylePicture = React.memo(function StylePicture({ policy, composition, frame }: Drawing & { frame: Box }) {
  const { assetScope } = useTools();
  return (
    <span className={styles.stylePage} style={{ width: `${COVER_WIDTH_MM / frame.width * 100}%`, left: `${-frame.x / frame.width * 100}%`, top: `${-frame.y / frame.height * 100}%` }}>
      <CoverPage composition={composition} policy={policy} assetScope={assetScope} thumbnail />
    </span>
  );
}, sameDrawing);

/** True from the first time the element comes near the visible part of its panel. */
function useSeen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = React.useState(false);
  React.useEffect(() => {
    if (seen || !ref.current) return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setSeen(true); }, { rootMargin: "120px" });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref, seen]);
  return seen;
}

/** Whether these layers look the same. Their place in the stack is not part of a style. */
const alike = (left: readonly CoverElement[], right: readonly CoverElement[]) => JSON.stringify(left.map((element) => ({ ...element, zIndex: 0 }))) === JSON.stringify(right.map((element) => ({ ...element, zIndex: 0 })));

function StyleCard({ name, note, source, restyle, disabled }: { name: string; note?: string; source: Source; restyle: Restyle; disabled: boolean }) {
  const { editor, commands } = useTools();
  const card = React.useRef<HTMLButtonElement>(null);
  const seen = useSeen(card);
  const { target } = source;
  const styled = React.useMemo(() => seen && source.ready ? restyle(source.policy, source.composition) : null, [restyle, seen, source]);
  const drawn = React.useMemo(() => styled && { composition: onlyTarget(styled, source.target), frame: frameOf(source, styled) }, [styled, source]);
  const active = React.useMemo(() => Boolean(styled) && alike(targetLayers(styled!, source.target), targetLayers(source.present, source.target)), [styled, source]);
  const trying = React.useRef(false);
  const tryOut = () => {
    trying.current = true;
    editor.tryOut((policy) => (isTitleOnly(target) ? commands.withPushedText(restyle) : restyle)(policy, styleSource(editor.get(), target)));
  };
  const stopTrying = React.useCallback(() => {
    if (trying.current) editor.tryOut(null);
    trying.current = false;
  }, [editor]);
  // A card that goes away under the pointer or the focus sends no event.
  React.useEffect(() => stopTrying, [stopTrying]);
  return (
    <li className={styles.designItem}>
      <button
        ref={card}
        type="button"
        disabled={disabled}
        aria-label={`Use ${name}${note ? `, ${note.toLowerCase()}` : ""}`}
        aria-pressed={active}
        className={clsx(styles.designCard, styles.styleCard)}
        onClick={() => isTitleOnly(target) ? commands.letterTitle(restyle) : commands.styleText(target, restyle)}
        onPointerEnter={(event) => { if (event.pointerType === "mouse") tryOut(); }}
        onPointerLeave={stopTrying}
        // Only for the keyboard: a click already sets the style.
        onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) tryOut(); }}
        onBlur={stopTrying}
      >
        <span className={clsx(styles.thumb, styles.styleThumb)} data-whole={target.ids ? undefined : ""} aria-hidden="true" style={{ background: source.composition.background.color }}>
          {drawn ? <StylePicture policy={source.policy} {...drawn} /> : null}
        </span>
        <span className={styles.designName}>{name}{note ? <span className={styles.styleNote}>{note}</span> : null}</span>
      </button>
    </li>
  );
}

const TITLE_STYLES = coverTextStyles.map(({ id, name }): { id: string; name: string; restyle: Restyle } => ({ id, name, restyle: (policy, composition) => applyCoverTextStyle(policy, composition, id) }));
const nameOf = ({ lettering, lookId }: AICoverTextSuggestion) => (lettering ? coverTextStyles.find(({ id }) => id === lettering.styleId) : coverTextLooks.find(({ id }) => id === lookId))?.name ?? "Suggestion";

/** Locked text is shown in the styles it could have; none can be used before it is unlocked. */
function asIfFree(composition: CoverComposition, target: CoverTextTarget): CoverComposition {
  const { titled, ids } = coverTextPlan(composition, target);
  if (titled || ids.length || isTitleOnly(target)) return composition;
  const own = new Set(targetLayers(composition, target));
  return { ...composition, elements: composition.elements.map((element) => own.has(element) ? { ...element, locked: false } : element) };
}

/** The ready-made styles for a target: those for titles when the title is in it, looks when it is not. */
function choicesFor({ policy, composition, target, ground }: Source): { id: string; name: string; restyle: Restyle }[] {
  if (isTitleOnly(target)) return TITLE_STYLES;
  const { titled, ids } = coverTextPlan(composition, target);
  const only = target.ids ?? undefined;
  if (titled) return coverTextStyles.map(({ id, name }) => ({ id, name, restyle: (at, cover) => applyCoverTextSet(at, cover, id, { ids: only, ground }) }));
  return coverTextLooksFor(policy, composition, ids).map(({ id, name }) => ({ id, name, restyle: (at, cover) => only ? applyCoverTextLook(at, cover, only, id, { ground }) : applyCoverTextSet(at, cover, "", { lookId: id, ground }) }));
}

/** The words for what is styled. */
function wordsFor({ title, ids }: CoverTextTarget): { part: string; ask: string; more: string; busy: string; locked: string } {
  if (title && ids?.length === 0) return { part: "Title", ask: "New lettering with AI", more: "Suggest other lettering", busy: "Choosing lettering for your picture. You can keep working.", locked: "The title is locked, so its style cannot change." };
  const some = { more: "Suggest other styles", busy: "Choosing styles for your cover. You can keep working." };
  if (!ids) return { ...some, part: "All text", ask: "Style all text with AI", locked: "All text is locked, so its style cannot change." };
  return title || ids.length > 1
    ? { ...some, part: "These texts", ask: "Style with AI", locked: "These texts are locked, so their style cannot change." }
    : { ...some, part: "This text", ask: "Style with AI", locked: "This text is locked, so its style cannot change." };
}

/**
 * Ready-made styles, drawn with the cover's own words in their own place: for
 * the selected text, or for the title where nothing has to be selected. One
 * switch makes them for all text.
 */
export function TextStyles({ of }: { of: "selection" | "title" }) {
  const { editor, commands, assetScope } = useTools();
  const settled = useSettledCover();
  const present = settled.history.present.composition;
  const selection = useEditor((state) => state.selection);
  const chosen = React.useMemo(() => of === "title" ? TITLE_TEXT : textTarget(present, selection), [of, present, selection]);
  // Another selection starts with just that text again.
  const key = chosen && coverTargetKey(chosen);
  const [scope, setScope] = React.useState({ key, all: false });
  if (scope.key !== key) setScope({ key, all: false });
  const several = React.useMemo(() => coverTextCount(settled.policy, present) > 1, [settled.policy, present]);
  const whole = several && scope.key === key && scope.all;
  const target = whole ? ALL_TEXT : chosen;
  // The title styles know their ground from the cover itself.
  const { ground, loading } = useCoverGround(settled.policy, target && !isTitleOnly(target) ? present : null, assetScope, { layers: true });
  const latest = React.useMemo<Source | null>(() => target && { policy: settled.policy, present, composition: asIfFree(styleSource(settled, target), target), target, ground, ready: !loading }, [settled, present, target, ground, loading]);
  const source = React.useDeferredValue(latest);
  const all = useEditor((state) => state.allStyles);
  const choices = React.useMemo(() => source ? choicesFor(source) : [], [source]);
  // Leaving the panel while pointing at a style must not leave it on the page.
  React.useEffect(() => () => editor.tryOut(null), [editor]);
  if (!source || !target || !chosen) return null;

  const words = wordsFor(target);
  const plan = coverTextPlan(present, target);
  const locked = !plan.titled && !plan.ids.length;
  const shown = all ? choices : choices.slice(0, FEW);
  return (
    <div className={styles.textStyles}>
      {several ? (
        <Segmented label="Style" size="small" value={whole ? "all" : "part"} onChange={(next) => setScope({ key, all: next === "all" })}
          options={[{ value: "part", label: wordsFor(chosen).part }, { value: "all", label: "All text" }]} />
      ) : null}
      {locked ? (
        <div className={styles.lockedNote}>
          <Lock size={15} aria-hidden="true" /><span>{words.locked}</span>
          <button type="button" className={styles.quietButton} onClick={() => commands.unlock([...targetLayers(present, target).map(({ id }) => id), ...(of === "selection" ? selection : [])])}>Unlock</button>
        </div>
      ) : null}
      <AiStyles source={source} target={target} disabled={locked} />
      <ul className={styles.designGrid} aria-label="Text styles">
        {shown.map(({ id, name, restyle }) => <StyleCard key={id} name={name} source={source} restyle={restyle} disabled={locked} />)}
      </ul>
      {choices.length > FEW ? <button type="button" className={styles.wideButton} aria-expanded={all} onClick={() => editor.set({ allStyles: !all })}>{all ? "Show fewer" : `Show all ${choices.length}`}</button> : null}
    </div>
  );
}

function AiStyles({ source, target, disabled }: { source: Source; target: CoverTextTarget; disabled: boolean }) {
  const { lettering } = useTools();
  const key = React.useMemo(() => letteringKey(source.policy, source.composition, source.target), [source]);
  const { status, answer, problem } = useStore(lettering.store, (states) => states[key] ?? IDLE_LETTERING);
  const words = wordsFor(target);
  const on = isTitleOnly(target) && aiArtwork(source.composition) ? "your picture" : target.ids && !isTitleOnly(target) ? "this text" : "your cover";
  const asking = status === "asking";
  const mixed = answer?.source === "ai" && answer.suggestions.some((suggestion) => suggestion.source === "local");
  const control = React.useRef<HTMLButtonElement>(null);
  /** The focus is on a suggestion. A card that is taken away does not say that it lost it. */
  const onCard = React.useRef(false);
  // To the button and not to a new card, which would try its style on the page unasked.
  React.useLayoutEffect(() => { if (onCard.current && document.activeElement === document.body) control.current?.focus(); }, [answer]);
  return (
    <div className={styles.aiLettering}>
      {/* One button that asks and stops, so the keyboard focus stays on it. */}
      <div className={asking ? styles.aiBusy : undefined}>
        {asking ? <LoaderCircle key="wait" size={15} className={styles.spinner} aria-hidden="true" /> : null}
        {asking ? <span key="words">{words.busy}</span> : null}
        <button key="control" ref={control} type="button" disabled={disabled && !asking} className={asking ? styles.quietButton : styles.wideButton}
          // Holding Enter must not ask and stop in turn.
          onKeyDown={(event) => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}
          onClick={() => asking ? lettering.stop() : void lettering.ask(target)}>
          {asking ? "Stop" : <><Sparkles size={15} aria-hidden="true" />{status === "failed" ? "Try again" : answer ? words.more : words.ask}</>}
        </button>
      </div>
      {/* Read out when it changes, so it is always in the page. */}
      <div aria-live="polite" className={styles.aiAnswer}>
        {status === "failed" ? <p className={styles.problem}>{problem}</p> : null}
        {answer && status === "idle" ? (
          <p className={styles.quietText}>
            {answer.reason === "no-key" ? "There is no AI key on this server, so these are ready-made picks."
              : answer.source === "local" ? "The AI gave no usable answer, so these are ready-made picks."
                : `Suggested for ${on}.${mixed ? " Some are ready-made picks." : ""}`}
          </p>
        ) : null}
      </div>
      {answer ? (
        <>
          <ul className={styles.designGrid} aria-label={isTitleOnly(target) ? "Lettering suggestions" : "Style suggestions"} onFocus={() => { onCard.current = true; }} onBlur={() => { onCard.current = false; }}>
            {answer.suggestions.map((suggestion, index) => <Suggestion key={`${index} ${JSON.stringify(suggestion)}`} suggestion={suggestion} note={mixed && suggestion.source === "local" ? "Ready-made" : undefined} source={source} disabled={disabled} />)}
          </ul>
          <h4 className={styles.subTitle}>All text styles</h4>
        </>
      ) : null}
    </div>
  );
}

function Suggestion({ suggestion, note, source, disabled }: { suggestion: AICoverTextSuggestion; note?: string; source: Source; disabled: boolean }) {
  const { target, ground } = source;
  const restyle = React.useCallback<Restyle>((policy, composition) => applyAICoverText(policy, composition, target, suggestion, ground), [target, suggestion, ground]);
  return <StyleCard name={nameOf(suggestion)} note={note} source={source} restyle={restyle} disabled={disabled} />;
}
