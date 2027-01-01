import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AICoverWorkflow, createdPolicyCover, followEarlierCover, generateAndApplyAICover, generateAutomaticAICover, generateRequestedAICover, showCoverGeneration } from "./ai-cover-workflow";
import { makeSamplePolicy, useBuilder } from "@/lib/store";
import { closeOpenPolicy, usePolicyCraftScope } from "@/lib/policycraft-client-scope";
import { registerNavigationFlush } from "@/lib/policycraft-navigation-flush";
import type { PolicyCraftWorkspaceScope } from "@/lib/policycraft-access-types";
import type { CoverComposition, Policy } from "@/lib/types";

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

/** Its covers stay in memory, so the other tests use another policy. */
const LEFT_POLICY = { ...FIRST, documentId: "policy-left" };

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
    setScope(LEFT_POLICY);
    const pending = generateAndApplyAICover(makeSamplePolicy(), (next) => { applied.push(next); }, LEFT_POLICY);
    // The builder has no workspace while it opens another policy.
    if (to !== LEFT_POLICY) setScope(null);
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
  assert.deepEqual(await leaveWhileGenerating(LEFT_POLICY), { applied: [COMPOSITION], saved: [], outcome: "applied" });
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

const settle = () => new Promise((resolve) => setTimeout(resolve, 15));

/** The open policy with a faked server. `server.stored` is the cover another window saved with the policy, `storedMade` the covers listed there as made for it. */
async function withServer(run: (server: { covers: { policy: Policy; arrive: (response: Response) => void }[]; library: number; stored?: CoverComposition; storedMade?: string[]; version?: number }) => Promise<void>) {
  const originalFetch = globalThis.fetch;
  const server: Parameters<typeof run>[0] = { covers: [], library: 0 };
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input), "https://policycraft.invalid");
    if (pathname.startsWith("/api/policycraft/documents/")) return Response.json({ document: { lockVersion: server.version, state: { policy: { aiCoverComposition: server.stored, madeAICovers: server.storedMade } } } });
    if (pathname === "/api/policycraft/ai-cover") return await new Promise<Response>((resolve) => { server.covers.push({ policy: (JSON.parse(String(init!.body)) as { policy: Policy }).policy, arrive: resolve }); });
    if (init?.method !== "POST") return Response.json({ templates: [] });
    server.library += 1;
    return Response.json({ id: "saved" });
  };
  try {
    useBuilder.getState().setPolicy(makeSamplePolicy());
    usePolicyCraftScope.getState().setScope(FIRST);
    await run(server);
    await settle();
  } finally {
    usePolicyCraftScope.getState().setScope(null);
    globalThis.fetch = originalFetch;
  }
}
const policyNow = () => useBuilder.getState().policy;
const edit = (patch: Partial<Policy>) => useBuilder.getState().updatePolicy(() => patch);
const madeCover = () => Response.json({ composition: COMPOSITION });

test("a policy whose text changes meanwhile still pays for one automatic cover, kept once", async () => withServer(async (server) => {
  const preview = generateAutomaticAICover();
  edit({ monitoring: "Changed meanwhile." });
  const download = generateAutomaticAICover();
  await settle();
  edit({ monitoring: "And again." });
  const third = generateAutomaticAICover();
  assert.equal(server.covers.length, 1, "one request");
  assert.equal(useBuilder.getState().isAICoverGenerating, true);
  server.covers[0].arrive(madeCover());
  const covers = await Promise.all([preview, download, third]);
  assert.ok(covers.every((cover) => cover === covers[0]));
  assert.equal(policyNow().activeCoverVariant, "ai");
  assert.equal(policyNow().monitoring, "And again.");
  await settle();
  assert.equal(useBuilder.getState().isAICoverGenerating, false);
  assert.equal(server.library, 1);
}));

test("after a failed cover the next one asks again, and one asked for with the button serves everyone", async () => withServer(async (server) => {
  const failed = generateAutomaticAICover();
  await settle();
  server.covers[0].arrive(Response.json({ error: "OpenAI API key is not configured." }, { status: 503 }));
  await assert.rejects(failed, /AI covers are not available yet/);
  await settle();
  const applied: string[] = [];
  const requested = generateRequestedAICover(policyNow(), () => { applied.push("button"); }, FIRST);
  const joined = generateAutomaticAICover();
  await settle();
  assert.equal(server.covers.length, 2);
  server.covers[1].arrive(madeCover());
  await Promise.all([requested, joined]);
  assert.deepEqual(applied, ["button"]);
}));

