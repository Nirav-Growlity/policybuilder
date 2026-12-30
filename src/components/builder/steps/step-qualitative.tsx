"use client";

import * as React from "react";
import { useBuilder } from "@/lib/store";
import { Panel } from "@/components/ui/panel";
import { Button } from "@/components/ui/button";
import { AIActionButton } from "@/components/ui/ai-action-button";
import { streamAI } from "@/lib/ai/client";
import { claimPolicySection } from "@/lib/ai/policy-writer";
import { areaItemId, encodeObjectives, newObjectives } from "@/lib/ai/policy-sections";
import { keepFinishedSentences, useGenerationStreams } from "@/lib/ai/use-generation-streams";
import { Composing, StreamField, StreamingItems, StreamingProse } from "@/components/ui/ai-stream";
import type { AIEdit } from "@/lib/ai/prompts";
import { objectiveKind } from "@/lib/ai/topic-edit";
import { Plus, Trash2 } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import { whileThisPolicyIsOpen } from "@/lib/policycraft-client-scope";
import { AnimatePresence, motion } from "motion/react";
import { AutosizeTextarea, StepRoot, authoring as ui, itemEnter } from "./authoring-ui";
import { topicRows } from "./row-ids";
import { QueuedBadge, useSectionWriting } from "./section-writing";
import { nextFreeRow, onRowEnter, sentObjectives, streamKeys, useRowEditor, useRowFocus } from "./topic-rows";

const isWritten = (objective: string) => Boolean(objective.trim());
const objectiveTexts = (objectives: unknown) => (Array.isArray(objectives) ? objectives : []).filter((item): item is string => typeof item === "string");

/** The objectives of each focus area, with the ids their rows keep while they are edited. */
const rows = topicRows<string>({
  read: (area) => {
    const { focusAreas, qualitative } = useBuilder.getState().policy;
    return focusAreas.includes(area) ? qualitative[area] ?? [] : null;
  },
  write: (area, objectives) => useBuilder.getState().updatePolicy((p) => ({ qualitative: { ...p.qualitative, [area]: objectives } })),
});

