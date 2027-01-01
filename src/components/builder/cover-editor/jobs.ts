/** Uploads that are still going on, each until its picture is in place. */
export function createJobs() {
  const running = new Set<Promise<boolean>>();
  return {
    busy: () => running.size > 0,
    /** `work` resolves to whether it succeeded, and does not reject. */
    add(work: Promise<boolean>): Promise<boolean> {
      running.add(work);
      void work.finally(() => running.delete(work));
      return work;
    },
    /** Resolves once nothing is running, also what was added meanwhile. False when something failed. */
    async finished(): Promise<boolean> {
      let fine = true;
      while (running.size) fine = (await Promise.all(running)).every(Boolean) && fine;
      return fine;
    },
  };
}