test("the cover of a new policy waits for its turn, and whoever needs one meanwhile waits for it", async () => withServer(async (server) => {
  let begin = () => {};
  const made = createdPolicyCover.make(new Promise<void>((resolve) => { begin = resolve; }));
  const preview = generateAutomaticAICover();
  await settle();
  assert.equal(server.covers.length, 0);
  assert.equal(useBuilder.getState().isAICoverGenerating, false, "nothing is being made yet");
  edit({ declaration: { ...policyNow().declaration, declaration: "Written just now." } });
  begin();
  await settle();
  assert.equal(server.covers.length, 1);
  assert.equal(server.covers[0].policy.declaration.declaration, "Written just now.");
  const download = generateAutomaticAICover();
  await settle();
  server.covers[0].arrive(madeCover());
  await Promise.all([made, preview, download]);
  assert.equal(server.covers.length, 1);
}));

test("a new policy's cover that is called off costs nothing, and one asked for meanwhile takes its place", async () => {
  await withServer(async (server) => {
    const waiting = [createdPolicyCover.make(Promise.reject(new Error("Stopped."))), generateAutomaticAICover()];
    for (const result of await Promise.allSettled(waiting)) assert.equal(result.status, "rejected");
    assert.equal(server.covers.length, 0);
    void generateAutomaticAICover().catch(() => {});
    await settle();
    assert.equal(server.covers.length, 1, "Review & export can still make one");
    server.covers[0].arrive(madeCover());
  });
  await withServer(async (server) => {
    let begin = () => {};
    const made = createdPolicyCover.make(new Promise<void>((resolve) => { begin = resolve; }));
    const requested = generateRequestedAICover(policyNow(), () => {}, FIRST);
    begin();
    await settle();
    assert.equal(server.covers.length, 1);
    server.covers[0].arrive(madeCover());
    await Promise.all([made, requested]);
    assert.equal(server.covers.length, 1);
  });
});

test("a cover another window stored is used instead of paying for a second", async () => withServer(async (server) => {
  server.stored = COMPOSITION;
  await generateAutomaticAICover();
  assert.equal(server.covers.length, 0);
  assert.equal(policyNow().activeCoverVariant, "ai");
}));

test("while another window makes the cover this one waits, and pays for none when it leaves or a cover is chosen", async () => withServer(async (server) => {
  const hold = async () => {
    let release = () => {};
    await new Promise<void>((held) => { void navigator.locks.request(`policycraft-cover:${FIRST.documentId}`, () => { held(); return new Promise<void>((done) => { release = done; }); }); });
    return () => release();
  };
  for (const meanwhile of [() => edit({ coverChosen: true }), () => usePolicyCraftScope.getState().setScope({ ...FIRST, documentId: "policy-b" })]) {
    const release = await hold();
    const waiting = generateAutomaticAICover();
    waiting.catch(() => {});
    await settle();
    assert.equal(server.covers.length, 0, "waits for the other window");
    meanwhile();
    release();
    await assert.rejects(waiting);
    edit({ coverChosen: undefined });
  }
  assert.equal(server.covers.length, 0);
}));

/** Opens a policy the way the builder does. `version` is the one this window has. Returns how to leave it for another page, where the last scope is still there. */
function visit(documentId: string, { version = () => 1, save = async () => {}, policy = {} }: { version?: () => number; save?: () => Promise<void>; policy?: Partial<Policy> } = {}) {
  const { setScope } = usePolicyCraftScope.getState();
  setScope(null);
  setScope({ ...FIRST, documentId });
  useBuilder.getState().setPolicy({ ...makeSamplePolicy(), ...policy });
  const unregister = registerNavigationFlush(save, save, { documentId, lockVersion: version });
  return () => { unregister(); closeOpenPolicy(); };
}

