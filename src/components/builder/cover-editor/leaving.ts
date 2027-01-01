import { flushPendingNavigation } from "@/lib/policycraft-navigation-flush";

// The part of the Navigation API used here; older browsers do not have it.
type BackEvent = Event & { navigationType: string; destination: { key: string; sameDocument: boolean } };
type NavigationLike = EventTarget & { traverseTo(key: string): { committed: Promise<unknown>; finished: Promise<unknown> } };

/** The browser refuses to go anywhere until it has let go of the Back that was held. */
const RELEASE_MS = 30;

/**
 * Lets Back and Forward leave only after the last change is saved. They stay
 * inside the app, so the browser gives no warning, and Next takes the page away
 * before any popstate listener of the builder can hold it. Returns what undoes it.
 */
export function saveBeforeBack(target: Window, { flush, onFailure, save = flushPendingNavigation }: { flush: () => void; onFailure: (cause: unknown) => void; save?: () => Promise<void> }): () => void {
  const navigation = (target as Window & { navigation?: NavigationLike }).navigation;
  if (!navigation) return () => undefined;
  let state: "here" | "saving" | "leaving" = "here";
  const onNavigate = (event: Event) => {
    const { navigationType, destination } = event as BackEvent;
    // Next changes the address in the middle of a React update, when nothing may be stored yet.
    if (destination.sameDocument && navigationType !== "traverse") return queueMicrotask(flush);
    flush();
    // Another document has the browser's own warning. A second Back in a row cannot be held.
    if (navigationType !== "traverse" || !destination.sameDocument || state === "leaving" || !event.cancelable) return;
    event.preventDefault();
    if (state === "saving") return;
    state = "saving";
    void save().then(async () => {
      await new Promise((resolve) => setTimeout(resolve, RELEASE_MS));
      state = "leaving";
      const { committed, finished } = navigation.traverseTo(destination.key);
      // Everything is saved by now; if the browser will not go, the next Back does.
      await Promise.allSettled([committed, finished]);
    }, onFailure).finally(() => { state = "here"; });
  };
  navigation.addEventListener("navigate", onNavigate);
  return () => navigation.removeEventListener("navigate", onNavigate);
}
