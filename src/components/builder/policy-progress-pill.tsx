"use client";

import * as React from "react";
import { WritingPill, type WritingRow } from "@/components/documents/builder/writing-pill";
import { useToast } from "@/components/ui/toast";
import { isSectionEmpty, policySectionItems, sectionsWithoutArea, type PolicySectionItem } from "@/lib/ai/policy-sections";
import { sectionsToWrite, stopPolicyWriting, usePolicyWriter, writePolicySections } from "@/lib/ai/policy-writer";
import { useBuilder } from "@/lib/store";

const sections = (count: number) => `${count} ${count === 1 ? "section" : "sections"}`;

/** What a screen reader hears: the start, each failure and the end, not every section in between. */
function useAnnouncement(running: boolean, failed: string[], left: number) {
  const failures = failed.join(", ");
  const [seen, setSeen] = React.useState({ running: false, failures: "" });
  const [text, setText] = React.useState("");
  if (seen.running !== running || seen.failures !== failures) {
    setSeen({ running, failures });
    if (running && !seen.running) setText(`AI is writing ${sections(left)}.`);
    else if (seen.running && !running) setText(!left ? "AI has finished. Every section is written." : failed.length ? `AI writing has ended. Not written: ${failures}.` : `AI writing has stopped. ${sections(left)} left to write.`);
    else if (running && failures.length > seen.failures.length) setText(`Not written: ${failures}.`);
  }
  return text;
}

/** "9 of 22 written": opens a list of the sections still to write, with the focus areas under Objectives and Targets. */
export function PolicyProgressPill({ onOpen }: { onOpen: (item: PolicySectionItem) => void }) {
  const policy = useBuilder((state) => state.policy);
  const writer = usePolicyWriter();
  const { push } = useToast();
  const { statuses, claimed } = writer;
  const items = policySectionItems(policy);
  const withoutArea = sectionsWithoutArea(policy);
  const remaining = items.filter((item) => isSectionEmpty(policy, item));
  const total = items.length + withoutArea.length;
  const left = remaining.length + withoutArea.length;
  const failed = remaining.filter((item) => statuses[item.id] === "failed");
  const running = items.some((item) => statuses[item.id] === "queued" || statuses[item.id] === "writing");
  const waiting = sectionsToWrite(policy, writer);
  const write = (ids?: string[]) => writePolicySections(push, { ids });
  const announcement = useAnnouncement(running, failed.map((item) => item.area ? `${item.title} for ${item.area}` : item.title), left);

  const row = (item: PolicySectionItem): WritingRow => ({
    id: item.id,
    title: item.area ?? item.title,
    status: claimed.includes(item.id) ? "writing" : statuses[item.id] ?? "idle",
    onOpen: () => onOpen(item),
    onWrite: () => write([item.id]),
  });
  // Neighbouring sections without focus areas share one untitled list.
  const groups: { title?: string; rows: WritingRow[] }[] = [];
  for (const item of remaining) {
    const title = item.area ? item.title : undefined;
    const last = groups.at(-1);
    if (last && last.title === title) last.rows.push(row(item));
    else groups.push({ title, rows: [row(item)] });
  }
  if (withoutArea.length) groups.push({ rows: withoutArea.map((item) => ({ id: item.id, title: item.title, status: "idle", statusText: "Choose a focus area first", onOpen: () => onOpen(item) })) });

  return (
    <>
      <WritingPill
        written={total - left}
        total={total}
        running={running}
        failed={failed.length > 0}
        heading={left ? `${sections(left)} to write` : "Every section is written"}
        groups={groups}
        onStop={stopPolicyWriting}
        writeAll={{ count: waiting.length, onClick: () => write() }}
        doneText="Review each section, then export from Review & export."
      />
      <span className="sr-only" role="status" aria-live="polite" data-writing-announcement="">{announcement}</span>
    </>
  );
}