export function StepQualitative() {
  const { policy, updatePolicy } = useBuilder();
  const { push } = useToast();
  const streams = useGenerationStreams();
  const writing = useSectionWriting(streams);
  // Objectives that replace a streamed preview appear without an entrance, so the hand-off is invisible.
  const [settled, setSettled] = React.useState<ReadonlySet<string> | null>(null);
  React.useEffect(() => {
    if (!settled) return;
    const frame = requestAnimationFrame(() => setSettled(null));
    return () => cancelAnimationFrame(frame);
  }, [settled]);
  const focusRow = useRowFocus();
  const editRows = useRowEditor(streams);

  const areas = policy.focusAreas.filter(Boolean);

  React.useEffect(() => {
    updatePolicy((p) => {
      const next = { ...p.qualitative };
      let changed = false;
      for (const a of areas) {
        if (!next[a]) {
          next[a] = [];
          changed = true;
        }
      }
      return changed ? { qualitative: next } : {};
    });
  }, [areas.join("|")]);

  const generate = async (area: string, customPrompt?: string) => {
    const release = claimPolicySection(areaItemId("qualitative", area));
    const { reveal, signal } = streams.start(streamKeys.generate(area));
    const isOpen = whileThisPolicyIsOpen();
    try {
      const existing = (policy.qualitative[area] || []).filter(isWritten);
      const r = await streamAI({
        type: "qualitative",
        policy,
        areaIndex: policy.focusAreas.indexOf(area),
        customPrompt,
        existingContent: existing,
      }, {
        signal,
        onPartial: (partial) => reveal.set(encodeObjectives(partial.objectives)),
      });
      if (!isOpen()) return;
      if (r.objectives || signal.aborted) {
        const uniqueNew = newObjectives(r.objectives, existing, { stopped: signal.aborted, customPrompt });
        if (uniqueNew.length === 0) {
          push(signal.aborted ? "Stopped before an objective was finished" : "No new unique objectives generated", "info");
          return;
        }
        if (!signal.aborted) await reveal.finish(encodeObjectives(uniqueNew));
        if (!isOpen()) return;
        const added = rows.add(area, uniqueNew);
        if (!added) {
          push(`${area} was renamed or removed, so the new objectives were not added.`, "info");
          return;
        }
        setSettled(new Set(added));
        push(`Added ${uniqueNew.length} objective${uniqueNew.length === 1 ? "" : "s"}`, "success");
      }
    } catch {
      if (isOpen()) push("AI generation failed", "error");
    } finally {
      release();
      streams.end(streamKeys.generate(area), reveal);
    }
  };

  /** AI Write on an empty row: one new objective that adds to the topic's others. */
  const writeObjective = async (area: string, id: string, customPrompt?: string) => {
    const busyKey = streamKeys.row(id);
    const release = claimPolicySection(areaItemId("qualitative", area));
    const { reveal, signal } = streams.start(busyKey);
    const isOpen = whileThisPolicyIsOpen();
    try {
      const others = (rows.read(area) ?? []).filter((entry) => entry.id !== id && isWritten(entry.row)).map((entry) => entry.row);
      const r = await streamAI({
        type: "qualitative",
        policy,
        areaIndex: policy.focusAreas.indexOf(area),
        single: true,
        customPrompt,
        existingContent: others,
      }, {
        signal,
        onPartial: (partial) => reveal.set(objectiveTexts(partial.objectives)[0] ?? ""),
      });
      const isWaiting = () => isOpen() && rows.read(area)?.some((entry) => entry.id === id && !isWritten(entry.row));
      // The row was deleted, which also stops the writing, or another policy is open.
      if (!isWaiting()) return;
      const generated = objectiveTexts(r.objectives).find(isWritten)?.trim();
      const objective = signal.aborted && generated ? keepFinishedSentences(generated) : generated;
      if (!objective || (signal.aborted && !/[.!?]$/.test(objective))) {
        push(signal.aborted ? "Stopped before the objective was finished" : "No objective was generated", "info");
        return;
      }
      if (others.some((item) => item.trim().toLowerCase() === objective.toLowerCase())) {
        push("The AI repeated an objective this topic already has. Please try again.", "info");
        return;
      }
      const stoppedEarly = signal.aborted;
      if (!stoppedEarly) await reveal.finish(objective);
      if (!isWaiting()) return;
      if (signal.aborted && !stoppedEarly) { push("Stopped before the objective was finished", "info"); return; }
      update(area, id, objective);
      push("Objective written", "success");
    } catch {
      if (isOpen()) push("AI generation failed", "error");
    } finally {
      release();
      streams.end(busyKey, reveal);
    }
  };

  /** An AI edit of one row, or of every written row in the topic. */
  const edit = (area: string, panel: string, action: AIEdit, only?: string) => editRows<string>({
    rows,
    kind: objectiveKind,
    noun: "objective",
    topic: area,
    only,
    edit: action,
    panel,
    request: (sent) => ({ type: "qualitative", policy, areaIndex: policy.focusAreas.indexOf(area), existingContent: sentObjectives(sent), edit: action }),
  });

  const addRow = (area: string) => {
    const added = rows.add(area, [""]);
    if (added) focusRow(added[0]);
  };

  const remove = (area: string, id: string) => {
    streams.stop(streamKeys.row(id));
    rows.remove(area, id);
  };

  const update = (area: string, id: string, value: string) => rows.update(area, id, () => value);

  return (
    <StepRoot>
      {areas.map((area, i) => {
        const objs = rows.entries(area, policy.qualitative[area] || []);
        const panel = `objectives-${i + 1}`;
        const item = areaItemId("qualitative", area);
        const areaStream = writing.reveal(item, streamKeys.generate(area));
        // The builder's writer saves its objectives before all of them are shown, so until then only empty rows are listed here.
        const filling = writing.filling(item);
        const listed = filling ? objs.filter((entry) => !isWritten(entry.row)) : objs;
        const isBusy = Boolean(areaStream);
        const editStream = streams.reveal(streamKeys.edit(area));
        const editing = Boolean(editStream);
        const isRowBusy = (id: string) => streams.busy(streamKeys.row(id));
        const written = objs.filter((entry) => isWritten(entry.row)).length;
        return (
          <Panel
            key={area}
            id={panel}
            title={area}
            description={filling ? "Writing objectives" : `${written} objective${written === 1 ? "" : "s"}`}
            icon={<span className={ui.areaNumber} aria-label={`Focus area ${i + 1}`}>{i + 1}</span>}
            actions={
              <>
                {writing.queued(item) ? <QueuedBadge /> : null}
                <Button variant="secondary" size="sm" icon={<Plus size={14} />} disabled={editing} onClick={() => addRow(area)}>Add row</Button>
                {written > 0 && !filling ? (
                  <AIActionButton
                    label="AI edit"
                    collection="objectives"
                    context={`all objectives in ${area}`}
                    loading={editing}
                    disabled={isBusy || objs.some((entry) => isRowBusy(entry.id))}
                    hasContent
                    onGenerate={() => undefined}
                    onEdit={(action, instruction) => edit(area, panel, { action, instruction })}
                    onStop={() => streams.stop(streamKeys.edit(area))}
                  />
                ) : null}
                <AIActionButton
                  label="AI Generate"
                  context={area}
                  loading={isBusy}
                  disabled={editing}
                  onGenerate={(prompt) => generate(area, prompt)}
                  onStop={() => writing.stop(item, streamKeys.generate(area))}
                />
              </>
            }
          >
            {objs.length > 0 || areaStream ? (
              <ol className={ui.objectives}>
                <AnimatePresence initial={false}>
                  {listed.map(({ id, row: obj }, oi) => {
                    const refineStream = streams.reveal(streamKeys.row(id));
                    const filled = isWritten(obj);
                    return (
                    <motion.li key={id} data-row={id} className={ui.objective} {...itemEnter} initial={settled?.has(id) || writing.landed(item) ? false : itemEnter.initial}>
                      {refineStream || (editStream && filled) ? (
                        <StreamingProse
                          reveal={refineStream ?? editStream!}
                          item={filled ? id : undefined}
                          label={`${area} objective ${oi + 1}`}
                          className={`${ui.objectiveText} ${ui.streamCell}`}
                          fallback={filled ? <span className={ui.dimmed}>{obj}</span> : <Composing lines={1} compact note="Writing one objective" />}
                        />
                      ) : (
                      <AutosizeTextarea
                        value={obj}
                        onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => update(area, id, e.target.value)}
                        onKeyDown={(event) => onRowEnter(event, () => { const next = nextFreeRow(objs, id, isRowBusy); if (next) focusRow(next); else addRow(area); })}
                        readOnly={editing}
                        data-row-field={id}
                        placeholder="e.g. We train every operator before they handle hazardous materials"
                        aria-label={`${area} objective ${oi + 1}`}
                        className={`${ui.inline} ${ui.objectiveText}`}
                      />
                      )}
                      <div className={ui.rowActions}>
                        <AIActionButton
                          label="AI Write"
                          variant="ghost"
                          context={`${area} objective ${oi + 1}`}
                          loading={Boolean(refineStream)}
                          disabled={editing || filling}
                          onGenerate={(prompt) => writeObjective(area, id, prompt)}
                          onStop={() => streams.stop(streamKeys.row(id))}
                          hasContent={filled}
                          subject="objective"
                          onEdit={(action, instruction) => edit(area, panel, { action, instruction }, id)}
                        />
                        <button
                          type="button"
                          onClick={() => remove(area, id)}
                          className={ui.iconButton}
                          data-tone="danger"
                          disabled={editing}
                          aria-label={`Remove row ${oi + 1}`}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </motion.li>
                    );
                  })}
                </AnimatePresence>
                {areaStream ? (
                  <StreamingItems
                    reveal={areaStream}
                    waiting={<li className={ui.objective} aria-busy="true"><div className={`${ui.objectiveText} ${ui.streamCell}`}><Composing lines={2} compact note="Writing objectives for this focus area" /></div></li>}
                    render={([text], index, writing) => (
                      <li key={`streaming-${index}`} className={ui.objective} aria-busy={writing || undefined}>
                        <StreamField text={text ?? ""} writing={writing} className={`${ui.objectiveText} ${ui.streamCell}`} />
                        <div className={`${ui.rowActions} ${ui.streamSpacer}`} aria-hidden="true" inert>
                          <AIActionButton label="AI edit" variant="ghost" onGenerate={() => undefined} />
                          <span className={ui.iconButton}><Trash2 size={15} /></span>
                        </div>
                      </li>
                    )}
                  />
                ) : null}
              </ol>
            ) : (
              <div className={ui.empty}>No objectives yet. Add a row or use AI Generate.</div>
            )}
          </Panel>
        );
      })}
    </StepRoot>
  );
}
