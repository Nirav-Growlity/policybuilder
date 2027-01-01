"use client";

import * as React from "react";
import { useBuilder } from "@/lib/store";
import { Panel } from "@/components/ui/panel";
import { Input } from "@/components/ui/input";
import { SelectMenu } from "@/components/ui/select-menu";
import { Button } from "@/components/ui/button";
import { AIActionButton } from "@/components/ui/ai-action-button";
import { correctGrammar, streamAI } from "@/lib/ai/client";
import { claimPolicySection } from "@/lib/ai/policy-writer";
import { areaItemId, encodeTargets, finishedTargets, newTargets, targetRows } from "@/lib/ai/policy-sections";
import { useGenerationStreams } from "@/lib/ai/use-generation-streams";
import { Composing, StreamField, StreamingItems, StreamingProse } from "@/components/ui/ai-stream";
import type { TextReveal } from "@/lib/ai/text-reveal";
import type { QuantitativeTarget } from "@/lib/types";
import type { AIEdit } from "@/lib/ai/prompts";
import { alignTargetYears, getQuantitativeYearOptions, includeCurrentYear, isCompleteQuantitativeYear, normalizeQuantitativeTarget, REPORTING_FREQUENCY, reselectTargetYear, syncQuantitativeAreas, TARGET_PERIOD, validateQuantitativeTarget, type YearSelection } from "@/lib/quantitative";
import { Plus, Trash2, TriangleAlert } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useToast } from "@/components/ui/toast";
import { whileThisPolicyIsOpen } from "@/lib/policycraft-client-scope";
import { visibleQuantitativeAreas } from "@/lib/focus-area-catalog";
import { targetKind } from "@/lib/ai/topic-edit";
import { AutosizeTextarea, StepRoot, authoring as ui } from "./authoring-ui";
import { topicRows } from "./row-ids";
import { QueuedBadge, useSectionWriting } from "./section-writing";
import { nextFreeRow, onRowEnter, sentTargets, streamKeys, useRowEditor, useRowFocus } from "./topic-rows";

const isWritten = (row: QuantitativeTarget) => Boolean(row.target.trim());

/** A key for each topic that does not depend on its position. Topics that share a name are numbered. */
function topicKeys(areas: { area: string }[]) {
  const seen = new Map<string, number>();
  return areas.map(({ area }) => {
    const count = seen.get(area) ?? 0;
    seen.set(area, count + 1);
    return count ? `${area}\u0000${count}` : area;
  });
}
const findTopic = (areas: { area: string }[], topic: string) => topicKeys(areas).indexOf(topic);

/** The targets of each topic, with the ids their rows keep while they are edited. */
const rows = topicRows<QuantitativeTarget>({
  read: (topic) => {
    const { quantitative } = useBuilder.getState().policy;
    return quantitative[findTopic(quantitative, topic)]?.targets ?? null;
  },
  write: (topic, targets) => useBuilder.getState().updatePolicy((p) => {
    const at = findTopic(p.quantitative, topic);
    return { quantitative: p.quantitative.map((area, index) => index === at ? { ...area, targets } : area) };
  }),
});

function TargetTableHead() {
  return (
    <thead><tr>
      <th>Target description</th>
      <th className="w-[144px]">Reporting target</th>
      <th className="w-[134px]">Baseline year</th>
      <th className="w-[134px]">Deadline</th>
      <th className="w-[150px]"><span className="sr-only">Actions</span></th>
    </tr></thead>
  );
}

