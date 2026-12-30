export type DraftSave<T> = (payload: T) => Promise<void>;

export function createDraftAutosave<T>(delayMs = 900) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { payload: T; save: DraftSave<T> } | null = null;
  let saving = false;
  let cancelled = false;
  let failure: unknown = null;
  let drainPromise: Promise<void> | null = null;
  let resolveIdle: (() => void) | null = null;
  let waiting: { resolve: () => void; reject: (cause: unknown) => void }[] = [];

  function turnAway(cause: unknown) {
    const left = waiting;
    waiting = [];
    left.forEach(({ reject }) => reject(cause));
  }

  function idlePromise(): Promise<void> {
    return new Promise((resolve) => { resolveIdle = resolve; });
  }

  function scheduleDrain() {
    if (cancelled || saving || !pending || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void drain();
    }, delayMs);
  }

  function schedule(payload: T, save: DraftSave<T>) {
    if (cancelled) return;
    pending = { payload, save };
    failure = null;
    scheduleDrain();
  }

  async function drain() {
    if (cancelled || saving || !pending) return;
    saving = true;
    drainPromise = idlePromise();
    try {
      while (!cancelled && pending) {
        const next = pending;
        const served = waiting;
        pending = null;
        waiting = [];
        try {
          await next.save(next.payload);
          served.forEach(({ resolve }) => resolve());
        } catch (error) {
          served.forEach(({ reject }) => reject(error));
          turnAway(error);
          // The caller owns visible error state. Retain the failure so a
          // navigation flush cannot mistake it for a completed save.
          failure = error;
          pending = null;
          break;
        }
      }
    } finally {
      saving = false;
      const resolve = resolveIdle;
      resolveIdle = null;
      resolve?.();
      drainPromise = null;
      scheduleDrain();
    }
  }

  /**
   * Saves this payload without the delay. Settles as soon as it, or a newer one that took its place, is stored, so it
   * also ends while the draft goes on changing. flush() waits until nothing is left.
   */
  function saveNow(payload: T, save: DraftSave<T>): Promise<void> {
    if (cancelled) return Promise.reject(new Error("The draft is closed."));
    const stored = new Promise<void>((resolve, reject) => { waiting.push({ resolve, reject }); });
    schedule(payload, save);
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!saving) void drain();
    return stored;
  }

  async function flush(): Promise<void> {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!saving && pending) void drain();
    if (saving && drainPromise) await drainPromise;
    if (pending && !cancelled) return flush();
    if (failure) throw failure;
  }

  return {
    schedule,
    saveNow,
    flush,
    isSaving: () => saving,
    hasPending: () => pending !== null,
    cancel() {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending = null;
      turnAway(new Error("The draft is closed."));
      if (!saving) {
        const resolve = resolveIdle;
        resolveIdle = null;
        resolve?.();
      }
    },
  };
}
