// node --import tsx scripts/check-policy-autowrite.mjs [out-dir]   (MODE=start, tasks, hands, run, away, cover, back, leave, fresh, stop, held, says, counts, look or one of the made… parts runs one part)
// Creates policies with AI from step 3 and works in the builder while they are written, with every AI answer faked.
// The made… parts are about the AI cover that comes with a new policy, and count the paid requests for it.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { initialPolicy } from "../lib/store.ts";
import { initializeFocusAreaCatalogFromDefaults } from "../lib/focus-area-catalog.ts";
import { calculatePolicyProgress } from "../lib/policycraft-progress.ts";
import { parseImportedPolicyHtml } from "../lib/docx/parse.ts";
import { createEmptyManual, createEmptySop } from "../lib/sop/initial-manual.ts";
import { createEmptyChapter, createEmptyHandbook } from "../lib/handbook/initial-handbook.ts";
import { enterCoverEditor, launchBrowser, openBuilder, storedAICover } from "./cover-editor-fixture.mjs";
import { settleMotion } from "./settle-motion.mjs";

const out = process.argv[2] || "../.scratch/policy-autowrite/shots";
const coverShots = "../.scratch/cover-at-creation/shots";
await mkdir(out, { recursive: true });
await mkdir(coverShots, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const AREAS = ["Energy use", "Water stewardship", "Waste"];
const emptyPolicy = (patch = {}) => initializeFocusAreaCatalogFromDefaults({ ...initialPolicy("environmental"), company: { ...initialPolicy("environmental").company, name: "Northstar Manufacturing" }, focusAreas: AREAS, focusAreaSelection: undefined, ...patch });

const areaOf = (body) => body.type === "quantitative" ? body.policy.quantitative[body.areaIndex]?.area : body.type === "qualitative" ? body.policy.focusAreas[body.areaIndex] : null;
const idOf = (body) => { const area = areaOf(body); return area === null ? body.type : `${body.type}:${area}`; };
function answerFor(body) {
  const area = areaOf(body);
  const years = { baseline: "FY 2024-25", deadline: "FY 2029-30", reportingFrequency: "Target period" };
  switch (body.type) {
    case "qualitative": return { objectives: [`We measure ${area} at every site and review the results each month.`, `We train the teams that influence ${area} most.`, `We include ${area} in every investment decision.`] };
    case "quantitative": return { targets: [12, 25].map((n) => ({ target: `Improve ${area} by ${n}% by FY 2029-30 from the FY 2024-25 baseline.`, ...years })) };
    case "sdg": return { sdgs: [6, 7, 12, 13] };
    case "responsibilities": return { responsibilities: [{ role: "Plant heads", duty: "Carry out the policy at their site and report every quarter." }, { role: "Sustainability team", duty: "Collects the data and prepares the yearly review." }] };
    default: return { text: `This is the ${body.type} of Northstar Manufacturing. It sets out what the company does, who it applies to and how progress is checked, in words every employee can follow. It is read together with the objectives and the targets of this policy.` };
  }
}

/** Fakes /api/ai in the page, so an answer can arrive in pieces, wait, fail or lose the connection. `ai.plan(id, count)` decides. */
async function fakeAI(session) {
  const ai = { calls: [], plan: () => ({}), release: null };
  const held = [];
  ai.releaseAll = () => held.splice(0).forEach((go) => go());
  await session.context.exposeFunction("__ai", async (body) => {
    const id = idOf(body);
    ai.calls.push({ id, existingContent: body.existingContent, reference: body.referencePolicy?.fileName, prompt: body.customPrompt });
    const plan = { chunk: 14, pace: 0, ...ai.plan(id, ai.calls.filter((call) => call.id === id).length) };
    if (plan.hold) await new Promise((resolve) => held.push(resolve));
    if (plan.delay) await sleep(plan.delay);
    return { ...plan, result: plan.result ?? answerFor(body) };
  });
  const install = () => {
    const real = window.fetch;
    window.fetch = async (input, init) => {
      const url = String(input?.url ?? input);
      if (!url.includes("/api/ai?")) return real(input, init);
      const signal = init?.signal;
      const gone = new Promise((_, reject) => { signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))); });
      gone.catch(() => {});
      const plan = await Promise.race([window.__ai(JSON.parse(init.body)), gone]);
      if (plan.offline) throw new TypeError("Failed to fetch");
      if (plan.status) return new Response(JSON.stringify({ error: "Stubbed failure." }), { status: plan.status, headers: { "content-type": "application/json" } });
      const raw = JSON.stringify(plan.result);
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          const send = (event) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
          signal?.addEventListener("abort", () => { try { controller.error(new DOMException("Aborted", "AbortError")); } catch { /* closed */ } });
          try {
            for (let at = 0; at < raw.length; at += plan.chunk) {
              if (plan.cutAt && at / raw.length > plan.cutAt) { controller.error(new TypeError("network error")); return; }
              if (plan.stopAt && at / raw.length > plan.stopAt) await new Promise(() => {});
              send({ delta: raw.slice(at, at + plan.chunk) });
              if (plan.pace) await new Promise((resolve) => setTimeout(resolve, plan.pace));
            }
            send({ done: true, result: plan.result });
            controller.close();
          } catch { /* aborted */ }
        },
      });
      return new Response(stream, { headers: { "content-type": "application/x-ndjson" } });
    };
  };
  await session.context.addInitScript(install);
  await session.page.evaluate(install);
  await session.context.route("**/api/grammar**", async (route) => {
    if (ai.grammarDelay) await sleep(ai.grammarDelay);
    await route.fulfill({ json: { text: route.request().postDataJSON().text } }).catch(() => {});
  });
  return ai;
}

const atStep3 = (page) => page.getByRole("button", { name: "Create policy", exact: true });
async function open(options = {}) {
  const session = await openBuilder({ policy: emptyPolicy(), step: "declaration", ...options });
  const { page } = session;
  const ai = await fakeAI(session);
  const pill = page.locator('button[aria-haspopup="dialog"]').filter({ hasText: "written" });
  const progress = page.getByRole("dialog", { name: "Writing progress" });
  const row = (title) => progress.getByRole("listitem").filter({ hasText: title });
  const list = (name) => progress.getByRole("list", { name, exact: true });
  const shot = async (name, { settle = true } = {}) => { if (settle) await settleMotion(page, { timeout: 1500 }); await page.screenshot({ path: `${out}/${name}.png` }); };
  const written = (count, total) => pill.filter({ hasText: `${count} of ${total} written` }).waitFor({ timeout: 25_000 });
  const until = async (check, label) => { for (let i = 0; i < 100; i += 1) { if (await check()) return; await sleep(100); } assert.fail(label); };
  const go = (label) => page.locator("[data-rail-item]").filter({ hasText: label }).click();
  const toasts = () => page.locator(".pc-toast").allTextContents();
  const builder = () => page.getByRole("group", { name: "Builder mode" }).waitFor({ timeout: 30_000 });
  /** How many covers were asked for. Each one costs money. */
  const covers = () => session.requests.filter((entry) => entry.path === "/api/policycraft/ai-cover").length;
  return { ...session, covers, ai, pill, progress, row, list, shot, written, until, go, toasts, builder };
}

/** A policy that was just created with AI. Its cover waits for `cover.release()`. */
async function createWithCover(browser, { plan = () => ({}), status = 0, ...options } = {}) {
  const held = [];
  const cover = { sent: [], status, release: () => held.splice(0).forEach((go) => go()) };
  const session = await open({ browser, url: "/builder?type=environmental&orgId=11", ready: atStep3, aiCovers: true, gate: { cover: async () => { await new Promise((resolve) => held.push(resolve)); return cover.status; } }, ...options });
  session.context.on("request", (request) => { if (new URL(request.url()).pathname === "/api/policycraft/ai-cover") cover.sent.push(request.postDataJSON().policy); });
  session.ai.plan = plan;
  await atStep3(session.page).click();
  await session.builder();
  const { page, pill, progress, row, until, covers } = session;
  const saved = () => session.created.get("created-1").state.policy;
  const list = async () => { if (!await progress.isVisible()) await pill.click(); await progress.waitFor(); };
  const coverRow = async (text) => { await list(); await row("AI cover").getByText(text, { exact: true }).waitFor(); };
  return {
    ...session, cover, saved, list, coverRow,
    total: 7 + 2 * saved().focusAreas.filter(Boolean).length,
    made: () => until(() => covers() === 1 && held.length === 1, "the cover is asked for"),
    arrived: () => until(() => Boolean(saved().aiCoverComposition), "the cover is saved with the policy"),
    library: () => session.templates.filter((item) => item.source === "ai").length,
    mode: async (name) => { await page.keyboard.press("Escape"); await page.getByRole("button", { name, exact: true }).click(); },
    leave: async () => { await page.keyboard.press("Escape"); await page.getByRole("link", { name: /Workspace/ }).first().click(); await page.waitForFunction(() => !location.pathname.startsWith("/builder"), null, { timeout: 30_000 }); await sleep(300); },
    /** Within the app, so what the page has in memory stays. */
    visit: async (id = "created-1") => { await page.evaluate((draft) => window.next.router.push(`/builder?draft=${draft}&orgId=11`), id); await page.waitForFunction((draft) => location.search.includes(draft), id); await session.builder(); await sleep(500); },
    openCoverSection: async () => { await list(); await row("AI cover").getByRole("button").first().click(); await page.getByRole("heading", { name: "Cover", exact: true }).waitFor(); },
  };
}
const waitsForScope = (id) => id === "scope" ? { hold: true } : {};

const contentOf = (policy) => ({ declaration: policy.declaration, qualitative: policy.qualitative, targets: policy.quantitative.map(({ area, targets }) => [area, targets.map((item) => item.target)]), sdgs: policy.sdgs, roles: policy.responsibilities, monitoring: policy.monitoring, review: policy.reviewMechanism });

