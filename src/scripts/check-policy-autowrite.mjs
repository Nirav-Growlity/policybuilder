// node --import tsx scripts/check-policy-autowrite.mjs [out-dir]   (MODE=start, tasks, hands, run, away, cover, back, leave, fresh, stop, held, says, counts or look runs one part)
// Creates policies with AI from step 3 and works in the builder while they are written, with every AI answer faked.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { initialPolicy } from "../lib/store.ts";
import { initializeFocusAreaCatalogFromDefaults } from "../lib/focus-area-catalog.ts";
import { calculatePolicyProgress } from "../lib/policycraft-progress.ts";
import { parseImportedPolicyHtml } from "../lib/docx/parse.ts";
import { createEmptyManual, createEmptySop } from "../lib/sop/initial-manual.ts";
import { createEmptyChapter, createEmptyHandbook } from "../lib/handbook/initial-handbook.ts";
import { enterCoverEditor, launchBrowser, openBuilder } from "./cover-editor-fixture.mjs";
import { settleMotion } from "./settle-motion.mjs";

const out = process.argv[2] || "../.scratch/policy-autowrite/shots";
await mkdir(out, { recursive: true });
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
  return { ...session, ai, pill, progress, row, list, shot, written, until, go, toasts, builder };
}

const contentOf = (policy) => ({ declaration: policy.declaration, qualitative: policy.qualitative, targets: policy.quantitative.map(({ area, targets }) => [area, targets.map((item) => item.target)]), sdgs: policy.sdgs, roles: policy.responsibilities, monitoring: policy.monitoring, review: policy.reviewMechanism });

const parts = {
  /** New policies: step 3, Create, a failed creation, and everything that must not start any writing. */
  async start(browser) {
    let failCreate = true;
    const session = await open({ browser, url: "/builder?type=environmental&orgId=11", ready: atStep3, gate: { create: () => failCreate ? 500 : 0 } });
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
    const session = await open({ browser, step: "structure", tasks: [task], url: "/manager/tasks", ready: (page) => page.getByRole("button", { name: /Start task/ }).filter({ visible: true }).first() });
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
      session.end = async () => { errors.push(...session.errors); await session.close(); };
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
