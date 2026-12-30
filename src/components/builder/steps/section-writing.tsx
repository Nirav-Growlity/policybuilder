"use client";

import { Badge } from "@/components/ui/panel";
import { stopPolicySection, usePolicyWriter } from "@/lib/ai/policy-writer";
import { useHeldWhilePressing } from "@/lib/ai/press-hold";
import type { useGenerationStreams } from "@/lib/ai/use-generation-streams";

/**
 * A section can be written by its own AI button, which runs in the step, or by the writer for the whole policy, which
 * runs in the builder. The step shows both the same way. `id` names the section, `key` the button's stream.
 */
export function useSectionWriting(streams: ReturnType<typeof useGenerationStreams>) {
  const { statuses, reveals, landed } = useHeldWhilePressing(usePolicyWriter());
  return {
    reveal: (id: string, key: string) => streams.reveal(key) ?? reveals[id],
    /** The builder's writer is filling the section. Its text is saved before all of it is shown. */
    filling: (id: string) => Boolean(reveals[id]),
    queued: (id: string) => statuses[id] === "queued",
    /** The saved text has just replaced the revealed text, so it appears without an entrance. */
    landed: (id: string) => landed.includes(id),
    stop: (id: string, key: string) => {
      streams.stop(key);
      stopPolicySection(id);
    },
  };
}

/** The section waits for the AI. It can still be written by hand, which takes it out of the queue. */
export function QueuedBadge() {
  return <Badge variant="muted">Queued</Badge>;
}
