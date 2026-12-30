// Programmatic navigations that leave the builder (such as signing out from the
// account menu) are not seen by its anchor/popstate/beforeunload guards. The
// builder registers its save flush here so those callers can await it first.
type NavigationFlush = () => Promise<void>;

/** The saved policy the builder shows, with its version as this window last loaded or saved it. */
type OpenDraft = { documentId: string; lockVersion: () => number };

let active: { flush: NavigationFlush; save: NavigationFlush; draft?: OpenDraft } | null = null;

/** `save` stores what there is now and ends nothing that is running; `flush` gets the builder ready to be left. */
export function registerNavigationFlush(flush: NavigationFlush, save: NavigationFlush = flush, draft?: OpenDraft): () => void {
  const mine = { flush, save, draft };
  active = mine;
  return () => {
    if (active === mine) active = null;
  };
}

/** Resolves once any pending builder save has landed; rejects if it cannot. */
export async function flushPendingNavigation(): Promise<void> {
  await active?.flush();
}

/** For a Save button inside the builder: resolves once the changes made so far are stored. The user stays. */
export async function savePendingChanges(): Promise<void> {
  await active?.save();
}

/** The version of this policy in this window, or undefined when the builder does not show it. A save on its way does not count yet. */
export function openDraftVersion(documentId: string | undefined): number | undefined {
  return active?.draft && active.draft.documentId === documentId ? active.draft.lockVersion() : undefined;
}