const parts = {
  /** New policies: step 3, Create, a failed creation, and everything that must not start any writing. */
  async start(browser) {
    let failCreate = true;
    const session = await open({ browser, url: "/builder?type=environmental&orgId=11", ready: atStep3, aiCovers: true, gate: { create: () => failCreate ? 500 : 0 } });
    const { page, ai, created, requests, pill, written, until, toasts, builder, errors } = session;
    const posts = () => requests.filter((entry) => entry.method === "POST" && entry.path === "/api/policycraft/documents").length;
    await sleep(600);
    assert.equal(posts(), 0, "no draft before a button is pressed");
    assert.ok(await page.getByText("Northstar Manufacturing").first().isVisible());

    // Choose: one area off, one renamed (its check is slow), then Create right away.
    const boxes = page.getByRole("checkbox");
    const total = await boxes.count();
    await page.locator("li label").first().click();
    ai.grammarDelay = 900;
    const names = page.getByRole("textbox", { name: /^Edit focus area/ });
    const renames = await names.count() > 0;
    if (renames) await names.last().fill("Noise around our sites");
    else { await page.getByLabel("Add your own focus area").fill("Noise around our sites"); await page.getByLabel("Add your own focus area").press("Enter"); }
    await atStep3(page).click();
    await page.getByText("Waiting for the spelling check…").waitFor();
    assert.equal(posts(), 0, "Create waits for the check");
    await page.getByText("The policy could not be created.").waitFor();
    assert.equal(posts(), 1);
    assert.equal(new URL(page.url()).searchParams.get("type"), "environmental", "a failure stays on step 3");
    assert.equal(ai.calls.length, 0);
    failCreate = false;
    ai.plan = () => ({ delay: 250 });
    await atStep3(page).click();
    await builder();
    await until(() => ai.calls.length > 0, "the writing starts");
    assert.ok(await page.getByRole("heading", { name: "Preface" }).isVisible(), "the builder opens where the first text arrives");
    const document = created.get("created-1");
    const areas = document.state.policy.focusAreas;
    assert.ok(areas.includes("Noise around our sites"));
    const sections = 3 + areas.length * 2 + 4;
    await written(sections, sections);
    assert.equal(ai.calls.length, sections, "one request each");
    assert.equal(new Set(ai.calls.map((call) => call.id)).size, sections);
    for (const area of areas) for (const kind of ["qualitative", "quantitative"]) assert.ok(ai.calls.some((call) => call.id === `${kind}:${area}`), `${kind} for ${area}`);
    assert.deepEqual(ai.calls.find((call) => call.id === "responsibilities").existingContent, []);
    await until(() => contentOf(document.state.policy).review !== "", "saved");
    await sleep(1500);
    const saved = contentOf(document.state.policy);
    assert.deepEqual(saved.roles.map((item) => item.role), ["Plant heads", "Sustainability team"], "the default roles are replaced");
    assert.ok(saved.targets.every(([area, targets]) => targets.length === 2 && targets.every((text) => text.includes(area))), "targets are in their own area");
    assert.deepEqual(await toasts(), []);

    // Reload shows what was saved, and asks for nothing.
    const asked = ai.calls.length;
    const shown = () => page.locator("textarea").evaluateAll((items) => items.map((item) => item.value).filter(Boolean));
    await page.waitForFunction(() => document.querySelectorAll("textarea").length >= 3);
    const before = await shown();
    await page.reload({ waitUntil: "domcontentloaded" });
    await builder();
    await page.waitForFunction(() => document.querySelectorAll("textarea").length >= 3);
    assert.deepEqual(await shown(), before);
    assert.deepEqual(contentOf(document.state.policy), saved);
    await sleep(500);
    assert.equal(ai.calls.length, asked, "a reload starts nothing");

    // The next policy of the same type starts without this one's text; empty sections stay empty.
    await page.goto(`${new URL(page.url()).origin}/builder?type=environmental&orgId=11`, { waitUntil: "domcontentloaded" });
    await atStep3(page).waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: "Start with empty sections" }).click();
    await builder();
    const second = created.get("created-2");
    assert.equal(second.state.policy.declaration.preface, "");
    assert.equal(second.state.policy.sdgs.length, 0);
    assert.ok(second.state.policy.responsibilities.length > 2, "default roles stay");
    await sleep(700);
    assert.equal(ai.calls.length, asked);
    await pill.waitFor();
    // Back, and the shared link of the first one.
    await page.goBack();
    await sleep(700);
    await page.evaluate(() => window.next.router.push("/builder?draft=created-1&orgId=11"));
    await builder();
    await sleep(700);
    assert.equal(ai.calls.length, asked, "Back and links start nothing");
    assert.equal(session.covers(), 1, "one cover for the policy that was created with AI, and none for anything after it");
    return { part: "start", sections, focusAreas: total, errors };
  },

  /** The type screen leads to step 3; a task opens on step 3 until something is written. */
  async tasks(browser) {
    const first = await open({ browser, url: "/builder?orgId=11", ready: (page) => page.getByRole("button", { name: /Continue to Select Policy/ }) });
    {
      const { page, ai, requests } = first;
      assert.ok(await page.getByText("Step 1 of 3: Company Setup").isVisible());
      await page.getByRole("button", { name: /Continue to Select Policy/ }).click();
      assert.ok(await page.getByText("Step 2 of 3: Select Policy").isVisible());
      await page.getByRole("button", { name: /^Ethics/ }).click();
      await atStep3(page).waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: "Back to policy type" }).click();
      await page.getByText("Step 2 of 3: Select Policy").waitFor();
      await page.getByRole("button", { name: /^Living Wage/i }).click();
      await atStep3(page).waitFor();
      await page.getByText(/Living Wage Policy/i).first().waitFor();
      assert.equal(requests.filter((entry) => entry.method === "POST" && entry.path.endsWith("/documents")).length, 0);
      assert.equal(ai.calls.length, 0);
      await first.close();
    }
    const organization = { id: 11, code: "NORTH", name: "Northstar Manufacturing", deleted: false, expired: false };
    const task = { id: "t1", title: "Environmental policy", instructions: "", policyType: "environmental", organization, manager: { id: "9", name: "Morgan Manager", email: "morgan@example.test" }, dueDate: "2027-01-30", status: "assigned", version: 1, documentId: null, documentVersion: null, progress: null, available: true, unavailableReason: null, createdAt: "2026-10-01T10:00:00Z", updatedAt: "2026-10-01T10:00:00Z", startedAt: null, completedAt: null };
    const session = await open({ browser, aiCovers: true, step: "structure", tasks: [task], url: "/manager/tasks", ready: (page) => page.getByRole("button", { name: /Start task/ }).filter({ visible: true }).first() });
    const { page, ai, document, written, builder, errors } = session;
    await page.getByRole("button", { name: /Start task/ }).filter({ visible: true }).first().click();
    await atStep3(page).waitFor({ timeout: 30_000 });
    assert.equal(ai.calls.length, 0);
    await page.reload({ waitUntil: "domcontentloaded" });
    await atStep3(page).waitFor({ timeout: 30_000 });
    assert.equal(ai.calls.length, 0, "a reload of step 3 starts nothing");
    await atStep3(page).click();
    await builder();
    assert.equal(new URL(page.url()).searchParams.get("setup"), null);
    await written(13, 13);
    await session.until(() => document.state.policy.responsibilities.map((item) => item.role).join() === "Plant heads,Sustainability team", "the new roles are saved");
    await sleep(1200);
    // The old link with setup=1 opens the builder, because there is text now.
    const asked = ai.calls.length;
    await page.goto(`${new URL(page.url()).origin}/builder?draft=cover-fixture&orgId=11&taskId=t1&setup=1`, { waitUntil: "domcontentloaded" });
    await builder();
    assert.equal(await atStep3(page).count(), 0);
    await sleep(500);
    assert.equal(ai.calls.length, asked);
    assert.equal(session.covers(), 1, "one cover for the task");
    assert.ok(document.state.policy.aiCoverComposition);
    return { part: "tasks", errors: [...first.errors, ...errors] };
  },

  /** The user's own words, and the section's own buttons, while the AI writes. */
  async hands(browser) {
    const session = await open({ browser });
    const { page, ai, document, pill, progress, row, list, written, until, go, toasts, errors } = session;
    ai.plan = () => ({ hold: true });
    await sleep(500);
    assert.equal(ai.calls.length, 0, "opening an old draft starts nothing");
    await pill.click();
    await progress.getByRole("button", { name: "Write all 12" }).click();
    await until(() => ai.calls.length === 4, "four at a time");
    assert.deepEqual(ai.calls.map((call) => call.id), ["preface", "declaration", "scope", "qualitative:Energy use"]);
    assert.equal(await list("Quantitative Targets").getByText("Queued").count(), 3);

    // Being written: a new row with text keeps the user's words.
    await list("Qualitative Objectives").getByRole("button", { name: /Energy use/ }).first().click();
    const energy = page.locator("#objectives-1");
    await energy.getByRole("button", { name: "Stop writing" }).waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "objectives-1");
    await energy.getByRole("button", { name: "Add row" }).click();
    await energy.locator("textarea").first().fill("We switch off what nobody uses.");
    await page.locator(".pc-toast").filter({ hasText: "Energy use: what you entered was kept" }).waitFor();
    // Queued: typing takes it out.
    const water = page.locator("#objectives-2");
    await until(() => ai.calls.some((call) => call.id === "qualitative:Water stewardship"), "the next one starts");
    const waste = page.locator("#objectives-3");
    await waste.getByText("Queued", { exact: true }).waitFor();
    await waste.getByRole("button", { name: "Add row" }).click();
    await waste.locator("textarea").first().fill("We sort waste at the source.");
    await waste.getByText("Queued", { exact: true }).waitFor({ state: "detached" });
    // The section's own button on a queued section: one set of rows.
    await go("Quantitative");
    const target = page.locator("#targets-2");
    await target.getByText("Queued", { exact: true }).waitFor();
    await target.getByRole("button", { name: /^AI Generate/ }).click();
    await page.getByRole("dialog", { name: /Policy generation/ }).getByRole("button", { name: /^Suggest for me/ }).click();
    await target.getByText("Queued", { exact: true }).waitFor({ state: "detached" });
    await pill.click();
    assert.ok(await list("Quantitative Targets").getByRole("listitem").filter({ hasText: "Water stewardship" }).getByText("Writing…").isVisible());
    await page.keyboard.press("Escape");
    ai.plan = () => ({});
    ai.releaseAll();
    await until(async () => await target.locator("textarea").count() === 2, "two targets");
    await written(12 + 1, 13);
    const saved = () => document.state.policy;
    await sleep(1500);
    assert.deepEqual(saved().qualitative["Energy use"], ["We switch off what nobody uses."]);
    assert.deepEqual(saved().qualitative.Waste, ["We sort waste at the source."]);
    assert.equal(saved().qualitative["Water stewardship"].length, 3);
    assert.equal(ai.calls.filter((call) => call.id === "quantitative:Water stewardship").length, 1, "asked once");
    assert.ok(saved().quantitative.every((entry) => entry.targets.length === 2));
    assert.ok(saved().responsibilities.length > 2, "an old draft keeps its default roles");
    assert.equal((await toasts()).filter((text) => /was kept/.test(text)).length <= 1, true);
    assert.ok(await water.count() === 0);
    assert.equal(session.covers(), 0, "Write all in an old draft makes no cover");
    void row;
    return { part: "hands", errors };
  },

  /** Stop, Retry, Write, one failure, no key, renaming mid-run, and an export while it writes. */
  async run(browser) {
    const session = await open({ browser });
    const { page, ai, document, pill, progress, row, list, written, until, go, toasts, errors } = session;
    ai.plan = (id) => id === "scope" ? { status: 502 } : { hold: true };
    await pill.click();
    await progress.getByRole("button", { name: "Write all 12" }).click();
    await row("Scope").getByText("Not written").waitFor();
    assert.equal(ai.calls.filter((call) => call.id === "scope").length, 2, "one automatic retry");
    assert.ok(await row("Preface").getByText("Writing…").isVisible(), "the others go on");
    await progress.getByRole("button", { name: "Stop", exact: true }).click();
    await until(async () => await progress.getByText("Not started").count() === 11, "everything else is not started");
    ai.releaseAll();
    await sleep(300);
    assert.deepEqual(document.state.policy.declaration, { preface: "", declaration: "", scope: "" });
    ai.plan = () => ({});
    await row("Scope").getByRole("button", { name: "Retry" }).click();
    await written(2, 13);
    await list("Quantitative Targets").getByRole("listitem").filter({ hasText: "Waste" }).getByRole("button", { name: "Write" }).click();
    await written(3, 13);
    // No key: one message for all of them.
    ai.plan = () => ({ status: 503 });
    await progress.getByRole("button", { name: "Write all 10" }).click();
    await until(async () => await progress.getByText("Not written").count() === 10, "all not written");
    assert.deepEqual((await toasts()).filter((text) => /AI writing is not available yet/.test(text)).length, 1);
    // Renamed, removed and switched off while it runs.
    ai.plan = () => ({ hold: true });
    await progress.getByRole("button", { name: "Write all 10" }).click();
    await until(async () => await progress.getByText("Writing…").count() === 4, "running");
    await page.keyboard.press("Escape");
    await go("Focus");
    const names = page.getByRole("textbox", { name: /^Edit focus area/ });
    const energy = await names.evaluateAll((items) => items.findIndex((item) => item.value === "Energy use"));
    await names.nth(energy).fill("Clean energy");
    await names.nth(energy).press("Enter");
    const water = await names.evaluateAll((items) => items.findIndex((item) => item.value === "Water stewardship"));
    await page.getByRole("button", { name: `Remove focus area ${water + 1}`, exact: true }).click();
    ai.releaseAll();
    await go("Objectives").catch(() => go("Qualitative"));
    await pill.click();
    await list("Qualitative Objectives").getByRole("listitem").filter({ hasText: "Clean energy" }).getByText("Not started").waitFor();
    assert.equal(await progress.getByText("Water stewardship").count(), 0);
    await page.keyboard.press("Escape");
    // Exporting now asks first.
    await until(() => ai.calls.length > 0, "calls");
    await page.getByRole("button", { name: "Review & export", exact: true }).click();
    const download = page.getByRole("button", { name: "Download PDF" });
    await download.click();
    const dialog = page.getByRole("dialog", { name: "AI is still writing this policy" });
    await dialog.waitFor();
    // The preview uses the same endpoint, so the message of the stubbed download tells whether it ran.
    const exported = async () => (await toasts()).some((text) => /PDF export failed/.test(text));
    await dialog.getByRole("button", { name: "Wait for the text" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(await exported(), false);
    await download.click();
    await dialog.getByRole("button", { name: "Export anyway" }).click();
    await until(exported, "the export runs");
    return { part: "run", errors };
  },

  /** Moving around keeps it going; leaving stops it, and nothing lands in the next policy. */
  async away(browser) {
    const session = await open({ browser });
    const { page, ai, document, context, pill, progress, written, until, go, builder, errors } = session;
    const second = structuredClone({ ...document, id: "draft-two", title: "Second policy" });
    await context.route("**/api/policycraft/documents/draft-two**", async (route) => {
      if (route.request().method() === "PATCH") Object.assign(second, { state: route.request().postDataJSON().state, lockVersion: second.lockVersion + 1 });
      await route.fulfill({ json: { document: second, progress: { percentage: 0, filledSections: 0, totalSections: 1 } } });
    });
    const start = async () => { await pill.click(); await progress.getByRole("button", { name: /^Write all/ }).click(); await page.keyboard.press("Escape"); };
    ai.plan = () => ({ delay: 700 });
    await start();
    const objectives = page.locator("[data-rail-item]").filter({ hasText: "Qualitative" });
    for (const label of ["structure", "Focus", "Qualitative", "Quantitative", "SDG", "Responsib", "Declaration"]) {
      const item = page.locator("[data-rail-item]").filter({ hasText: new RegExp(label, "i") }).first();
      if (await item.count()) await item.click();
      await sleep(150);
      // The rail first: the count only goes up, so it cannot have been higher when the rail was read.
      const rail = await objectives.getAttribute("aria-label");
      if (await pill.filter({ hasText: /^(4|5|6) of/ }).count()) assert.match(rail, /(being written|not written yet)$/);
    }
    await page.getByRole("button", { name: "Design", exact: true }).click();
    await sleep(300);
    await page.getByRole("button", { name: "Review & export", exact: true }).click();
    await written(13, 13);
    assert.equal(ai.calls.length, 12, "nothing is asked twice");
    await page.getByRole("button", { name: "Write", exact: true }).click();
    await sleep(1300);

    // Leave while the second one is written, open the first one, then let the answers come.
    const first = contentOf(document.state.policy);
    ai.plan = () => ({ hold: true });
    const visit = async (id) => { await page.evaluate((draft) => window.next.router.push(`/builder?draft=${draft}&orgId=11`), id); await page.waitForFunction((draft) => location.search.includes(draft), id); await builder(); };
    await visit("draft-two");
    await start();
    await until(() => ai.calls.length === 16, "the second policy is being written");
    await page.getByRole("link", { name: /Workspace/ }).first().click();
    await page.waitForFunction(() => !location.pathname.startsWith("/builder"));
    await visit("cover-fixture");
    ai.releaseAll();
    await sleep(1200);
    assert.deepEqual(contentOf(document.state.policy), first, "the first policy is untouched");
    assert.equal(second.state.policy.declaration.preface, "", "nothing half finished is kept");
    assert.equal(ai.calls.length, 16);
    await visit("draft-two");
    await sleep(500);
    assert.equal(ai.calls.length, 16, "coming back starts nothing");
    void go;
    return { part: "away", errors };
  },

  /** Back while a policy is being created, step 3 while it waits, a reload of step 3, and no focus area. */
  /** Save in the cover editor stores the cover and leaves the writing alone. */
  async cover(browser) {
    const session = await open({ browser });
    const { page, ai, document, pill, progress, written, until, errors } = session;
    ai.plan = () => ({ hold: true });
    await pill.click();
    await progress.getByRole("button", { name: "Write all 12" }).click();
    await until(async () => await progress.getByText("Writing…").count() === 4, "four sections are being written");
    await page.keyboard.press("Escape");
    await enterCoverEditor(page);
    await page.getByRole("button", { name: "Use Big type" }).click();
    await page.keyboard.press("Control+s");
    await until(() => Boolean(document.state.policy.coverComposition?.authored), "the cover is stored");
    await page.locator("[data-cover-editor]").getByText("Saved", { exact: true }).first().waitFor();
    assert.equal(ai.calls.length, 4, "nothing was asked for twice");
    // Sections that arrive while the editor is open, with a second Save in between.
    ai.plan = () => ({});
    ai.releaseAll();
    await sleep(400);
    await page.keyboard.press("Control+s");
    await until(() => Object.values(document.state.policy.declaration).every(Boolean), "the sections go on arriving");
    await page.getByRole("button", { name: "Save & done" }).click();
    await page.locator("[data-cover-editor]").waitFor({ state: "detached" });
    await written(13, 13);
    assert.equal(ai.calls.length, 12, "each section was asked for once");
    assert.ok(document.state.policy.coverComposition.authored, "and the cover is still there");
    await session.close();
    return { part: "cover", errors };
  },

  async back(browser) {
    const errors = [];
    const NEW = "/builder?type=environmental&orgId=11";
    const step3 = async (options) => {
      const session = await open({ browser, url: NEW, ready: atStep3, ...options });
      session.back = async () => { await session.page.getByRole("button", { name: "Back to policy type" }).click(); await session.page.getByText("Step 2 of 3: Select Policy").waitFor(); };
      session.posts = () => session.requests.filter((entry) => entry.method === "POST" && entry.path === "/api/policycraft/documents").length;
      session.end = async () => { assert.equal(session.covers(), 0, "no cover without Create"); errors.push(...session.errors); await session.close(); };
      return session;
    };
    // The server is slow to create the draft.
    let answer;
    const slow = await step3({ gate: { create: () => new Promise((resolve) => { answer = resolve; }) } });
    const label = slow.page.locator("li label").first();
    const box = slow.page.getByRole("checkbox").first();
    const checked = await box.isChecked();
    await atStep3(slow.page).click();
    await slow.until(() => slow.posts() === 1, "the draft is asked for");
    await label.click({ force: true });
    await slow.page.getByLabel("Add your own focus area").focus();
    assert.equal(await slow.page.evaluate(() => document.activeElement.closest("[inert]")), null, "the choices take no keys");
    assert.equal(await box.isChecked(), checked, "the choices are locked while it is created");
    await slow.back();
    const left = slow.page.url();
    answer(0);
    await sleep(1500);
    assert.equal(slow.page.url(), left, "the late answer opens nothing");
    assert.equal(slow.ai.calls.length, 0, "and nothing is written");
    // Choosing a type again starts afresh.
    await slow.page.getByRole("button", { name: /^Ethics/ }).click();
    await atStep3(slow.page).waitFor();
    await sleep(800);
    assert.equal(slow.posts(), 1);
    assert.ok(await atStep3(slow.page).isEnabled());
    await slow.end();

    // Create waits for the spelling check, then for a document.
    const waits = await step3({});
    waits.ai.grammarDelay = 1200;
    await waits.page.getByLabel("Add your own focus area").fill("Noise");
    await waits.page.getByLabel("Add your own focus area").press("Enter");
    await atStep3(waits.page).click();
    await waits.page.getByText("Waiting for the spelling check…").waitFor();
    await waits.back();
    await waits.page.getByRole("button", { name: /^Ethics/ }).click();
    await atStep3(waits.page).waitFor();
    await sleep(1800);
    assert.equal(await waits.page.getByText("Noise", { exact: true }).count(), 0, "the name stays with the policy it was typed for");
    await waits.context.route("**/api/parse/docx**", async (route) => { await sleep(1200); await route.fulfill({ status: 500, json: { error: "Stubbed failure." } }).catch(() => {}); });
    await waits.page.locator("input[type=file]").first().setInputFiles({ name: "a.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from("x") });
    await atStep3(waits.page).click();
    await waits.back();
    await sleep(2200);
    assert.equal(waits.posts(), 0);
    assert.equal(waits.ai.calls.length, 0);
    assert.equal(new URL(waits.page.url()).searchParams.get("type"), null);
    await waits.end();

    // A reload keeps the choices and the text of a loaded document. Without a focus area there is nothing to create.
    const again = await step3({});
    const { page } = again;
    await page.locator("li label").first().click();
    const unchecked = () => page.getByRole("checkbox", { checked: false }).count();
    const before = await unchecked();
    const local = (text) => page.evaluate((value) => {
      for (const key of Object.keys(localStorage)) {
        let saved; try { saved = JSON.parse(localStorage[key]); } catch { continue; }
        if (!saved?.state?.policy) continue;
        if (value) { saved.state.policy.declaration.preface = value; localStorage[key] = JSON.stringify(saved); }
        return saved.state.policy.declaration.preface;
      }
    }, text);
    await sleep(400);
    assert.equal(await local("Loaded from my file."), "Loaded from my file.");
    await page.reload({ waitUntil: "domcontentloaded" });
    await atStep3(page).waitFor({ timeout: 30_000 });
    await page.getByText("Its text is loaded.").waitFor();
    assert.equal(await local(), "Loaded from my file.");
    assert.equal(await unchecked(), before);
    for (let count = await page.getByRole("checkbox", { checked: true }).count(); count > 0; count -= 1) await page.locator("li label").filter({ has: page.getByRole("checkbox", { checked: true }) }).first().click();
    await atStep3(page).click();
    await page.getByText("Choose at least one focus area first.").waitFor();
    await sleep(500);
    assert.equal(again.posts(), 0);
    await again.shot("setup-no-area");
    await page.getByRole("button", { name: "Start with empty sections" }).click();
    await again.builder();
    assert.equal(again.posts(), 1);
    // The text of the loaded document is there, and the pill does not call the rest written.
    assert.equal(again.created.get("created-1").state.policy.declaration.preface, "Loaded from my file.");
    await again.pill.click();
    for (const title of ["Qualitative Objectives", "Quantitative Targets"]) await again.row(title).getByText("Choose a focus area first").waitFor();
    assert.equal(await again.progress.getByText("Every section is written").count(), 0);
    await again.row("Quantitative Targets").getByRole("button").first().click();
    await page.getByLabel("Add your own focus area").waitFor();
    await again.end();
    return { part: "back", errors };
  },

  /** Every way out of step 3 calls Create off, although the page stays open while it saves or loads the next one. */
  async leave(browser) {
    const errors = [];
    const posts = (session) => session.requests.filter((entry) => entry.method === "POST" && entry.path === "/api/policycraft/documents").length;
    // A task has a draft already, so leaving saves first, and the spelling check ends meanwhile.
    for (const how of ["button", "logo", "browser"]) {
      const session = await open({ browser, url: "/manager/tasks", ready: (page) => page.getByRole("heading").first(), gate: { save: async () => { await sleep(1000); return 0; } } });
      const { page, ai, document } = session;
      await sleep(500);
      await page.evaluate(() => window.next.router.push("/builder?draft=cover-fixture&orgId=11&setup=1"));
      await atStep3(page).waitFor({ timeout: 30_000 });
      const roles = document.state.policy.responsibilities.length;
      ai.grammarDelay = 700;
      ai.plan = () => ({ delay: 200 });
      await page.locator("li label").first().click();
      await page.getByLabel("Add your own focus area").fill("Noise");
      await page.getByLabel("Add your own focus area").press("Enter");
      await atStep3(page).click();
      await page.getByText("Waiting for the spelling check…").waitFor();
      if (how === "button") await page.getByRole("button", { name: "Back to my tasks" }).click();
      else if (how === "logo") await page.getByRole("link", { name: "PolicyCraft" }).click();
      else await page.evaluate(() => history.back());
      await page.waitForFunction(() => !location.pathname.startsWith("/builder"), null, { timeout: 20_000 });
      await sleep(800);
      assert.equal(ai.calls.length, 0, `task, ${how}: nothing is written`);
      assert.equal(document.state.policy.responsibilities.length, roles, `task, ${how}: the default roles stay`);
      assert.equal(session.covers(), 0, `task, ${how}: no cover`);
      errors.push(...session.errors);
      await session.close();
    }
    // A new policy: the server answers after the way out was chosen and before the next page is there.
    for (const how of ["logo", "browser", "organization"]) {
      let answer;
      const session = await open({ browser, url: "/builder?orgId=11", ready: (page) => page.getByRole("button", { name: /Continue to Select Policy/ }), gate: { create: () => new Promise((resolve) => { answer = resolve; }) } });
      const { page, ai, until } = session;
      await page.getByRole("button", { name: /Continue to Select Policy/ }).click();
      await page.getByRole("button", { name: /^Environment/ }).first().click();
      await atStep3(page).waitFor({ timeout: 30_000 });
      // The next page is slow, so this one stays open for a while.
      await session.context.route((url) => url.pathname === "/", async (route) => { await sleep(1500); await route.continue().catch(() => {}); });
      await atStep3(page).click();
      await until(() => posts(session) === 1, "the draft is asked for");
      if (how === "logo") await page.getByRole("link", { name: "PolicyCraft" }).click();
      else if (how === "browser") await page.evaluate(() => history.back());
      else await page.evaluate(() => window.next.router.push("/builder?type=environmental&orgId=12"));
      await sleep(how === "organization" ? 700 : 50);
      answer(0);
      await sleep(3000);
      assert.equal(new URL(page.url()).searchParams.get("draft"), null, `${how}: the policy does not open`);
      if (how === "logo") assert.equal(new URL(page.url()).pathname, "/");
      assert.equal(ai.calls.length, 0, `${how}: and is not written`);
      assert.equal(session.covers(), 0, `${how}: and gets no cover`);
      errors.push(...session.errors);
      await session.close();
    }
    return { part: "leave", errors };
  },

  /** Create without the document it waited for, and what a new policy finds from earlier ones. */
  async fresh(browser) {
    const errors = [];
    const NEW = "/builder?type=environmental&orgId=11";
    const file = { name: "a.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from("x") };
    let signedOut = false;
    const session = await open({ browser, url: NEW, ready: atStep3, gate: { create: () => { const status = signedOut ? 401 : 0; signedOut = false; return status; } } });
    const { page, ai, context, until } = session;
    const posts = () => session.requests.filter((entry) => entry.method === "POST" && entry.path === "/api/policycraft/documents").length;
    const reference = parseImportedPolicyHtml("<h1>Northstar Environmental Policy</h1><h1>Scope</h1><p>This policy applies to all sites.</p>", { fileName: "a.docx", policyType: "environmental", importedAt: "2026-10-01T10:00:00Z" });
    let status = 500;
    await context.route("**/api/parse/docx**", async (route) => { await sleep(700); await route.fulfill(status === 200 ? { json: { referencePolicy: reference } } : { status, json: { error: "Could not read this document." } }).catch(() => {}); });
    const inputs = { reference: page.locator("input[type=file]").first(), existing: page.getByLabel("Load an existing policy from a .docx file") };
    for (const which of ["reference", "existing"]) {
      await inputs[which].setInputFiles(file);
      await atStep3(page).click();
      await page.getByText("Waiting for the document…").waitFor();
      await page.getByText("The document could not be read, so nothing has been created yet.").waitFor();
      await sleep(500);
      assert.equal(posts(), 0, `${which}: nothing is created without it`);
      assert.ok(await atStep3(page).isEnabled());
    }
    await session.shot("setup-document-failed");
    // The dialog about replacing the policy, cancelled.
    status = 200;
    await inputs.existing.setInputFiles(file);
    await atStep3(page).click();
    const dialog = page.getByRole("dialog", { name: "Replace this policy with the document?" });
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.getByText("The document was not loaded, so nothing has been created yet.").waitFor();
    await sleep(500);
    assert.equal(posts(), 0);
    assert.equal(ai.calls.length, 0);

    // The session ended: after signing in the choices are still there. The faked session is valid again at once.
    signedOut = true;
    await page.locator("li label").first().click();
    await atStep3(page).click();
    await page.waitForFunction(() => location.pathname === "/login");
    await atStep3(page).waitFor({ timeout: 30_000 });
    await sleep(400);
    assert.equal(await page.getByRole("checkbox", { checked: false }).count(), 1, "signing in returns to the choices");
    assert.equal(ai.calls.length, 0);

    // Text loaded on a step 3 that was left: a reload keeps it, a new policy does not find it.
    const leaveText = (text) => page.evaluate((value) => {
      for (const key of Object.keys(localStorage)) {
        let saved; try { saved = JSON.parse(localStorage[key]); } catch { continue; }
        if (saved?.state?.policy) { saved.state.policy.declaration.preface = value; localStorage[key] = JSON.stringify(saved); }
      }
    }, text);
    const loaded = () => page.getByText("Its text is loaded.").count();
    const link = async () => { await page.goto(`${new URL(page.url()).origin}/builder?template=x&type=environmental&orgId=11`, { waitUntil: "domcontentloaded" }); await atStep3(page).waitFor({ timeout: 30_000 }); await sleep(400); };
    await leaveText("Loaded weeks ago.");
    await page.reload({ waitUntil: "domcontentloaded" });
    await atStep3(page).waitFor({ timeout: 30_000 });
    assert.equal(await loaded(), 1, "a reload keeps it");
    await page.goto(`${new URL(page.url()).origin}/login`, { waitUntil: "domcontentloaded" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await link();
    assert.equal(await loaded(), 0, "a new policy starts without it");

    // The same after a draft that is still empty: not its areas, reference or missing roles.
    Object.assign(session.document.state, { policy: emptyPolicy({ responsibilities: [], focusAreas: ["Only from the earlier draft"] }), importedPolicy: { ...reference, fileName: "earlier.docx" } });
    await page.goto(`${new URL(page.url()).origin}/builder?draft=cover-fixture&orgId=11`, { waitUntil: "domcontentloaded" });
    await session.builder();
    await sleep(500);
    await link();
    assert.equal(await page.getByText("earlier.docx").count(), 0);
    await page.getByRole("button", { name: "Start with empty sections" }).click();
    await session.builder();
    const { state } = session.created.get("created-1");
    assert.ok(!state.policy.focusAreas.includes("Only from the earlier draft") && state.policy.focusAreas.length > 1);
    assert.ok(state.policy.responsibilities.length > 2, "the default roles are there");
    assert.equal(state.importedPolicy, null);
    await until(() => posts() === 2, "one policy, after the one that was refused");
    errors.push(...session.errors);
    await session.close();
    return { part: "fresh", errors };
  },

  /** Enter held on the AI button of a section, also in the SOP and handbook builders. */
  async held(browser) {
    const errors = [];
    const hold = async (page, button) => {
      await button.focus();
      for (let i = 0; i < 45; i += 1) { await page.keyboard.down("Enter"); await sleep(33); }
      await page.keyboard.up("Enter");
      await sleep(400);
    };
    const session = await open({ browser });
    session.ai.plan = () => ({ hold: true });
    await session.pill.click();
    await session.progress.getByRole("button", { name: /^Write all/ }).click();
    await session.page.keyboard.press("Escape");
    await session.until(() => session.ai.calls.length === 4, "four at a time");
    await sleep(400);
    await hold(session.page, session.page.locator("#section-scope [data-ai-trigger]").first());
    assert.equal(session.ai.calls.filter((call) => call.id === "scope").length, 1, "policy: Stop only stops");
    errors.push(...session.errors);
    await session.close();

    const company = { ...initialPolicy("environmental").company, name: "Northstar Manufacturing" };
    const paragraph = [{ id: "b1", type: "paragraph", text: "Purpose of this part." }];
    const withText = (item) => { Object.assign(item.sections.find((section) => section.enabled), { blocks: paragraph }); return item; };
    const manuals = {
      sop: createEmptyManual({ company, sops: [withText(createEmptySop({ title: "Waste handling", code: "SOP-01" }))] }),
      handbook: createEmptyHandbook({ company, chapters: [withText(createEmptyChapter({ title: "Working hours" }))] }),
    };
    for (const [kind, manual] of Object.entries(manuals)) {
      const stored = { id: "m1", kind, title: kind, currentStage: "write", lockVersion: 1, manual, organization: { id: 11, code: "NORTH", name: "Northstar Manufacturing" }, organizationId: 11, createdAt: "2026-10-01T10:00:00Z", updatedAt: "2026-10-01T10:00:00Z" };
      let asked = 0;
      const { page, context, errors: seen, close } = await openBuilder({ browser, url: "/manager/tasks", ready: (view) => view.getByRole("heading").first() });
      await context.route("**/api/documents/**", (route) => route.fulfill({ json: { manual: { ...stored, lockVersion: stored.lockVersion += 1 }, manuals: [] } }));
      await context.route(/\/api\/documents\/(sop|handbook)\/ai\?/, () => { asked += 1; return new Promise(() => {}); });
      await page.goto(`${new URL(page.url()).origin}/documents/${kind}/m1?orgId=11`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      const item = page.getByRole("button", { name: kind === "sop" ? /Waste handling/ : /Working hours/ }).first();
      await item.waitFor({ timeout: 60_000 });
      await item.click();
      const edit = page.locator("main [data-ai-trigger]").filter({ hasText: "AI edit" }).first();
      await edit.waitFor();
      await hold(page, edit);
      assert.equal(asked, 0, `${kind}: AI edit opens its menu and nothing more`);
      await page.keyboard.press("Escape");
      const write = page.locator("main [data-ai-trigger]").filter({ hasText: "AI Write" }).first();
      await hold(page, write);
      assert.equal(asked, 0, `${kind}: so does AI Write`);
      await page.keyboard.press("Enter");
      const stop = page.getByRole("button", { name: "Stop writing" }).first();
      await stop.waitFor();
      assert.equal(asked, 1, `${kind}: a new press writes`);
      await hold(page, stop);
      assert.equal(asked, 1, `${kind}: Stop only stops`);
      assert.equal(await stop.count(), 0);
      errors.push(...seen);
      await close();
    }
    return { part: "held", errors };
  },

  /** Stop pressed twice, by mouse, key and finger. */
  async stop(browser) {
    const errors = [];
    for (const how of ["mouse", "key", "touch"]) {
      const session = await open({ browser, ...(how === "touch" ? { hasTouch: true, viewport: { width: 390, height: 844 } } : {}) });
      const { page, ai, pill, progress, until } = session;
      ai.plan = () => ({ hold: true });
      await (how === "touch" ? pill.tap() : pill.click());
      const all = progress.getByRole("button", { name: "Write all 12" });
      const stop = progress.getByRole("button", { name: "Stop", exact: true });
      if (how === "mouse") await all.dblclick(); else await all.click();
      await until(() => ai.calls.length === 4, `${how}: four at a time, a double click on Write all does not stop them`);
      await sleep(1100);
      if (how === "mouse") await stop.dblclick();
      else if (how === "touch") {
        const box = await stop.boundingBox();
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
        await sleep(120);
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      } else {
        await stop.focus();
        // Playwright marks every further "down" of a key that is not released as a repeat.
        for (let i = 0; i < 45; i += 1) { await page.keyboard.down("Enter"); await sleep(33); }
        await page.keyboard.up("Enter");
      }
      await sleep(1300);
      assert.equal(ai.calls.length, 4, `${how}: nothing starts again`);
      assert.equal(await progress.getByText("Writing…").count(), 0, how);
      assert.ok(await all.isEnabled(), `${how}: Write all works again`);
      if (how === "key") { await all.focus(); await page.keyboard.press("Enter"); await until(() => ai.calls.length === 8, "a new press starts it"); }
      errors.push(...session.errors);
      await session.close();
    }
    return { part: "stop", errors };
  },

  /** One true message per cause, an answer cut halfway, and what a screen reader hears. */
  async says(browser) {
    const session = await open({ browser });
    const { page, ai, pill, progress, written, until, toasts, errors } = session;
    await page.evaluate(() => {
      window.__said = [];
      new MutationObserver((changes) => changes.forEach(({ target }) => {
        const region = (target.nodeType === 3 ? target.parentElement : target)?.closest?.('[role=status],[role=alert],[aria-live]');
        if (!region || region.getAttribute("aria-live") === "off" || region.closest(".pc-toast")) return;
        const text = region.textContent.trim();
        if (text && window.__said.at(-1) !== text) window.__said.push(text);
      })).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    const said = async () => (await page.evaluate(() => window.__said.splice(0))).filter((text) => /writ|sections/i.test(text));
    await pill.click();
    for (const [plan, message] of [
      [{ status: 503 }, /AI writing is not available yet\. You can write by hand/],
      [{ status: 401 }, /You are signed out.*your changes are not being saved\. Sign in again/],
      [{ status: 403 }, /no longer have access to this organization.*Ask your administrator/],
      [{ offline: true }, /server cannot be reached.*Check your internet connection/],
    ]) {
      const had = (await toasts()).length;
      ai.calls.length = 0;
      ai.plan = () => ({ delay: 60, ...plan });
      await progress.getByRole("button", { name: "Write all 12" }).click();
      await until(async () => await progress.getByText("Not written").count() === 12, "all of them wait for Retry");
      assert.equal(ai.calls.length, 4, "nothing else is asked");
      const news = (await toasts()).filter((text) => message.test(text));
      assert.equal(news.length, 1, `${message}: once (${had} before)`);
      if (plan.status !== 503) assert.ok(!/write by hand/.test(news[0]));
      await sleep(1100);
    }
    await said();
    const shown = (await toasts()).length;
    ai.calls.length = 0;
    ai.plan = (id, count) => id === "scope" || (id === "monitoring" && count === 1) ? { cutAt: 0.5, pace: 10 } : { pace: 5 };
    await progress.getByRole("button", { name: "Write all 12" }).click();
    await written(12, 13);
    await progress.getByRole("listitem").filter({ hasText: "Scope" }).getByText("Not written").waitFor();
    assert.equal(ai.calls.filter((call) => call.id === "scope").length, 2, "one automatic retry");
    assert.equal(ai.calls.filter((call) => call.id === "monitoring").length, 2);
    assert.ok((await toasts()).length <= shown, "a cut answer needs no message of its own");
    await sleep(1200);
    const first = await said();
    assert.equal(first[0], "AI is writing 12 sections.");
    assert.ok(first.length <= 3 && first.some((text) => /Not written: Scope/.test(text)), JSON.stringify(first));
    ai.plan = () => ({});
    await progress.getByRole("listitem").filter({ hasText: "Scope" }).getByRole("button", { name: "Retry" }).click();
    await written(13, 13);
    await sleep(1200);
    assert.deepEqual(await said(), ["AI is writing 1 section.", "AI has finished. Every section is written."]);
    return { part: "says", said: first, errors };
  },

  /** What counts as written: areas without content, roles after a reload, a role added by hand; and a header that stays put. */
  async counts(browser) {
    let session = null;
    const organization = { id: 11, code: "NORTH", name: "Northstar Manufacturing", deleted: false, expired: false };
    const task = { id: "t1", title: "Environmental policy", instructions: "", policyType: "environmental", organization, manager: { id: "9", name: "Morgan Manager", email: "morgan@example.test" }, dueDate: "2027-01-30", status: "in_progress", version: 1, documentId: "cover-fixture", documentVersion: 1, get progress() { return calculatePolicyProgress(session?.document.state.policy ?? policy); }, available: true, unavailableReason: null, createdAt: "2026-10-01T10:00:00Z", updatedAt: "2026-10-01T10:00:00Z", startedAt: "2026-10-01T10:00:00Z", completedAt: null };
    const base = emptyPolicy({ responsibilities: [] });
    const policy = { ...base, declaration: { preface: "Preface.", declaration: "Declaration.", scope: "Scope." }, qualitative: { "Energy use": ["We save energy."], "Water stewardship": ["We save water."] }, sdgs: [7], monitoring: "Monitoring.", reviewMechanism: "Review." };
    session = await open({ browser, policy, step: "responsibilities", tasks: [task] });
    const { page, ai, document, pill, progress, list, until, go, errors } = session;
    const number = async (locator) => Number((await locator.first().textContent()).match(/(\d+)\s*%/)?.[1]);
    const expected = calculatePolicyProgress(policy);
    assert.ok(expected.sections.filter((section) => ["qualitative", "quantitative", "responsibilities"].includes(section.kind)).every((section) => !section.filled));
    // Rail, task and pill agree on the parts that are missing.
    for (const label of ["Qualitative", "Quantitative", "Responsib"]) assert.match(await page.locator("[data-rail-item]").filter({ hasText: label }).getAttribute("aria-label"), /not written yet$/);
    const chip = page.locator("[data-task-chip]");
    await chip.waitFor();
    assert.equal(await number(chip), expected.percentage);
    const header = page.locator("header").first();
    const height = (await header.boundingBox()).height;
    await session.shot("header-with-task-1440");
    await chip.click();
    await page.getByRole("button", { name: "Mark task complete" }).click();
    await page.getByText(`${expected.totalSections - expected.filledSections} sections are not finished yet.`).waitFor();
    await page.getByRole("button", { name: "Keep editing" }).click();
    await page.keyboard.press("Escape");

    // The policy was created without roles, so after a reload they still are to be written.
    await page.reload({ waitUntil: "domcontentloaded" });
    await session.builder();
    await pill.click();
    await progress.getByRole("listitem").filter({ hasText: "Responsib" }).getByText("Not started").waitFor();
    assert.equal(await list("Qualitative Objectives").getByRole("listitem").count(), 1);
    // Add role while they are queued: the AI goes on, and the new row stays.
    ai.plan = () => ({ hold: true });
    await progress.getByRole("button", { name: /^Write all/ }).click();
    await until(() => ai.calls.length === 4, "four at a time");
    await page.keyboard.press("Escape");
    await go("Responsib");
    await page.getByRole("button", { name: "Add role" }).click();
    await sleep(300);
    await pill.click();
    await progress.getByRole("listitem").filter({ hasText: "Responsib" }).getByText(/Queued|Writing/).waitFor();
    await page.keyboard.press("Escape");
    // While sections arrive and are saved, the header keeps its height.
    const heights = page.evaluate(() => new Promise((resolve) => { const seen = new Set(); const began = performance.now(); const tick = () => { seen.add(Math.round(document.querySelector("header").getBoundingClientRect().height)); if (performance.now() - began < 5000) requestAnimationFrame(tick); else resolve([...seen]); }; tick(); }));
    ai.plan = () => ({ delay: 200 });
    ai.releaseAll();
    await until(() => document.state.policy.responsibilities.some((entry) => entry.role === "Plant heads"), "the roles arrive");
    assert.equal(document.state.policy.responsibilities.length, 3, "beside the row added by hand");
    assert.deepEqual(await heights, [Math.round(height)]);
    await until(async () => await number(chip) === 100, "the task shows the same number");
    assert.equal(calculatePolicyProgress(document.state.policy).percentage, 100);
    return { part: "counts", errors };
  },

  /** The cover waits for declaration and scope. The preview and a download wait for it, and it is no section. */
  async madeReview(browser) {
    const session = await createWithCover(browser, { plan: waitsForScope });
    const { page, ai, cover, covers, saved, coverRow, row, written, total, pill, progress, until, toasts, errors } = session;
    await coverRow("Queued");
    await until(() => Boolean(saved().declaration.declaration) && Boolean(saved().monitoring), "the other sections arrive");
    assert.equal(covers(), 0, "not before the scope is there");
    // Review & export, opened before its turn, waits for it instead of asking for its own.
    await session.mode("Review & export");
    await sleep(600);
    assert.equal(covers(), 0);
    await session.mode("Write");
    ai.plan = () => ({});
    ai.releaseAll();
    await session.made();
    assert.equal(cover.sent[0].declaration.scope, saved().declaration.scope || (await until(() => Boolean(saved().declaration.scope), "saved"), saved().declaration.scope));
    assert.ok(cover.sent[0].declaration.declaration && cover.sent[0].declaration.scope, "it is based on both");
    await written(total, total);
    await coverRow("Making…");
    await progress.getByText("Every section is written").waitFor();
    assert.equal(await progress.getByRole("button", { name: "Stop", exact: true }).count(), 0, "there is nothing left to stop");
    await session.mode("Review & export");
    await page.getByRole("button", { name: "Download PDF" }).click();
    await sleep(800);
    assert.equal(covers(), 1, "the preview and the download wait for the same one");
    cover.release();
    await session.arrived();
    await until(async () => (await toasts()).some((text) => /PDF export failed/.test(text)), "the stubbed download runs after it");
    await page.getByText("Your AI cover is ready.").waitFor();
    await until(() => session.library() > 0, "kept in the library");
    await pill.click();
    await progress.waitFor();
    assert.equal(await row("AI cover").count(), 0);
    // A reload and another visit ask for nothing.
    await sleep(1200);
    await page.reload({ waitUntil: "domcontentloaded" });
    await session.builder();
    await session.mode("Write");
    await session.mode("Review & export");
    await sleep(1200);
    assert.equal(covers(), 1);
    assert.equal(session.library(), 1, "kept once");
    assert.equal(saved().activeCoverVariant, "ai");
    await session.close();
    return { part: "madeReview", covers: covers(), errors };
  },

  /** The user in Design meanwhile: the button, the standard cover and the editor, before its turn and while it is made. */
  async madeDesign(browser) {
    const errors = [];
    const counted = {};
    const standard = (page) => page.getByRole("button", { name: "Standard", exact: true }).or(page.getByRole("radio", { name: "Standard", exact: true })).first();
    const actions = {
      button: async ({ page }) => { await page.getByRole("button", { name: "Generate AI cover" }).click(); },
      standard: async ({ page }) => { await standard(page).click(); },
      editor: async ({ page }) => { await page.getByRole("button", { name: "Edit this cover" }).click(); await page.locator("[data-cover-editor]").waitFor(); },
    };
    await Promise.all(Object.entries(actions).map(async ([name, act]) => { for (const when of ["before", "during"]) {
      const session = await createWithCover(browser, { plan: when === "before" ? waitsForScope : () => ({}) });
      const { page, ai, cover, covers, saved, row, until } = session;
      if (when === "during") await session.made();
      await session.openCoverSection();
      if (name === "button" && when === "during") assert.ok(await page.getByRole("button", { name: "Generating…" }).isDisabled(), "the button waits for the one being made");
      else await act(session);
      if (when === "before") {
        if (name !== "button") { await sleep(300); if (name === "standard") { await session.list(); assert.equal(await row("AI cover").count(), 0, "it left the run"); } }
        ai.plan = () => ({});
        ai.releaseAll();
        await until(() => Boolean(saved().declaration.scope), "the scope is written");
        await sleep(700);
      }
      const expected = when === "before" && name !== "button" ? 0 : 1;
      assert.equal(covers(), expected, `${name}, ${when}`);
      cover.release();
      if (expected) {
        await session.arrived();
        await until(() => session.library() === 1, `${name}, ${when}: kept once`);
        assert.equal(saved().activeCoverVariant === "ai", name === "button", `${name}, ${when}: the user's choice stays`);
      }
      await sleep(500);
      assert.equal(covers(), expected);
      assert.equal(session.library(), expected);
      counted[`${name}, ${when}`] = covers();
      errors.push(...session.errors);
      await session.close();
    } }));
    return { part: "madeDesign", covers: counted, errors };
  },

  /** Stop before its turn pays for nothing. Stop while it is made keeps what is paid for. */
  /** The organization has an older cover of this type: it is listed apart, and looking at the covers pays for nothing. */
  async madeGroups(browser) {
    const errors = [];
    const counted = {};
    const older = await storedAICover();
    const withOlder = (options) => createWithCover(browser, { library: [{ name: "Older cover", composition: older.policy.aiCoverComposition }], stored: older.stored, ...options });
    const coverSection = async ({ page, mode }) => { await mode("Design"); await page.getByRole("button", { name: /^Cover\b/ }).or(page.getByRole("tab", { name: /^Cover\b/ })).first().click(); await page.getByRole("heading", { name: "Cover", exact: true }).waitFor(); };
    const groups = ({ page }) => ({ panel: page.getByRole("region", { name: "Saved AI covers" }), own: page.getByRole("list", { name: "This policy" }).getByRole("listitem"), others: page.getByRole("list", { name: /^Other .+ covers$/ }).getByRole("listitem") });
    const apart = async (session, label) => {
      const { own, others } = groups(session);
      await session.until(async () => await own.count() === 1 && await others.count() === 1, `${label}: one cover in each group`);
      assert.equal(await others.getByRole("button", { name: /^(Use )?Older cover/ }).count() > 0, true, `${label}: the older one is with the others`);
      assert.equal(await own.getByRole("button", { name: /Older cover/ }).count(), 0, label);
    };
    for (const theme of ["light", "dark"]) {
      const session = await withOlder({ theme });
      const { page, cover, covers, saved, until } = session;
      const { panel, own, others } = groups(session);
      await session.made();
      await coverSection(session);
      await panel.getByRole("status").filter({ hasText: "The cover for this policy is being made." }).waitFor();
      await until(async () => await others.count() === 1, "the older cover is listed");
      assert.equal(await own.count(), 0);
      assert.ok(await page.getByRole("button", { name: "Generating…" }).isDisabled());
      assert.equal(covers(), 1, "during");
      cover.release();
      await session.arrived();
      await apart(session, "after it arrived");
      await session.mode("Review & export");
      await coverSection(session);
      await apart(session, "opened again");
      assert.equal(covers(), 1, "after");
      await page.setViewportSize({ width: 1440, height: 1100 });
      await panel.scrollIntoViewIfNeeded();
      await others.first().scrollIntoViewIfNeeded();
      await settleMotion(page, { timeout: 1500 });
      await sleep(500);
      await page.screenshot({ path: `${coverShots}/groups-${theme}.png` });
      const made = saved().madeAICovers;
      assert.equal(made.length, 1);
      await others.getByRole("button", { name: "Use Older cover" }).click();
      await until(() => saved().aiCoverComposition.background.assetId === older.policy.aiCoverComposition.background.assetId, "the older cover is used");
      await apart(session, "the older one in use");
      await own.getByRole("button", { name: /^Use / }).click();
      await until(() => saved().aiCoverComposition.background.assetId === made[0], "and the new one again");
      await apart(session, "the new one in use again");
      assert.deepEqual([covers(), saved().madeAICovers], [1, made]);
      counted[theme] = covers();
      errors.push(...session.errors);
      await session.close();
    }
    // It arrived while the user was elsewhere: it is still this policy's cover.
    const session = await withOlder();
    await session.made();
    await session.written(session.total, session.total);
    await session.leave();
    session.cover.release();
    await session.until(() => session.library() === 2, "kept in the library");
    await session.visit();
    await coverSection(session);
    await apart(session, "arrived while away");
    assert.ok(await session.page.getByRole("button", { name: "Generate AI cover" }).isEnabled(), "nothing is being made any more");
    await session.until(() => session.saved().madeAICovers?.length === 1, "written down with the policy");
    assert.equal(session.covers(), 1);
    counted.away = session.covers();
    errors.push(...session.errors);
    await session.close();
    return { part: "madeGroups", covers: counted, errors };
  },

  async madeStop(browser) {
    const early = await createWithCover(browser, { plan: () => ({ hold: true }) });
    await early.coverRow("Queued");
    await early.progress.getByRole("button", { name: "Stop", exact: true }).click();
    await early.coverRow("Not started");
    early.ai.plan = () => ({});
    early.ai.releaseAll();
    await sleep(1200);
    await early.progress.getByRole("button", { name: /^Write all/ }).click();
    await early.written(early.total, early.total);
    await sleep(500);
    assert.equal(early.covers(), 0, "Stop, and writing on, make no cover");
    await early.row("AI cover").getByRole("button", { name: "Write" }).dblclick();
    await early.made();
    early.cover.release();
    await early.arrived();
    assert.equal(early.covers(), 1, "its own button does, once");
    await early.close();

    const late = await createWithCover(browser, { plan: (id) => id === "scope" || id === "declaration" ? {} : { hold: true } });
    await late.made();
    await late.coverRow("Making…");
    await late.progress.getByRole("button", { name: "Stop", exact: true }).click();
    await late.coverRow("Finishing…");
    await late.progress.getByRole("button", { name: /^Write all/ }).waitFor();
    late.cover.release();
    await late.arrived();
    await late.row("AI cover").waitFor({ state: "detached" });
    await late.until(() => late.library() === 1, "kept in the library");
    assert.equal(late.covers(), 1);
    await late.close();
    return { part: "madeStop", covers: { early: early.covers(), late: late.covers() }, errors: [...early.errors, ...late.errors] };
  },

  /** Leaving before its turn pays for nothing. Leaving while it is made keeps it in the library, with the message. */
  async madeLeave(browser) {
    const counted = [];
    const errors = [];
    for (const when of ["before", "during"]) {
      const session = await createWithCover(browser, { plan: when === "before" ? waitsForScope : () => ({}) });
      const { page, ai, cover, covers, until, toasts, saved } = session;
      if (when === "during") { await session.made(); await session.written(session.total, session.total); } else await session.coverRow("Queued");
      await page.keyboard.press("Escape");
      await page.getByRole("link", { name: /Workspace/ }).first().click();
      await page.waitForFunction(() => !location.pathname.startsWith("/builder"), null, { timeout: 30_000 });
      ai.releaseAll();
      cover.release();
      if (when === "during") {
        await until(async () => (await toasts()).some((text) => /The new cover for .* is ready\. You left that policy/.test(text)), "the message");
        assert.equal(session.library(), 1);
        assert.equal(saved().aiCoverComposition, undefined);
      }
      await page.evaluate(() => window.next.router.push("/builder?draft=created-1&orgId=11"));
      await session.builder();
      await sleep(1000);
      assert.equal(covers(), when === "during" ? 1 : 0, "coming back starts nothing");
      counted.push(covers());
      errors.push(...session.errors);
      await session.close();
    }
    return { part: "madeLeave", covers: { before: counted[0], during: counted[1] }, errors };
  },

  /** Leaving while the cover is made and coming back: that cover is used, in its own policy only, and a chosen one stays. */
  async madeBack(browser) {
    const errors = [];
    const counted = {};
    const leftMessage = async ({ toasts }) => (await toasts()).filter((text) => /You left that policy/.test(text)).length;
    const cases = {
      beforeReview: async (session) => {
        await session.visit();
        await session.mode("Review & export");
        await sleep(1200);
        assert.equal(session.covers(), 1, "it waits for the first one");
        session.cover.release();
        await session.arrived();
        await session.page.getByText("Your AI cover is ready.").waitFor();
        assert.equal(await leftMessage(session), 0);
        assert.equal(session.saved().activeCoverVariant, "ai");
        return 1;
      },
      beforeWrite: async (session) => {
        await session.visit();
        session.cover.release();
        await session.arrived();
        assert.equal(await leftMessage(session), 0);
        await session.mode("Review & export");
        await session.page.getByText("This document uses the AI cover.").waitFor();
        return 1;
      },
      after: async (session) => {
        session.cover.release();
        await session.until(async () => await leftMessage(session) === 1, "the message");
        await session.visit();
        assert.equal(session.saved().aiCoverComposition, undefined, "nothing was written while it was closed");
        await session.mode("Review & export");
        await session.arrived();
        await session.page.getByText("Your AI cover is ready.").waitFor();
        assert.equal(session.saved().activeCoverVariant, "ai");
        return 1;
      },
      standard: async (session) => {
        const { page } = session;
        await session.visit();
        await session.mode("Design");
        await page.getByRole("button", { name: /^Cover\b/ }).or(page.getByRole("tab", { name: /^Cover\b/ })).first().click();
        assert.ok(await page.getByRole("button", { name: "Generating…" }).isDisabled(), "no second one while the first is on its way");
        assert.equal(session.covers(), 1);
        await page.getByRole("button", { name: "Standard", exact: true }).or(page.getByRole("radio", { name: "Standard", exact: true })).first().click();
        await session.until(() => session.saved().coverChosen, "the choice is saved");
        session.cover.release();
        await session.until(() => session.library() === 1, "kept in the library");
        await session.mode("Review & export");
        await page.getByText("This document uses the standard cover.").waitFor();
        await sleep(1200);
        assert.notEqual(session.saved().activeCoverVariant, "ai");
        return 1;
      },
      otherPolicy: async (session) => {
        const other = () => session.document.state.policy.aiCoverComposition;
        await session.visit("cover-fixture");
        session.cover.release();
        await session.until(async () => await leftMessage(session) === 1, "the message");
        await sleep(1200);
        assert.equal(other(), undefined, "it does not land in the other policy");
        await session.mode("Review & export");
        await session.until(() => session.covers() === 2, "the other policy asks for its own");
        await sleep(200);
        session.cover.release();
        await session.until(() => Boolean(other()), "and gets it");
        await sleep(300);
        await session.leave();
        await session.visit();
        await session.mode("Review & export");
        await session.arrived();
        assert.notEqual(session.saved().aiCoverComposition.background.assetId, other().background.assetId);
        return 2;
      },
    };
    await Promise.all(Object.entries(cases).map(async ([name, act]) => {
      const session = await createWithCover(browser);
      await session.made();
      await session.written(session.total, session.total);
      await session.leave();
      const expected = await act(session);
      await sleep(700);
      assert.equal(session.covers(), expected, name);
      assert.equal(session.library(), expected, `${name}: kept once`);
      counted[name] = session.covers();
      errors.push(...session.errors);
      await session.close();
    }));
    return { part: "madeBack", covers: counted, errors };
  },

  /** A tab whose policy was saved by another one since pays for nothing. Its own save that is still on its way is no other tab. */
  async madeOutdated(browser) {
    const refuse = (sent, stored) => sent.lockVersion === stored.lockVersion ? 0 : 409;
    const session = await open({ browser, aiCovers: true, gate: { save: refuse } });
    const { page, context, document, covers, until, errors } = session;
    const tab = await context.newPage();
    tab.on("pageerror", (error) => errors.push(error.message));
    await tab.goto(page.url(), { waitUntil: "domcontentloaded" });
    await tab.getByRole("group", { name: "Builder mode" }).waitFor({ timeout: 30_000 });
    await page.locator("textarea").first().fill("Changed in the first tab.");
    await until(() => document.lockVersion > 1, "saved by the first tab");
    await tab.getByRole("button", { name: "Review & export", exact: true }).click();
    const alert = tab.getByRole("alert").filter({ hasText: "This policy changed in another window. Reload it before continuing." }).filter({ has: tab.getByRole("button", { name: "Retry" }) });
    await alert.waitFor();
    await alert.getByRole("button", { name: "Retry" }).click();
    await sleep(1000);
    await alert.waitFor();
    assert.equal(covers(), 0, "the outdated tab pays for nothing");
    const outdated = covers();
    await session.close();

    let answer;
    const held = new Promise((resolve) => { answer = resolve; });
    const own = await open({ browser, aiCovers: true, gate: { save: refuse, saved: () => held } });
    await own.page.locator("textarea").first().fill("Changed a moment ago.");
    await own.until(() => own.document.lockVersion > 1, "stored, without an answer yet");
    await own.page.getByRole("button", { name: "Review & export", exact: true }).click();
    await sleep(1000);
    assert.equal(own.covers(), 0, "it waits for the answer");
    answer();
    await own.until(() => Boolean(own.document.state.policy.aiCoverComposition), "the cover is made and saved");
    assert.equal(own.covers(), 1);
    assert.deepEqual(await own.toasts(), []);
    await own.close();
    return { part: "madeOutdated", covers: { outdated, ownSave: own.covers() }, errors: [...errors, ...own.errors] };
  },

  /** The same policy in a second tab, also on Review & export while the first one makes the cover. */
  async madeTabs(browser) {
    const session = await createWithCover(browser);
    const { page, context, cover, covers, errors } = session;
    await session.made();
    await session.written(session.total, session.total);
    await sleep(1200);
    const tab = await context.newPage();
    tab.on("pageerror", (error) => errors.push(error.message));
    await tab.goto(page.url(), { waitUntil: "domcontentloaded" });
    await tab.getByRole("group", { name: "Builder mode" }).waitFor({ timeout: 30_000 });
    await sleep(700);
    assert.equal(covers(), 1, "opening it starts nothing");
    await tab.getByRole("button", { name: "Review & export", exact: true }).click();
    await sleep(1500);
    assert.equal(covers(), 1, "the second tab waits for the first");
    cover.release();
    await session.arrived();
    await tab.getByText(/Your AI cover is ready|This document uses the AI cover/).waitFor({ timeout: 20_000 });
    await sleep(700);
    assert.equal(covers(), 1, "and uses that cover");
    assert.equal(session.library(), 1);
    await session.close();
    return { part: "madeTabs", covers: covers(), errors };
  },

  /** A cover that fails: its row says so, the sections go on, and a missing key is said once. */
  async madeFail(browser) {
    const session = await createWithCover(browser, { status: 502, plan: (id) => id === "review" ? { hold: true } : {} });
    const { page, ai, cover, covers, written, total, coverRow, row, toasts, errors } = session;
    await session.made();
    cover.release();
    await coverRow("Not written");
    ai.releaseAll();
    await written(total, total);
    await sleep(800);
    assert.equal(covers(), 1, "no second try by itself");
    assert.deepEqual(await toasts(), []);
    cover.status = 503;
    await row("AI cover").getByRole("button", { name: "Retry" }).click();
    await session.until(() => covers() === 2, "Retry asks again");
    await sleep(200);
    cover.release();
    await coverRow("Not written");
    await session.until(async () => (await toasts()).length === 1, "one message");
    assert.match((await toasts())[0], /AI covers are not available yet/);
    cover.status = 0;
    await row("AI cover").getByRole("button", { name: "Retry" }).click();
    await session.until(() => covers() === 3, "Retry asks again");
    await sleep(200);
    cover.release();
    await session.arrived();
    await page.context().close();

    // Neither service has a key.
    const none = await createWithCover(browser, { status: 503, plan: () => ({ status: 503, delay: 100 }) });
    await none.made();
    none.cover.release();
    await none.coverRow("Not written");
    await sleep(500);
    const said = await none.toasts();
    assert.equal(said.length, 1);
    assert.match(said[0], /AI writing is not available yet/);
    await none.close();
    return { part: "madeFail", covers: { retriedTwice: covers(), noKeys: none.covers() }, errors: [...errors, ...none.errors] };
  },

  /** Pictures of the list with the cover in it. */
  async madeLook(browser) {
    const errors = [];
    const results = await Promise.all(["light", "dark"].map(async (theme) => {
      const session = await createWithCover(browser, { theme, plan: (id) => ["preface", "declaration", "scope"].includes(id) ? {} : { hold: true } });
      const { page, progress, coverRow } = session;
      await session.made();
      const seen = [];
      for (const width of [1440, 390]) {
        await page.keyboard.press("Escape");
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await sleep(300);
        await coverRow("Making…");
        await settleMotion(page, { timeout: 1500 });
        await page.screenshot({ path: `${coverShots}/pill-${width}-${theme}.png` });
        const box = await progress.boundingBox();
        seen.push({ width, theme, panelFits: box.x >= 0 && box.x + box.width <= width, ...await measure(page, '[role="dialog"] *, button[aria-haspopup="dialog"] *') });
      }
      errors.push(...session.errors);
      await session.close();
      return seen;
    }));
    for (const item of results.flat()) assert.ok(item.panelFits && item.pageFits && item.worst.ratio >= 4.5, JSON.stringify(item));
    return { part: "madeLook", looks: results.flat(), errors };
  },
};

/** Whether anything sticks out of the page, and the contrast of the small texts this feature added. */
const measure = (page, selector) => page.evaluate((query) => {
  const canvas = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  const over = (colors) => { canvas.clearRect(0, 0, 1, 1); for (const color of colors) { canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); } return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const light = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (element) => { const backs = []; for (let node = element; node; node = node.parentElement) backs.unshift(getComputedStyle(node).backgroundColor); const [a, b] = [light(over([...backs, getComputedStyle(element).color])), light(over(backs))].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05); };
  const texts = [...document.querySelectorAll(query)].filter((item) => item.getClientRects().length && !item.closest(":disabled") && [...item.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim()));
  const worst = texts.map((item) => ({ text: item.textContent.slice(0, 40), ratio: Number(ratio(item).toFixed(2)) })).sort((a, b) => a.ratio - b.ratio)[0];
  return { pageFits: document.documentElement.scrollWidth <= innerWidth, worst };
}, selector);

async function look(browser, theme) {
  const widths = [1440, 768, 390];
  const results = [];
  const setup = await open({ browser, theme, url: "/builder?type=environmental&orgId=11", ready: atStep3 });
  for (const width of widths) {
    await setup.page.setViewportSize({ width, height: 900 });
    await setup.shot(`setup-${width}-${theme}`);
    results.push({ screen: "setup", width, theme, ...await measure(setup.page, "main *") });
  }
  await setup.close();
  const session = await open({ browser, theme });
  const { page, ai, pill, progress, until, row, errors } = session;
  ai.plan = (id) => id === "preface" ? {} : id === "scope" ? { status: 502 } : { pace: 30, stopAt: 0.6 };
  await pill.click();
  await progress.getByRole("button", { name: "Write all 12" }).click();
  await row("Scope").getByText("Not written").waitFor();
  await until(async () => await progress.getByText("Writing…").count() === 4, "running");
  await sleep(1500);
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    if (await progress.count() === 0) await pill.click();
    await progress.waitFor();
    await sleep(350);
    await page.screenshot({ path: `${out}/pill-open-${width}-${theme}.png` });
    const box = await progress.boundingBox();
    results.push({ screen: "pill", width, theme, panelFits: box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 900, ...await measure(page, '[role="dialog"] *, button[aria-haspopup="dialog"] *') });
    await page.keyboard.press("Escape");
    await sleep(300);
    await page.screenshot({ path: `${out}/declaration-writing-${width}-${theme}.png` });
    results.push({ screen: "writing", width, theme, ...await measure(page, "header button *, header button") });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [label, name] of [["Qualitative", "objectives"], ["Quantitative", "targets"]]) {
    await page.locator("[data-rail-item]").filter({ hasText: label }).click();
    await sleep(700);
    await page.screenshot({ path: `${out}/${name}-writing-1440-${theme}.png` });
  }
  await session.close();
  return [...results, { theme, errors: [...setup.errors, ...errors] }];
}

const mode = process.env.MODE;
const names = mode && mode !== "look" ? [mode] : mode ? [] : Object.keys(parts);
const browsers = await Promise.all(Array.from({ length: names.length === 1 ? 1 : 2 }, launchBrowser));
let failed = false;
const print = (result) => { if (result.failed || result.errors?.length) failed = true; console.log(JSON.stringify(result)); };
async function attempt(name, browser) {
  const began = Date.now();
  try { print({ ...await parts[name](browser), seconds: Math.round((Date.now() - began) / 1000) }); }
  catch (error) {
    for (const [index, page] of browser.contexts().flatMap((context) => context.pages()).entries()) await page.screenshot({ path: `${out}/${name}-FAILED-${index}.png` }).catch(() => {});
    print({ part: name, failed: String(error.stack ?? error).slice(0, 1200) });
  }
  await Promise.all(browser.contexts().map((context) => context.close().catch(() => {})));
}
const queue = [...names];
await Promise.all(browsers.map(async (browser) => { for (let name = queue.shift(); name; name = queue.shift()) await attempt(name, browser); }));
if (!mode || mode === "look") (await Promise.all(["light", "dark"].map((theme, index) => look(browsers[index], theme)))).flat().forEach(print);
await Promise.all(browsers.map((browser) => browser.close()));
if (failed) process.exitCode = 1;
