import { createStore, type StoreApi } from "zustand/vanilla";
import { aiCoverLetteringBody, coverTitleBox, type AICoverLetteringResponse } from "@/lib/ai/cover";
import { aiCoverTextBody, type AICoverTextResponse } from "@/lib/ai/cover-looks";
import { touches } from "@/lib/cover-text-looks/setting";
import { TITLE_TEXT, coverTargetKey, isTitleOnly, targetTexts, type CoverTextTarget } from "@/lib/cover-text-target";
import type { CoverComposition, Policy } from "@/lib/types";
import type { CoverEditorApi } from "./editor-store";
import { aiArtwork, styleSource } from "./title-lettering";

export type LetteringState = {
  status: "idle" | "asking" | "failed";
  answer: AICoverTextResponse | null;
  problem: string | null;
};

export const IDLE_LETTERING: LetteringState = { status: "idle", answer: null, problem: null };
/** Answers kept for texts that are looked at in turn. */
const KEPT = 20;

export type SendLettering = (body: string, signal: AbortSignal) => Promise<Response>;
export type Lettering = ReturnType<typeof createLettering>;

async function problemOf(response: Response, title: boolean): Promise<string> {
  if (response.status === 401) return "You are signed out. Sign in again, then try once more.";
  if (response.status === 403) return "You do not have permission to do this in this workspace.";
  if (response.status === 404) return "The picture of this cover could not be found, so there is nothing to match the lettering to.";
  if (response.status === 409) return "This stopped because you asked for other styles. Try again.";
  if (response.status === 413) return "This policy is too large to send.";
  if (response.status === 422) return "The picture of this cover could not be read.";
  if (response.status === 429) return "Lettering for this cover is already being made. Try again in a few seconds.";
  return title ? "New lettering could not be made. Try again." : "New styles could not be made. Try again.";
}

/**
 * What an answer belongs to: the texts, where they stand, and what is under
 * them. A text keeps its row and the side it hangs from in every look, and the
 * title fills the same box in every style, so putting a suggestion on the cover
 * does not end its answer. Moving them does: a suggestion holds the title's
 * place and colors for that place.
 */
export function letteringKey(policy: Policy, composition: CoverComposition, target: CoverTextTarget): string {
  const box = target.title ? coverTitleBox(policy, composition) : undefined;
  const artwork = isTitleOnly(target) ? aiArtwork(composition) : null;
  if (artwork) return JSON.stringify([coverTargetKey(target), artwork, box]);
  const texts = targetTexts(composition, target);
  const places = texts.map(({ id, x, y, width, align, rotation }) => [id, Math.round(align === "left" ? x : align === "right" ? x + width : x + width / 2), Math.round(y), rotation]);
  const rest = composition.elements.filter((element) => element.type !== "text" && element.role !== "titleAccent" && (target.title || texts.some((text) => touches(text, element)))).map((element) => ({ ...element, zIndex: 0 }));
  // A picture inside the cover is long; its length and end tell it apart.
  return JSON.stringify([coverTargetKey(target), box, places, composition.background, rest], (_key, value: unknown) => typeof value === "string" && value.startsWith("data:") ? `${value.length}:${value.slice(-40)}` : value);
}

/**
 * Asks the AI for styles for the title, some texts or all of them. An answer is
 * only ever offered: the cover changes when the user picks one. It is shown for
 * the texts it was made for, as long as nothing under them changes.
 */
export function createLettering(editor: CoverEditorApi, scopeKey: () => string, send: SendLettering) {
  /** By what they belong to, the last one asked for at the end. */
  const store: StoreApi<Readonly<Record<string, LetteringState>>> = createStore(() => ({}));
  /** Styles already offered, oldest first, so asking again brings others. */
  const seen = new Map<string, string[]>();
  let running: { key: string; target: CoverTextTarget; scope: string; control: AbortController } | null = null;

  const keyOf = (target: CoverTextTarget) => letteringKey(editor.get().policy, styleSource(editor.get(), target), target);
  const read = (key: string): LetteringState => store.getState()[key] ?? IDLE_LETTERING;

  function write(key: string, state: LetteringState) {
    const { [key]: old, ...others } = store.getState();
    void old;
    const kept = Object.entries(others).slice(-(KEPT - 1));
    store.setState(Object.fromEntries(state === IDLE_LETTERING ? kept : [...kept, [key, state]]), true);
  }

  /** Stops waiting. What was offered before stays. */
  function stop() {
    if (!running) return;
    const { key, control } = running;
    running = null;
    control.abort();
    const { answer } = read(key);
    write(key, answer ? { ...IDLE_LETTERING, answer } : IDLE_LETTERING);
  }

  async function ask(target: CoverTextTarget = TITLE_TEXT) {
    editor.rest();
    stop();
    const { policy, history: { present } } = editor.get();
    const cover = styleSource(editor.get(), target);
    const key = letteringKey(policy, cover, target);
    const title = isTitleOnly(target);
    // The artwork of a generated cover is known to the server, which has more to say about lettering on it.
    const artwork = title ? aiArtwork(cover) : null;
    const mine = { key, target, scope: scopeKey(), control: new AbortController() };
    running = mine;
    write(key, { status: "asking", answer: read(key).answer, problem: null });
    const finish = (state: Partial<LetteringState>) => {
      if (running !== mine) return;
      running = null;
      write(key, scopeKey() === mine.scope && keyOf(target) === key ? { ...read(key), ...state } : IDLE_LETTERING);
    };
    // The server reads the title's place from the cover as it is here.
    const shown: Policy = { ...policy, ...(present.slot === "ai" ? { aiCoverComposition: cover } : { coverComposition: cover }), activeCoverVariant: present.slot };
    const offered = seen.get(key) ?? [];
    try {
      const response = await send(artwork ? aiCoverLetteringBody(shown, artwork, offered) : aiCoverTextBody(policy, cover, target, offered), mine.control.signal);
      if (!response.ok) return finish({ status: "failed", problem: await problemOf(response, title) });
      const given = await response.json() as AICoverTextResponse | AICoverLetteringResponse;
      if (!Array.isArray(given?.suggestions) || !given.suggestions.length) return finish({ status: "failed", problem: title ? "No lettering came back. Try again." : "No styles came back. Try again." });
      const suggestions = given.suggestions.map((item) => "styleId" in item ? { lettering: item, source: item.source } : item);
      if (running === mine) {
        const ids = suggestions.flatMap(({ lettering, lookId }) => lettering?.styleId ?? lookId ?? []);
        seen.set(key, [...offered.filter((id) => !ids.includes(id)), ...ids]);
      }
      finish({ status: "idle", answer: { ...given, suggestions } });
    } catch {
      finish({ status: "failed", problem: "The server could not be reached. Check your connection and try again." });
    }
  }

  return {
    store,
    read,
    keyOf,
    ask,
    stop,
    /** Stops asking once the cover under those texts changes. Returns the way to stop watching. */
    watch() {
      let { composition } = editor.get().history.present;
      const release = editor.store.subscribe(({ history: { present } }) => {
        if (present.composition === composition) return;
        composition = present.composition;
        if (running && keyOf(running.target) !== running.key) stop();
      });
      return () => {
        release();
        stop();
      };
    },
  };
}
