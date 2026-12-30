import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AICoverWorkflow, generateAndApplyAICover, generateAutomaticAICover, generateRequestedAICover, showCoverGeneration } from "./ai-cover-workflow";
import { makeSamplePolicy, useBuilder } from "@/lib/store";
import { usePolicyCraftScope } from "@/lib/policycraft-client-scope";
import type { PolicyCraftWorkspaceScope } from "@/lib/policycraft-access-types";
import type { CoverComposition } from "@/lib/types";

const FIRST: PolicyCraftWorkspaceScope = { userId: "manager-a", role: "manager", organizationId: 11, organizationName: "Northwind", documentId: "policy-a" };
const COMPOSITION: CoverComposition = {
  schemaVersion: 1,
  sourceTemplateId: "ai-generated",
  background: { color: "#ffffff", fit: "cover", focalPoint: { x: 50, y: 50 } },
  elements: [],
};

test("AI cover workflow is separate and does not require an existing manual cover", () => {
  const markup = renderToStaticMarkup(React.createElement(AICoverWorkflow, {
    policy: makeSamplePolicy(),
    onApply: () => undefined,
  }));

  assert.match(markup, /AI cover/i);
  assert.match(markup, /Generate AI cover/);
  assert.doesNotMatch(markup, /Current AI cover/);
  assert.doesNotMatch(markup, /Imported policy|reference policy/);
});

test("preview and export callers share one in-flight AI cover generation", async () => {
  const composition = COMPOSITION;
  usePolicyCraftScope.getState().setScope(FIRST);
  const policy = makeSamplePolicy();
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return new Response(JSON.stringify({ composition }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const applied: CoverComposition[] = [];
    const [previewResult, exportResult] = await Promise.all([
      generateAndApplyAICover(policy, (next) => { applied.push(next); }),
      generateAndApplyAICover(policy, (next) => { applied.push(next); }),
    ]);

    assert.equal(requests, 1);
    assert.deepEqual(previewResult, composition);
    assert.deepEqual(exportResult, composition);
    assert.deepEqual(applied, [composition, composition]);
  } finally {
    usePolicyCraftScope.getState().setScope(null);
    globalThis.fetch = originalFetch;
  }
});

/** Asks for a cover in one place, goes to another, and lets the cover arrive there. Returns what was applied and what was sent to the library. */
async function leaveWhileGenerating(to: PolicyCraftWorkspaceScope | null) {
  const originalFetch = globalThis.fetch;
  const saved: { orgId: string | null; policyType: string }[] = [];
  const applied: CoverComposition[] = [];
  let arrive: ((response: Response) => void) | undefined;
  globalThis.fetch = async (input, init) => {
    const { pathname, searchParams } = new URL(String(input), "https://policycraft.invalid");
    if (pathname === "/api/policycraft/ai-cover") return await new Promise<Response>((resolve) => { arrive = resolve; });
    assert.equal(pathname, "/api/policycraft/cover-templates");
    if (init?.method !== "POST") return Response.json({ templates: [] });
    saved.push({ orgId: searchParams.get("orgId"), policyType: (JSON.parse(String(init.body)) as { policyType: string }).policyType });
    return Response.json({ id: "saved" });
  };
  const { setScope } = usePolicyCraftScope.getState();
  try {
    setScope(FIRST);
    const pending = generateAndApplyAICover(makeSamplePolicy(), (next) => { applied.push(next); }, FIRST);
    // The builder has no workspace while it opens another policy.
    if (to !== FIRST) setScope(null);
    setScope(to);
    arrive!(Response.json({ composition: COMPOSITION }));
    const outcome = await pending.then(() => "applied", (cause: Error) => cause.message);
    return { applied, saved, outcome };
  } finally {
    setScope(null);
    globalThis.fetch = originalFetch;
  }
}

test("a cover goes to the policy it was asked for, and else to the library of its organization", async () => {
  const left = "This policy is no longer open.";
  const kept = [{ orgId: "11", policyType: makeSamplePolicy().policyType }];
  assert.deepEqual(await leaveWhileGenerating(FIRST), { applied: [COMPOSITION], saved: [], outcome: "applied" });
  assert.deepEqual(await leaveWhileGenerating({ ...FIRST, documentId: "policy-b" }), { applied: [], saved: kept, outcome: left }, "another policy of the same organization");
  assert.deepEqual(await leaveWhileGenerating({ ...FIRST, organizationId: 12, organizationName: "Contoso" }), { applied: [], saved: kept, outcome: left }, "another organization");
  assert.deepEqual(await leaveWhileGenerating(null), { applied: [], saved: kept, outcome: left }, "no policy at all");
});

test("a cover being made is only shown in the policy it is for", () => {
  const { setScope } = usePolicyCraftScope.getState();
  const shown = () => useBuilder.getState().isAICoverGenerating;
  try {
    setScope(FIRST);
    const endFirst = showCoverGeneration();
    assert.equal(shown(), true);

    setScope({ ...FIRST, documentId: "policy-b" });
    assert.equal(shown(), false);

    // The first cover arrives while the second policy makes its own.
    const endSecond = showCoverGeneration();
    endFirst();
    assert.equal(shown(), true);
    endSecond();
    assert.equal(shown(), false);
  } finally {
    setScope(null);
  }
});

test("a policy whose text changes meanwhile still pays for one automatic cover", async () => {
  const originalFetch = globalThis.fetch;
  const arrive: ((response: Response) => void)[] = [];
  globalThis.fetch = () => new Promise<Response>((resolve) => { arrive.push(resolve); });
  const { setScope } = usePolicyCraftScope.getState();
  const policy = makeSamplePolicy();
  const applied: string[] = [];
  const ask = (name: string, title: string) => generateAutomaticAICover({ ...policy, purpose: title } as typeof policy, () => { applied.push(name); }, FIRST);
  try {
    setScope(FIRST);
    const preview = ask("preview", "One section");
    const download = ask("download", "Two sections");
    assert.equal(arrive.length, 1, "one request");
    assert.equal(useBuilder.getState().isAICoverGenerating, true);
    arrive[0](Response.json({ composition: COMPOSITION }));
    assert.deepEqual(await Promise.all([preview, download]), [COMPOSITION, COMPOSITION]);
    assert.deepEqual(applied, ["preview"], "applied once");
    assert.equal(useBuilder.getState().isAICoverGenerating, false);

    // After a failure the next one asks again.
    const failed = ask("retry", "Three sections");
    arrive[1](Response.json({ error: "busy" }, { status: 503 }));
    await assert.rejects(failed);
    const again = ask("again", "Three sections");
    assert.equal(arrive.length, 3);
    arrive[2](Response.json({ composition: COMPOSITION }));
    await again;

    // One the user asked for with the button serves the preview and a download too.
    const requested = generateRequestedAICover({ ...policy, purpose: "Four sections" } as typeof policy, () => { applied.push("button"); }, FIRST);
    const joined = ask("joined", "Five sections");
    assert.equal(arrive.length, 4);
    arrive[3](Response.json({ composition: COMPOSITION }));
    await Promise.all([requested, joined]);
    assert.deepEqual(applied, ["preview", "again", "button"]);
  } finally {
    setScope(null);
    globalThis.fetch = originalFetch;
  }
});