/** Rows the AI is still writing. The description types in, then each year and the basis settle in once known. */
function StreamingTargetRows({ reveal, reportingPeriod }: { reveal: TextReveal; reportingPeriod: "FY" | "CY" }) {
  const cell = (value: string, known: boolean) => known ? <span key={value} className={ui.cellValue}>{value}</span> : <span className={ui.cellPending} aria-hidden="true" />;
  return (
    <StreamingItems
      reveal={reveal}
      waiting={(
        <tr className={ui.tableRow} aria-busy="true">
          <td><div className={`${ui.cellText} ${ui.streamCell}`}><Composing lines={2} compact note="Writing measurable targets for this topic" /></div></td>
          <td>{cell("", false)}</td><td>{cell("", false)}</td><td>{cell("", false)}</td><td />
        </tr>
      )}
      render={([text = "", baseline = "", deadline = "", basis = ""], index, writing) => {
        const annual = basis === REPORTING_FREQUENCY;
        const basisKnown = annual || basis === TARGET_PERIOD;
        return (
          <tr key={`streaming-${index}`} className={ui.tableRow} aria-busy={writing || undefined}>
            <td><StreamField text={text} writing={writing && !baseline && !deadline && !basis} className={`${ui.cellText} ${ui.streamCell}`} /></td>
            <td>{cell(basis, basisKnown)}</td>
            <td>{annual ? <span className={ui.cellEmpty}>—</span> : cell(baseline, isCompleteQuantitativeYear(baseline, reportingPeriod))}</td>
            <td>{annual ? <span className={ui.cellEmpty}>—</span> : cell(deadline, isCompleteQuantitativeYear(deadline, reportingPeriod))}</td>
            <td><div className={`${ui.rowActions} ${ui.streamSpacer}`} aria-hidden="true" inert><AIActionButton label="AI edit" variant="ghost" onGenerate={() => undefined} /><span className={ui.iconButton}><Trash2 size={15} /></span></div></td>
          </tr>
        );
      }}
    />
  );
}

