"use client";

import { WritingPill } from "@/components/documents/builder/writing-pill";
import { enabledChapters, isChapterWritten } from "@/components/documents/handbook-helpers";
import { useHandbookBuilder } from "@/lib/handbook/store";
import { useHandbookBuilderActions } from "./handbook-builder-context";

/** "9 of 14 written": opens a list of the chapters still to write, each with Retry or Write. */
export function HandbookProgressPill() {
  const manual = useHandbookBuilder((state) => state.manual!);
  const generation = useHandbookBuilder((state) => state.generation);
  const select = useHandbookBuilder((state) => state.select);
  const { generate, retry, cancelGeneration } = useHandbookBuilderActions();
  const chapters = enabledChapters(manual);
  const remaining = chapters.filter((chapter) => !isChapterWritten(chapter));
  const statusOf = (id: string) => {
    const status = generation[id]?.status;
    return !status || status === "done" ? "idle" : status;
  };
  const idle = remaining.filter((chapter) => statusOf(chapter.id) === "idle");

  return (
    <WritingPill
      written={chapters.length - remaining.length}
      total={chapters.length}
      running={chapters.some((chapter) => statusOf(chapter.id) === "writing" || statusOf(chapter.id) === "queued")}
      failed={chapters.some((chapter) => statusOf(chapter.id) === "failed")}
      heading={remaining.length ? `${remaining.length} ${remaining.length === 1 ? "chapter" : "chapters"} to write` : "Every chapter is written"}
      groups={[{ rows: remaining.map((chapter) => ({
        id: chapter.id,
        title: chapter.title || "Untitled chapter",
        status: statusOf(chapter.id),
        failedText: /not wired up/i.test(generation[chapter.id]?.error ?? "") ? "AI not available yet" : undefined,
        onOpen: () => select({ kind: "chapter", chapterId: chapter.id }),
        onWrite: () => { if (statusOf(chapter.id) === "failed") retry(chapter.id); else generate([chapter.id]); },
      })) }]}
      onStop={cancelGeneration}
      writeAll={{ count: idle.length, onClick: () => generate(idle.map((chapter) => chapter.id)) }}
      doneText="Review each chapter, then export from Review & export."
    />
  );
}
