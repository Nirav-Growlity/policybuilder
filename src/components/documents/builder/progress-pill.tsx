"use client";

import { useSopBuilder } from "@/lib/sop/store";
import { enabledSops, isSopWritten } from "../manual-helpers";
import { useSopBuilderActions } from "./builder-context";
import { WritingPill } from "./writing-pill";

/** "9 of 14 written": opens a list of the SOPs still to write, each with Retry or Write. */
export function ProgressPill() {
  const manual = useSopBuilder((state) => state.manual!);
  const generation = useSopBuilder((state) => state.generation);
  const select = useSopBuilder((state) => state.select);
  const { generate, retry, cancelGeneration } = useSopBuilderActions();
  const sops = enabledSops(manual);
  const remaining = sops.filter((sop) => !isSopWritten(sop));
  const statusOf = (id: string) => {
    const status = generation[id]?.status;
    return !status || status === "done" ? "idle" : status;
  };
  const idle = remaining.filter((sop) => statusOf(sop.id) === "idle");

  return (
    <WritingPill
      written={sops.length - remaining.length}
      total={sops.length}
      running={sops.some((sop) => statusOf(sop.id) === "writing" || statusOf(sop.id) === "queued")}
      failed={sops.some((sop) => statusOf(sop.id) === "failed")}
      heading={remaining.length ? `${remaining.length} ${remaining.length === 1 ? "SOP" : "SOPs"} to write` : "Every SOP is written"}
      groups={[{ rows: remaining.map((sop) => ({
        id: sop.id,
        title: sop.title || "Untitled SOP",
        status: statusOf(sop.id),
        failedText: /not wired up/i.test(generation[sop.id]?.error ?? "") ? "AI not available yet" : undefined,
        onOpen: () => select({ kind: "sop", sopId: sop.id }),
        onWrite: () => { if (statusOf(sop.id) === "failed") retry(sop.id); else generate([sop.id]); },
      })) }]}
      onStop={cancelGeneration}
      writeAll={{ count: idle.length, onClick: () => generate(idle.map((sop) => sop.id)) }}
      doneText="Review each SOP, then export from Review & export."
    />
  );
}
