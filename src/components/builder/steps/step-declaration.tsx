"use client";

import * as React from "react";
import { useBuilder } from "@/lib/store";
import { Panel } from "@/components/ui/panel";
import { AIActionButton } from "@/components/ui/ai-action-button";
import { streamAI } from "@/lib/ai/client";
import type { AIEdit } from "@/lib/ai/prompts";
import { EDIT_DONE } from "@/lib/ai/policy-edit";
import { keepFinishedSentences, useGenerationStreams } from "@/lib/ai/use-generation-streams";
import { BookOpen, Flag, MapPin } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import { getSection } from "@/lib/sections";
import { claimPolicySection } from "@/lib/ai/policy-writer";
import { sectionText, sectionTextPatch } from "@/lib/ai/policy-sections";
import { whileThisPolicyIsOpen } from "@/lib/policycraft-client-scope";
import { StepRoot, WritingField } from "./authoring-ui";
import { QueuedBadge, useSectionWriting } from "./section-writing";

const SECTIONS: {
  key: "preface" | "declaration" | "scope";
  title: string;
  icon: React.ReactNode;
  hint: string;
}[] = [
  {
    key: "preface",
    title: "Preface",
    icon: <BookOpen size={17} strokeWidth={1.8} />,
    hint: "Mention your industry, your commitment, and the standards you align with.",
  },
  {
    key: "declaration",
    title: "Policy declaration",
    icon: <Flag size={17} strokeWidth={1.8} />,
    hint: "State clearly what the company commits to and how it will be achieved.",
  },
  {
    key: "scope",
    title: "Scope",
    icon: <MapPin size={17} strokeWidth={1.8} />,
    hint: "Mention all employees, contractors, suppliers, sites and operational activities.",
  },
];

export function StepDeclaration() {
  const { policy, updatePolicy } = useBuilder();
  const { push } = useToast();
  const streams = useGenerationStreams();
  const writing = useSectionWriting(streams);

  const generate = async (key: "preface" | "declaration" | "scope" | "definitions", customPrompt?: string, edit?: AIEdit) => {
    const release = claimPolicySection(key);
    const { reveal, signal } = streams.start(key);
    const isOpen = whileThisPolicyIsOpen();
    const name = key[0].toUpperCase() + key.slice(1);
    try {
      const r = await streamAI({ type: key, policy, customPrompt, existingContent: sectionText(policy, key), edit }, {
        signal,
        onPartial: (partial) => reveal.set(partial.text ?? ""),
      });
      if (!isOpen()) return;
      // A stopped edit would cut the section short, so it changes nothing.
      if (edit && signal.aborted) { push(`${name} stopped. Nothing was changed.`, "info"); return; }
      const text = signal.aborted ? keepFinishedSentences(r.text ?? "") : r.text;
      if (text) {
        await reveal.finish(text);
        if (!isOpen()) return;
        updatePolicy((p) => sectionTextPatch(p, key, text));
        push(signal.aborted ? `${name} stopped. Finished sentences were kept.` : edit ? `${name} ${EDIT_DONE[edit.action]}.` : `${name} generated`, signal.aborted ? "info" : "success");
      } else if (signal.aborted) {
        push(`${name} stopped before any text was written`, "info");
      }
    } catch {
      if (isOpen()) push("AI generation failed", "error");
    } finally {
      release();
      streams.end(key, reveal);
    }
  };

  const definitionsStream = writing.reveal("definitions", "definitions");

  return (
    <StepRoot>
      {SECTIONS.filter((s) => getSection(policy, s.key)?.enabled).map((s) => {
        const value = policy.declaration[s.key];
        const stream = writing.reveal(s.key, s.key);
        const configured = getSection(policy, s.key);
        return (
          <Panel
            key={s.key}
            id={`section-${s.key}`}
            title={configured?.title || s.title}
            icon={s.icon}
            actions={
              <>
                {writing.queued(s.key) ? <QueuedBadge /> : null}
                <AIActionButton
                  label="AI Write"
                  loading={Boolean(stream)}
                  onGenerate={(prompt) => generate(s.key, prompt)}
                  onStop={() => writing.stop(s.key, s.key)}
                  hasContent={Boolean(value.trim())}
                  onEdit={(action, instruction) => generate(s.key, undefined, { action, instruction })}
                />
              </>
            }
          >
            <WritingField
              value={value}
              label={configured?.title || s.title}
              busy={Boolean(stream)}
              stream={stream}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                updatePolicy((p) => sectionTextPatch(p, s.key, e.target.value))
              }
              placeholder={s.hint}
            />
          </Panel>
        );
      })}

      {getSection(policy, "definitions")?.enabled && (
        <Panel
          id="section-definitions"
          title={getSection(policy, "definitions")?.title || "Definition & Methodology"}
          icon={<BookOpen size={17} strokeWidth={1.8} />}
          actions={
            <>
              {writing.queued("definitions") ? <QueuedBadge /> : null}
              <AIActionButton
                label="AI Write"
                loading={Boolean(definitionsStream)}
                onGenerate={(prompt) => generate("definitions", prompt)}
                onStop={() => writing.stop("definitions", "definitions")}
                hasContent={Boolean(policy.definitions?.content?.trim())}
                onEdit={(action, instruction) => generate("definitions", undefined, { action, instruction })}
              />
            </>
          }
        >
          <WritingField
            value={policy.definitions?.content || ""}
            label={getSection(policy, "definitions")?.title || "Definition & Methodology"}
            busy={Boolean(definitionsStream)}
            stream={definitionsStream}
            onChange={(e) => updatePolicy((p) => sectionTextPatch(p, "definitions", e.target.value))}
          />
        </Panel>
      )}
    </StepRoot>
  );
}