test("coming back before the cover arrives uses that one, whoever needs it", async () => withServer(async (server) => {
  let leave = visit("back-early");
  const first = generateAutomaticAICover();
  await settle();
  leave();
  leave = visit("back-early");
  const preview = generateAutomaticAICover();
  const retry = createdPolicyCover.make(Promise.resolve());
  await settle();
  assert.equal(server.covers.length, 1);
  server.covers[0].arrive(madeCover());
  await assert.rejects(first, /no longer open/);
  assert.equal(await preview, await retry);
  await settle();
  assert.equal(policyNow().activeCoverVariant, "ai");
  assert.deepEqual([server.covers.length, server.library], [1, 1]);
  leave();

  // Applied, so it is forgotten: the policy without a cover pays again.
  leave = visit("back-early");
  void generateAutomaticAICover();
  await settle();
  assert.equal(server.covers.length, 2);
  server.covers[1].arrive(madeCover());
  await settle();
  leave();
}));

test("coming back after the cover arrived uses that one, and only in its own policy", async () => withServer(async (server) => {
  let leave = visit("back-late");
  generateAutomaticAICover().catch(() => {});
  await settle();
  leave();
  leave = visit("other");
  server.covers[0].arrive(madeCover());
  await settle();
  assert.equal(policyNow().aiCoverComposition, undefined);
  assert.equal(server.library, 1);
  void generateAutomaticAICover();
  await settle();
  assert.equal(server.covers.length, 2, "the other policy pays for its own");
  server.covers[1].arrive(Response.json({ composition: { ...COMPOSITION, background: { ...COMPOSITION.background, color: "#000000" } } }));
  await settle();
  leave();
  leave = visit("back-late");
  await generateAutomaticAICover();
  assert.equal(policyNow().aiCoverComposition?.background.color.toLowerCase(), "#ffffff");
  assert.equal(policyNow().activeCoverVariant, "ai");
  await settle();
  assert.deepEqual([server.covers.length, server.library], [2, 2]);
  leave();
}));

test("a cover that arrives after coming back is applied by itself, and a chosen cover stays in use", async () => withServer(async (server) => {
  for (const [index, chosen] of [undefined, true].entries()) {
    let leave = visit(`back-${index}`);
    generateAutomaticAICover().catch(() => {});
    await settle();
    leave();
    leave = visit(`back-${index}`);
    if (chosen) edit({ activeCoverVariant: "manual", coverChosen: true });
    server.covers[index].arrive(madeCover());
    await settle();
    assert.ok(policyNow().aiCoverComposition);
    assert.equal(policyNow().activeCoverVariant, chosen ? "manual" : "ai");
    assert.equal(server.library, index + 1);
    leave();
  }
  assert.equal(server.covers.length, 2);
}));

test("a cover that arrives while no policy is open is not applied, although the last scope is still there", async () => withServer(async (server) => {
  const leave = visit("closed");
  generateAutomaticAICover().catch(() => {});
  await settle();
  leave();
  assert.equal(usePolicyCraftScope.getState().scope?.documentId, "closed");
  server.covers[0].arrive(madeCover());
  await settle();
  assert.equal(policyNow().aiCoverComposition, undefined);
  assert.equal(server.library, 1);
}));

test("a cover that failed after leaving is asked for again, and a policy that chose a cover meanwhile forgets the waiting one", async () => withServer(async (server) => {
  let leave = visit("failed");
  generateAutomaticAICover().catch(() => {});
  await settle();
  leave();
  leave = visit("failed");
  server.covers[0].arrive(Response.json({ error: "No artwork." }, { status: 502 }));
  await settle();
  generateAutomaticAICover().catch(() => {});
  await settle();
  assert.equal(server.covers.length, 2);
  leave();
  leave = visit("elsewhere");
  server.covers[1].arrive(madeCover());
  await settle();
  leave();
  leave = visit("failed");
  edit({ coverChosen: true });
  edit({ coverChosen: undefined });
  generateAutomaticAICover().catch(() => {});
  await settle();
  assert.equal(server.covers.length, 3);
  server.covers[2].arrive(madeCover());
  await settle();
  leave();
}));