export function StepQuantitative() {
  const { policy, updatePolicy } = useBuilder();
  const { push } = useToast();
  const streams = useGenerationStreams();
  const writing = useSectionWriting(streams);
  const focusRow = useRowFocus();
  const editRows = useRowEditor(streams);
  const [streamingTopic, setStreamingTopic] = React.useState<string | null>(null);
  const [addingTopic, setAddingTopic] = React.useState(false);
  const [topicName, setTopicName] = React.useState("");
  const [checkingTopic, setCheckingTopic] = React.useState(false);
  const reportingPeriod = policy.company.reportingPeriod || "FY";
  const yearOptions = React.useMemo(() => getQuantitativeYearOptions(reportingPeriod), [reportingPeriod]);
  const areas = React.useMemo(() => policy.focusAreas.filter(Boolean), [policy.focusAreas]);
  const topics = topicKeys(policy.quantitative);
  const visibleQuantitative = visibleQuantitativeAreas(policy).map((area) => ({ area, index: policy.quantitative.indexOf(area) }));

  const normalize = React.useCallback(
    (target: Parameters<typeof normalizeQuantitativeTarget>[0]) => normalizeQuantitativeTarget(target, reportingPeriod),
    [reportingPeriod]
  );

  React.useEffect(() => {
    updatePolicy((p) => {
      const quantitative = syncQuantitativeAreas(p.quantitative, areas, p.company.reportingPeriod || "FY");
      const changed = JSON.stringify(quantitative) !== JSON.stringify(p.quantitative);
      return changed ? { quantitative } : {};
    });
  }, [areas, reportingPeriod, updatePolicy]);

  // Rows saved before descriptions followed the dropdowns are brought into line once, when the step opens.
  React.useEffect(() => {
    let moved = 0;
    updatePolicy((p) => {
      const quantitative = p.quantitative.map((area) => ({
        ...area,
        targets: area.targets.map((row) => {
          const target = alignTargetYears(row);
          if (target === row.target) return row;
          moved += 1;
          return { ...row, target };
        }),
      }));
      return moved ? { quantitative } : {};
    });
    if (moved) push(`Updated the years in ${moved} target description${moved === 1 ? "" : "s"} to match the selected years`, "info");
  }, [push, updatePolicy]);

  const generate = async (topic: string, customPrompt?: string) => {
    const areaIndex = topics.indexOf(topic);
    const busyKey = streamKeys.generate(topic);
    const release = claimPolicySection(areaItemId("quantitative", topic));
    const { reveal, signal } = streams.start(busyKey);
    const isOpen = whileThisPolicyIsOpen();
    try {
      const existing = (policy.quantitative[areaIndex]?.targets || []).filter(isWritten);
      const r = await streamAI({ type: "quantitative", policy, areaIndex, customPrompt, existingContent: existing }, {
        signal,
        onPartial: (partial) => reveal.set(encodeTargets(partial.targets)),
      });
      if (!isOpen()) return;
      if (r.targets || signal.aborted) {
        const uniqueNew = newTargets(r.targets, existing, reportingPeriod, { stopped: signal.aborted, customPrompt });
        if (uniqueNew.length === 0) {
          push(signal.aborted ? "Stopped before a target was finished" : "No new targets generated", "info");
          return;
        }
        if (!signal.aborted) await reveal.finish(encodeTargets(uniqueNew));
        if (!isOpen()) return;
        if (!rows.add(topic, uniqueNew)) {
          push(`${policy.quantitative[areaIndex]?.area ?? "This topic"} was renamed or removed, so the new targets were not added.`, "info");
          return;
        }
        if (uniqueNew.some((target) => validateQuantitativeTarget(target).length)) push("Some generated targets need a quick percentage or year review", "info");
        push(`Added ${uniqueNew.length} target${uniqueNew.length === 1 ? "" : "s"}`, "success");
      }
    } catch {
      if (isOpen()) push("AI generation failed", "error");
    } finally {
      release();
      streams.end(busyKey, reveal);
    }
  };

  const addTopic = async () => {
    const draft = topicName.trim();
    if (!draft || checkingTopic || streams.busy("topic")) return;
    setCheckingTopic(true);
    let run: ReturnType<typeof streams.start> | null = null;
    const isOpen = whileThisPolicyIsOpen();
    try {
      const area = await correctGrammar(draft);
      if (!isOpen()) return;
      if (policy.quantitative.some((q) => q.area.toLowerCase() === area.toLowerCase())) {
        push("A quantitative topic with this name already exists", "info");
        return;
      }
      if (area !== draft) push("Spelling and grammar corrected", "success");
      setCheckingTopic(false);
      setStreamingTopic(area);
      run = streams.start("topic");
      const { reveal, signal } = run;
      const r = await streamAI({ type: "quantitative-topic", policy, areaName: area }, {
        signal,
        onPartial: (partial) => reveal.set(encodeTargets(partial.targets)),
      });
      const targets = targetRows(finishedTargets(r.targets, signal.aborted), reportingPeriod);
      if (!signal.aborted) await reveal.finish(encodeTargets(targets));
      if (!isOpen()) return;
      updatePolicy((p) => {
        // A focus area can take this name while the targets are written. They join it then.
        const same = p.quantitative.findIndex((q) => q.area.toLowerCase() === area.toLowerCase());
        if (same >= 0) return { quantitative: p.quantitative.map((q, i) => i === same ? { ...q, targets: [...q.targets, ...targets] } : q) };
        return { quantitative: [...p.quantitative, { area, targets: targets.length ? targets : [normalize({})] }] };
      });
      setTopicName("");
      setAddingTopic(false);
      push(signal.aborted ? "Quantitative topic added. Generation was stopped." : "Quantitative topic added", signal.aborted ? "info" : "success");
    } catch {
      if (isOpen()) push("Could not add the quantitative topic", "error");
    } finally {
      setCheckingTopic(false);
      setStreamingTopic(null);
      if (run) streams.end("topic", run.reveal);
    }
  };

  const addRow = (topic: string) => {
    const added = rows.add(topic, [normalize({})]);
    if (added) focusRow(added[0]);
  };

  const removeRow = (topic: string, id: string) => {
    streams.stop(streamKeys.row(id));
    rows.remove(topic, id);
  };

  /** The dropdowns decide the years, so choosing one also changes it in the description. */
  const yearSelections = React.useRef(new Map<string, YearSelection>());
  const chooseYear = (topic: string, id: string, field: "baseline" | "deadline", value: string) => rows.update(topic, id, (current) => {
    const { row, selection } = reselectTargetYear(current, field, value, yearSelections.current.get(id));
    yearSelections.current.set(id, selection);
    return { ...current, baseline: row.baseline, deadline: row.deadline, target: row.target };
  });

  const editDescription = (topic: string, id: string, event: React.ChangeEvent<HTMLTextAreaElement>) => {
    const { value } = event.target;
    // The spelling check writes its result back as a scripted event, from text read before the years were matched.
    const scripted = !event.nativeEvent.isTrusted;
    rows.update(topic, id, (row) => ({ ...row, target: scripted ? alignTargetYears({ ...row, target: value }) : value }));
  };

  /** After typing: a year in the description that differs from the dropdown is set back to the selected one. */
  const finishTyping = (topic: string, id: string) => {
    const row = rows.read(topic)?.find((entry) => entry.id === id)?.row;
    if (!row) return;
    const target = alignTargetYears(row);
    if (target === row.target) return;
    rows.update(topic, id, (current) => ({ ...current, target }));
    push("The description uses the selected years. To change a year, use the Baseline year or Deadline dropdown.", "info");
  };

  const updateReportingFrequency = (topic: string, id: string, reportingFrequency: typeof REPORTING_FREQUENCY | typeof TARGET_PERIOD) => {
    rows.update(topic, id, (row) => normalize({ ...row, reportingFrequency, ...(reportingFrequency === REPORTING_FREQUENCY ? { baseline: "", deadline: "" } : {}) }));
  };

  /** AI Write on an empty row: one new target that adds to the topic's others. Years or a basis chosen in the row are kept. */
  const writeTarget = async (topic: string, id: string, customPrompt?: string) => {
    const current = rows.read(topic) ?? [];
    const row = current.find((entry) => entry.id === id)?.row;
    if (!row) return;
    const others = current.filter((entry) => entry.id !== id && isWritten(entry.row)).map((entry) => entry.row);
    const { baseline, deadline, reportingFrequency } = row;
    const untouched = normalize({});
    const chosen = baseline !== untouched.baseline || deadline !== untouched.deadline || reportingFrequency !== untouched.reportingFrequency;
    const busyKey = streamKeys.row(id);
    const release = claimPolicySection(areaItemId("quantitative", topic));
    const { reveal, signal } = streams.start(busyKey);
    const isOpen = whileThisPolicyIsOpen();
    try {
      const r = await streamAI({ type: "quantitative", policy, areaIndex: topics.indexOf(topic), single: true, customPrompt, existingContent: others, ...(chosen ? { rowSettings: { baseline, deadline, reportingFrequency } } : {}) }, {
        signal,
        onPartial: (partial) => reveal.set(finishedTargets(partial.targets)[0]?.target ?? ""),
      });
      const isWaiting = () => isOpen() && rows.read(topic)?.some((entry) => entry.id === id && !isWritten(entry.row));
      // The row was deleted, which also stops the writing, or another policy is open.
      if (!isWaiting()) return;
      const generated = signal.aborted ? undefined : finishedTargets(r.targets)[0];
      if (!generated) {
        push(signal.aborted ? "Stopped before the target was finished" : "No target was generated", "info");
        return;
      }
      const target = targetRows([generated], reportingPeriod)[0];
      if (others.some((item) => item.target.trim().toLowerCase() === target.target.trim().toLowerCase())) {
        push("The AI repeated a target this topic already has. Please try again.", "info");
        return;
      }
      await reveal.finish(target.target);
      if (!isWaiting()) return;
      if (signal.aborted) { push("Stopped before the target was finished", "info"); return; }
      rows.update(topic, id, () => target);
      if (validateQuantitativeTarget(target).length) push("Review the target's percentage or year wording", "info");
      push("Target written", "success");
    } catch {
      if (isOpen()) push("AI generation failed", "error");
    } finally {
      release();
      streams.end(busyKey, reveal);
    }
  };

  /** An AI edit of one row, or of every written row in the topic. */
  const edit = (topic: string, panel: string, action: AIEdit, only?: string) => editRows<QuantitativeTarget>({
    rows,
    kind: targetKind(reportingPeriod),
    noun: "target",
    topic,
    only,
    edit: action,
    panel,
    request: (sent) => ({ type: "quantitative", policy, areaIndex: topics.indexOf(topic), existingContent: sentTargets(sent), edit: action }),
    onDone: (results) => {
      if (results.some(({ row }) => validateQuantitativeTarget(row).length)) push(results.length === 1 ? "Review the target's percentage or year wording" : "Some targets need a quick percentage or year review", "info");
    },
  });

  return (
    <StepRoot>
      <div className={ui.toolbar}>
        <AnimatePresence mode="wait" initial={false}>
          {!addingTopic ? (
            <motion.div key="add-topic" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }}>
              <Button variant="secondary" size="sm" icon={<Plus size={14} />} onClick={() => setAddingTopic(true)}>Add topic</Button>
            </motion.div>
          ) : (
            <motion.div
              key="topic-composer"
              className={`${ui.composer} ${ui.topicComposer}`}
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            >
              <span className={ui.composerIcon} aria-hidden="true"><Plus size={16} /></span>
              <Input autoFocus value={topicName} data-grammar-checking={checkingTopic ? "true" : undefined} disabled={checkingTopic || streams.busy("topic")} onChange={(e) => setTopicName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addTopic(); } }} placeholder="Name a new quantitative-only topic..." aria-label="New quantitative topic" className={ui.composerInput} />
              <Button variant="ghost" size="sm" disabled={streams.busy("topic")} onClick={() => { setAddingTopic(false); setTopicName(""); }}>Cancel</Button>
              <Button variant="primary" size="sm" loading={checkingTopic || streams.busy("topic")} disabled={checkingTopic || streams.busy("topic")} onClick={() => { void addTopic(); }} className={ui.composerAdd}>Generate targets</Button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {visibleQuantitative.map(({ area: q, index: qi }) => {
        const topic = topics[qi];
        const panel = `targets-${qi + 1}`;
        const entries = rows.entries(topic, q.targets);
        const item = areaItemId("quantitative", topic);
        const areaStream = writing.reveal(item, streamKeys.generate(topic));
        // The builder's writer saves its targets before all of them are shown, so until then only empty rows are listed here.
        const filling = writing.filling(item);
        const listed = filling ? entries.filter((entry) => !isWritten(entry.row)) : entries;
        const editStream = streams.reveal(streamKeys.edit(topic));
        const editing = Boolean(editStream);
        const isRowBusy = (id: string) => streams.busy(streamKeys.row(id));
        const written = q.targets.filter(isWritten).length;
        return (
        <Panel
          key={topic}
          id={panel}
          title={q.area}
          description={filling ? "Writing targets" : `${written} target${written === 1 ? "" : "s"}`}
          icon={<span className={ui.areaNumber} aria-label={`Topic ${qi + 1}`}>{qi + 1}</span>}
          actions={<>{writing.queued(item) ? <QueuedBadge /> : null}<Button variant="secondary" size="sm" icon={<Plus size={14} />} disabled={editing} onClick={() => addRow(topic)}>Add row</Button>{written > 0 && !filling ? <AIActionButton label="AI edit" collection="targets" context={`all targets in ${q.area}`} loading={editing} disabled={Boolean(areaStream) || entries.some((entry) => isRowBusy(entry.id))} hasContent onGenerate={() => undefined} onEdit={(action, instruction) => edit(topic, panel, { action, instruction })} onStop={() => streams.stop(streamKeys.edit(topic))} /> : null}<AIActionButton label="AI Generate" context={q.area} disabled={editing} loading={Boolean(areaStream)} onGenerate={(prompt) => generate(topic, prompt)} onStop={() => writing.stop(item, streamKeys.generate(topic))} /></>}
        >
          {q.targets.length === 0 && !areaStream ? (
            <div className={ui.empty}>No targets yet. Add a row or use AI Generate.</div>
          ) : (
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <TargetTableHead />
              <tbody>{listed.map(({ id, row: target }, ti) => {
                const refineStream = streams.reveal(streamKeys.row(id));
                const filled = isWritten(target);
                // The row's own dropdowns wait too: a year chosen now would not reach the text the AI is writing.
                const locked = editing || Boolean(refineStream);
                return (
                <tr key={id} data-row={id} className={ui.tableRow}>
                  <td>{refineStream || (editStream && filled)
                    ? <StreamingProse reveal={refineStream ?? editStream!} item={filled ? id : undefined} label={`${q.area} target ${ti + 1}`} className={`${ui.cellText} ${ui.streamCell}`} fallback={filled ? <span className={ui.dimmed}>{target.target}</span> : <Composing lines={1} compact note="Writing one target" />} />
                    : <AutosizeTextarea value={target.target} onChange={(e) => editDescription(topic, id, e)} onBlur={() => finishTyping(topic, id)} onKeyDown={(event) => onRowEnter(event, () => { const next = nextFreeRow(entries, id, isRowBusy); if (next) focusRow(next); else addRow(topic); })} readOnly={editing} data-row-field={id} placeholder="e.g. Reduce specific energy consumption by 15%" aria-label={`${q.area} target ${ti + 1}`} className={`${ui.inline} ${ui.cellText}`} />}
                    {(() => {
                      const issues = validateQuantitativeTarget(target);
                      if (!issues.length) return null;
                      return (
                        <div className={ui.cellIssues}>
                          {issues.map((issue) => <p key={issue} className={ui.warning}><TriangleAlert size={13} aria-hidden="true" />{issue}</p>)}
                        </div>
                      );
                    })()}
                  </td>
                  <td><SelectMenu size="compact" disabled={locked} value={target.reportingFrequency || TARGET_PERIOD} onValueChange={(value) => updateReportingFrequency(topic, id, value as typeof REPORTING_FREQUENCY | typeof TARGET_PERIOD)} options={[{ value: TARGET_PERIOD, label: "Target period" }, { value: REPORTING_FREQUENCY, label: "Annually" }]} aria-label="Reporting target" className={ui.cellSelect} /></td>
                  <td>{target.reportingFrequency === REPORTING_FREQUENCY ? <span className={ui.cellEmpty}>—</span> : <SelectMenu size="compact" disabled={locked} value={target.baseline} onValueChange={(value) => chooseYear(topic, id, "baseline", value)} options={includeCurrentYear(yearOptions.baseline, target.baseline).map((year) => ({ value: year, label: year }))} placeholder="Year" searchable={false} aria-label="Baseline year" className={ui.cellSelect} />}</td>
                  <td>{target.reportingFrequency === REPORTING_FREQUENCY ? <span className={ui.cellEmpty}>—</span> : <SelectMenu size="compact" disabled={locked} value={target.deadline} onValueChange={(value) => chooseYear(topic, id, "deadline", value)} options={includeCurrentYear(yearOptions.deadline, target.deadline).map((year) => ({ value: year, label: year }))} placeholder="Year" searchable={false} aria-label="Deadline" className={ui.cellSelect} />}</td>
                  <td><div className={ui.rowActions}><AIActionButton label="AI Write" variant="ghost" context={`${q.area} target ${ti + 1}`} disabled={editing || filling} loading={Boolean(refineStream)} onGenerate={(prompt) => writeTarget(topic, id, prompt)} onStop={() => streams.stop(streamKeys.row(id))} hasContent={filled} subject="target" onEdit={(action, instruction) => edit(topic, panel, { action, instruction }, id)} /><button type="button" onClick={() => removeRow(topic, id)} className={ui.iconButton} data-tone="danger" disabled={editing} aria-label={`Remove row ${ti + 1}`}><Trash2 size={15} /></button></div></td>
                </tr>
                );
              })}
              {areaStream ? <StreamingTargetRows reveal={areaStream} reportingPeriod={reportingPeriod} /> : null}
              </tbody>
            </table>
          </div>
          )}
        </Panel>
        );
      })}

      {streamingTopic && streams.reveal("topic") ? (
        <Panel
          title={streamingTopic}
          description="Writing targets"
          icon={<span className={ui.areaNumber} aria-hidden="true">{policy.quantitative.length + 1}</span>}
          actions={<AIActionButton label="AI Generate" loading onGenerate={() => undefined} onStop={() => streams.stop("topic")} />}
        >
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <TargetTableHead />
              <tbody><StreamingTargetRows reveal={streams.reveal("topic")!} reportingPeriod={reportingPeriod} /></tbody>
            </table>
          </div>
        </Panel>
      ) : null}
    </StepRoot>
  );
}