test("a window with an older version of the policy pays for no cover, and takes the stored one", async () => withServer(async (server) => {
  server.version = 3;
  const leave = visit("outdated", { version: () => 2 });
  await assert.rejects(generateAutomaticAICover(), /^Error: This policy changed in another window\. Reload it before continuing\.$/);
  await assert.rejects(generateAutomaticAICover(), /another window/);
  assert.equal(server.covers.length, 0);
  server.stored = COMPOSITION;
  await generateAutomaticAICover();
  assert.equal(server.covers.length, 0);
  assert.ok(policyNow().aiCoverComposition);
  leave();
}));

test("a save of this window that is still on its way is no other window", async () => withServer(async (server) => {
  server.version = 3;
  let mine = 2;
  let answer = () => {};
  const leave = visit("saving", { version: () => mine, save: () => new Promise((resolve) => { answer = () => { mine = 3; resolve(); }; }) });
  const cover = generateAutomaticAICover();
  await settle();
  assert.equal(server.covers.length, 0, "it waits for the answer");
  answer();
  await settle();
  assert.equal(server.covers.length, 1);
  server.covers[0].arrive(madeCover());
  await settle();
  answer();
  await cover;
  leave();
}));

test("waiting for another window ends after four minutes, without a request", async (context) => withServer(async (server) => {
  const leave = visit("waiting");
  let release = () => {};
  await new Promise<void>((held) => { void navigator.locks.request("policycraft-cover:waiting", () => { held(); return new Promise<void>((done) => { release = done; }); }); });
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let ended = "";
  const waiting = generateAutomaticAICover().catch((error: Error) => { ended = error.message; });
  context.mock.timers.tick(3 * 60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ended, "");
  context.mock.timers.tick(61_000);
  await waiting;
  context.mock.timers.reset();
  assert.match(ended, /^Another window is still making the cover/);
  release();
  await settle();
  assert.equal(useBuilder.getState().isAICoverGenerating, false);
  assert.equal(server.covers.length, 0, "nor when its turn comes after all");
  // Retry.
  void generateAutomaticAICover();
  await settle();
  assert.equal(server.covers.length, 1);
  server.covers[0].arrive(madeCover());
  await settle();
  leave();
}));

const PICTURE: CoverComposition = { ...COMPOSITION, background: { ...COMPOSITION.background, assetId: "art-new" } };
const pictured = (assetId = "art-new") => Response.json({ composition: { ...PICTURE, background: { ...PICTURE.background, assetId } } });

/** How often the list of made covers was written while `run` ran. */
async function writes(run: () => Promise<void>): Promise<number> {
  let count = 0;
  const stop = useBuilder.subscribe(({ policy }, before) => { if (JSON.stringify(policy.madeAICovers) !== JSON.stringify(before.policy.madeAICovers)) count += 1; });
  try { await run(); } finally { stop(); }
  return count;
}

test("an automatic and a requested cover are written down as made for the policy, once", async () => withServer(async (server) => {
  const leave = visit("made");
  assert.equal(await writes(async () => {
    const cover = generateAutomaticAICover();
    await settle();
    server.covers[0].arrive(pictured());
    await cover;
  }), 1);
  assert.deepEqual(policyNow().madeAICovers, ["art-new"]);
  const requested = generateRequestedAICover(policyNow(), (next) => { edit({ aiCoverComposition: next }); }, { ...FIRST, documentId: "made" });
  await settle();
  server.covers[1].arrive(pictured("art-second"));
  await requested;
  assert.deepEqual(policyNow().madeAICovers, ["art-second", "art-new"]);
  assert.equal(server.covers.length, 2);
  assert.equal(server.covers[1].policy.madeAICovers, undefined, "the AI is not sent the list");
  leave();
}));

test("a cover that replaces the one of an old policy keeps that one as the policy's own", async () => withServer(async (server) => {
  const leave = visit("made-old", { policy: { aiCoverComposition: { ...PICTURE, background: { ...PICTURE.background, assetId: "art-old" } }, coverChosen: true } });
  const requested = generateRequestedAICover(policyNow(), (next) => { edit({ aiCoverComposition: next }); }, { ...FIRST, documentId: "made-old" });
  await settle();
  server.covers[0].arrive(pictured());
  await requested;
  assert.deepEqual(policyNow().madeAICovers, ["art-new", "art-old"]);
  leave();
}));

test("the cover another window stored counts as made for the policy", async () => withServer(async (server) => {
  server.stored = PICTURE;
  await generateAutomaticAICover();
  assert.deepEqual(policyNow().madeAICovers, ["art-new"]);
}));

test("a cover that arrives after coming back is written down there, also when another one was chosen", async () => withServer(async (server) => {
  for (const [index, chosen] of [undefined, true].entries()) {
    let leave = visit(`made-back-${index}`);
    generateAutomaticAICover().catch(() => {});
    await settle();
    leave();
    leave = visit(`made-back-${index}`);
    if (chosen) edit({ coverChosen: true });
    assert.equal(await writes(async () => { server.covers[index].arrive(pictured()); await settle(); }), 1);
    assert.deepEqual(policyNow().madeAICovers, ["art-new"]);
    leave();
  }
}));

test("a cover that arrives in another policy is not written down there, and is when its own policy takes it", async () => withServer(async (server) => {
  let leave = visit("made-own");
  generateAutomaticAICover().catch(() => {});
  await settle();
  leave();
  leave = visit("made-other");
  assert.equal(await writes(async () => { server.covers[0].arrive(pictured()); await settle(); }), 0);
  assert.equal(policyNow().madeAICovers, undefined);
  leave();
  leave = visit("made-own");
  assert.equal(await writes(async () => { await generateAutomaticAICover(); }), 1);
  assert.deepEqual([policyNow().madeAICovers, server.covers.length], [["art-new"], 1]);
  leave();
}));

/** The AI cover button as it is while Design is open: whether it waits, and what closes Design. */
const making = () => useBuilder.getState().isAICoverGenerating;
const openDesign = (documentId: string) => followEarlierCover({ ...FIRST, documentId }) ?? (() => {});

test("coming back shows the cover that is still being made, also after another one was chosen", async () => withServer(async (server) => {
  const old = { aiCoverComposition: { ...PICTURE, background: { ...PICTURE.background, assetId: "art-old" } } };
  const starts = { automatic: () => generateAutomaticAICover(), requested: () => generateRequestedAICover(policyNow(), (next) => { edit({ aiCoverComposition: next }); }, { ...FIRST, documentId: "follow-requested" }) };
  for (const [index, [name, start]] of Object.entries(starts).entries()) {
    const policy = name === "requested" ? old : {};
    let leave = visit(`follow-${name}`, { policy });
    start().catch(() => {});
    await settle();
    leave();
    assert.equal(making(), false);
    leave = visit(`follow-${name}`, { policy });
    let close = openDesign(`follow-${name}`);
    assert.equal(making(), true, `${name}: back`);
    edit({ coverChosen: true, activeCoverVariant: "manual" });
    close();
    assert.equal(making(), false, `${name}: Design closed`);
    close = openDesign(`follow-${name}`);
    assert.equal(making(), true, `${name}: after a choice`);
    server.covers[index].arrive(pictured());
    await settle();
    assert.equal(making(), false, `${name}: arrived`);
    assert.deepEqual(policyNow().madeAICovers, name === "requested" ? ["art-new", "art-old"] : ["art-new"]);
    assert.equal(server.covers.length, index + 1);
    close();
    leave();
  }
}));

test("a cover that fails or arrives while the user is away does not keep the button waiting", async () => withServer(async (server) => {
  for (const [index, answer] of [pictured(), Response.json({ error: "No." }, { status: 500 })].entries()) {
    const id = `follow-away-${index}`;
    const policy = { aiCoverComposition: { ...PICTURE, background: { ...PICTURE.background, assetId: "art-old" } }, coverChosen: true as const };
    let leave = visit(id, { policy });
    generateRequestedAICover(policyNow(), () => {}, { ...FIRST, documentId: id }).catch(() => {});
    await settle();
    leave();
    leave = visit("follow-elsewhere");
    server.covers[index].arrive(answer);
    await settle();
    leave();
    leave = visit(id, { policy });
    const close = openDesign(id);
    assert.equal(making(), false);
    await settle();
    assert.deepEqual(policyNow().madeAICovers, index ? undefined : ["art-new", "art-old"]);
    close();
    leave();
  }
}));

test("a cover from another policy that another window picked is not taken for the policy's own", async () => withServer(async (server) => {
  server.stored = PICTURE;
  server.storedMade = [];
  await generateAutomaticAICover();
  assert.deepEqual(policyNow().madeAICovers, []);
}));
