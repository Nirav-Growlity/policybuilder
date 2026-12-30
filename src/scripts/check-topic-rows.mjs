// node --import tsx scripts/check-topic-rows.mjs [out-dir]   (MODE=flow, MODE=drafts or MODE=look runs one part)
// Clicks through Add row, AI Write and topic AI edits in the Qualitative and Quantitative steps, with every AI answer faked.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { defaultSections } from "../lib/sections.ts";
import { openBuilder } from "./cover-editor-fixture.mjs";
import { settleMotion } from "./settle-motion.mjs";

const out = process.argv[2] || "../.scratch/qualitative-rows";
await mkdir(out, { recursive: true });
const AREA = "Energy Efficiency and Renewable Energy";
const row = (target, more = {}) => ({ target, baseline: "FY 2024-25", deadline: "FY 2029-30", reportingFrequency: "Target period", ...more });
const policy = {
  focusAreas: [AREA, "Water"],
  focusAreaSelection: undefined,
  qualitative: { [AREA]: ["We meter energy use on every production line and review the readings each month.", "We train operators to switch off idle machines."], Water: [] },
  quantitative: [
    { area: AREA, targets: [row("Reduce specific energy consumption by 15% by FY 2029-30 from the FY 2024-25 baseline."), row("Train 100% of operators in energy saving every year.", { baseline: "", deadline: "", reportingFrequency: "Annually" })] },
    { area: "Water", targets: [] },
  ],
};

const customSection = { id: "custom-1", kind: "custom", title: "Grievances", enabled: true, blocks: [{ id: "b1", type: "paragraph", text: "We answer every grievance." }, { id: "b2", type: "bullets", text: "" }] };

async function open(step, options = {}) {
  const session = await openBuilder({ policy: step === "custom" ? { ...policy, sections: [...defaultSections(), customSection] } : policy, step, ...options });
  const ai = { calls: [], grammar: 0, delay: 0, grammarDelay: 0, fix: (text) => text, reply: null };
  await session.context.route("**/api/grammar**", async (route) => { ai.grammar += 1; const { text } = route.request().postDataJSON(); if (ai.grammarDelay) await new Promise((resolve) => setTimeout(resolve, ai.grammarDelay)); await route.fulfill({ json: { text: ai.fix(text) } }).catch(() => {}); });
  await session.context.route("**/api/ai?**", async (route) => {
    const body = route.request().postDataJSON();
    const { policy: _, referencePolicy: __, ...call } = body;
    ai.calls.push(call);
    if (ai.delay) await new Promise((resolve) => setTimeout(resolve, ai.delay));
    const sent = body.existingContent;
    const text = `We cut waste by ${10 + ai.calls.length}% through better maintenance.`;
    const years = { baseline: "FY 2025-26", deadline: "FY 2034-35", reportingFrequency: "Target period" };
    // The fake moves the years, as a model might, to show the app keeps the row's own.
    const result = body.edit ? ai.reply?.(sent) ?? { rows: sent.map((item) => ({ from: [item.id], text: `Edited: ${item.text}`, ...years })) }
      : body.type === "qualitative" ? { objectives: [text] } : { targets: [{ target: text, ...years }] };
    const raw = JSON.stringify(result);
    const events = [...raw.match(/[\s\S]{1,12}/g).map((delta) => ({ delta })), { done: true, result }];
    await route.fulfill({ contentType: "application/x-ndjson", body: events.map((event) => `${JSON.stringify(event)}\n`).join("") }).catch(() => {});
  });
  const { page } = session;
  await page.getByRole("button", { name: step === "custom" ? /^AI edit/ : /./ }).first().waitFor();
  if (step !== "custom") await page.locator("[data-authoring-root]").waitFor();
  const panel = page.locator("section.pc-authoring-panel").filter({ has: page.getByRole("heading", { name: AREA }) });
  await settleMotion(page);
  return { ...session, ai, panel, shot: async (name) => { await settleMotion(page, { timeout: 1500 }); await page.screenshot({ path: `${out}/${name}.png` }); } };
}

async function flow(step, noun) {
  const { page, panel, ai, shot, errors, browser } = await open(step);
  const field = (n) => panel.getByRole("textbox", { name: `${AREA} ${noun} ${n}`, exact: true });
  const values = () => panel.locator("textarea").evaluateAll((items) => items.map((item) => item.value));
  const rowButton = (word, n) => panel.getByRole("button", { name: `${word}, ${AREA} ${noun} ${n}`, exact: true });
  const topicEdit = panel.getByRole("button", { name: `AI edit, all ${noun}s in ${AREA}` });
  const dialog = page.getByRole("dialog", { name: /Edit with AI|Policy generation/ });
  const option = (name) => dialog.getByRole("button", { name });
  const toast = (text) => page.locator(".pc-toast").filter({ hasText: text }).last().waitFor();
  const instruct = async (text) => { await option(/^Custom instruction/).click(); await dialog.locator("textarea").fill(text); await dialog.getByRole("button", { name: /Apply|Generate/ }).click(); };
  const undo = (text) => page.locator(".pc-toast").filter({ hasText: text }).last().getByRole("button", { name: "Undo" }).click();
  const clearToasts = async () => { for (const button of await page.locator(".pc-toast-close").all()) await button.click({ timeout: 500 }).catch(() => {}); };
  try {
    const start = await values();
    await shot(`${step}-start`);
    await rowButton("AI edit", 1).click();
    await shot(`${step}-row-menu`);
    await page.keyboard.press("Escape");

    // Add row: at the end, focused, in view, not counted.
    await panel.getByRole("button", { name: "Add row" }).click();
    await page.waitForFunction((label) => document.activeElement?.getAttribute("aria-label") === label, `${AREA} ${noun} 3`);
    await page.waitForTimeout(500);
    assert.ok(await field(3).evaluate((item) => { const box = item.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; }), "the new row is in view");
    assert.ok(await panel.getByText(`2 ${noun}s`, { exact: true }).isVisible(), "an empty row is not counted");
    await rowButton("AI Write", 3).click();
    await shot(`${step}-empty-row-menu`);
    await page.keyboard.press("Escape");

    // Enter: nothing on an empty row; adds one after a written last row; the spelling check runs.
    await field(3).focus();
    await page.keyboard.press("Enter");
    assert.equal((await values()).length, 3);
    await page.keyboard.type("We recover heat from 3 compressors.");
    await page.keyboard.press("Enter");
    await page.waitForFunction((label) => document.activeElement?.getAttribute("aria-label") === label, `${AREA} ${noun} 4`);
    assert.equal((await values())[2], "We recover heat from 3 compressors.");
    await page.waitForTimeout(200);
    assert.equal(ai.grammar, 1, "the typed row is checked for spelling");

    // AI Write: stop, then write one item.
    ai.delay = 2500;
    await rowButton("AI Write", 4).click();
    await option(/^Suggest for me/).click();
    await shot(`${step}-writing`);
    await panel.getByRole("button", { name: "Stop writing" }).click();
    await toast("Stopped before");
    assert.equal((await values())[3], "");
    ai.delay = 0;
    await rowButton("AI Write", 4).click();
    await instruct("Give me 3 about maintenance");
    await toast("written");
    const call = ai.calls.at(-1);
    assert.equal(call.single, true);
    assert.equal(call.existingContent.length, 3);
    assert.equal(call.customPrompt, "Give me 3 about maintenance");
    let now = await values();
    assert.equal(now.length, 4);
    assert.match(now[3], /^We cut waste by/);
    await clearToasts();

    // Topic edit, with an empty row left alone, then undo after the user changed one row and added another.
    await panel.getByRole("button", { name: "Add row" }).click();
    await topicEdit.click();
    await shot(`${step}-topic-menu`);
    ai.delay = 1200;
    await option(/^Improve/).click();
    await page.waitForTimeout(300);
    assert.ok(await panel.getByRole("button", { name: "Add row" }).isDisabled());
    await shot(`${step}-topic-running`);
    await panel.getByRole("button", { name: "Stop writing" }).click();
    await toast("were left unchanged");
    assert.deepEqual(await values(), [...now, ""]);
    ai.delay = 0;
    const selects = () => panel.getByRole("combobox").allTextContents();
    const years = await selects();
    await topicEdit.click();
    await option(/^Improve/).click();
    await toast(`4 ${noun}s improved`);
    assert.equal(ai.calls.at(-1).existingContent.length, 4, "the empty row is not sent");
    const edited = await values();
    assert.equal(edited.length, 5);
    assert.equal(edited[4], "");
    assert.ok(edited.slice(0, 4).every((item, index) => item === `Edited: ${now[index]}`), JSON.stringify(edited));
    assert.deepEqual(await selects(), years, "years and basis stay");
    await shot(`${step}-topic-done`);
    await field(2).fill("Mine now, 7%.");
    await field(5).fill("Added later, 8%.");
    await page.locator(".pc-toast").filter({ hasText: "improved" }).getByRole("button", { name: "Undo" }).click();
    await toast("you changed since were kept");
    assert.deepEqual(await values(), [now[0], "Mine now, 7%.", now[2], now[3], "Added later, 8%."]);
    await clearToasts();

    // A figure the AI changed keeps that row's text. An answer without matching ids changes nothing.
    now = await values();
    ai.reply = (sent) => ({ rows: sent.map((item, index) => ({ from: [item.id], text: index ? `Fixed: ${item.text}` : `${item.text} 99%.` })) });
    await topicEdit.click();
    await option(/^Fix grammar/).click();
    await toast(`1 ${noun} was left as it was because the AI changed a figure.`);
    await shot(`${step}-figure-kept`);
    assert.deepEqual(await values(), now.map((item, index) => index ? `Fixed: ${item}` : item));
    await undo("because the AI changed a figure");
    assert.deepEqual(await values(), now);
    await clearToasts();
    ai.reply = (sent) => ({ rows: sent.slice(1).map((item) => ({ from: [item.id], text: item.text })) });
    await topicEdit.click();
    await option(/^Rewrite/).click();
    await toast("so nothing was changed");
    assert.deepEqual(await values(), now);
    await clearToasts();

    // Custom: merge the first two and move the last row first. Undo while another row is being improved.
    ai.reply = (sent) => ({ rows: [sent[4], sent[0], sent[2], sent[3]].map((item) => ({ from: item === sent[0] ? [sent[0].id, sent[1].id] : [item.id], text: item.text })) });
    await topicEdit.click();
    await instruct("Merge the first and second, and put the last one first");
    await toast(`2 ${noun}s merged into 1. Order changed.`);
    assert.deepEqual(await values(), [now[4], now[0], now[2], now[3]]);
    await shot(`${step}-merged`);
    ai.reply = null;
    ai.delay = 900;
    await rowButton("AI edit", 3).click();
    await option(/^Improve/).click();
    await page.waitForTimeout(150);
    await undo("merged into 1");
    await toast(`${noun === "target" ? "Target" : "Objective"} improved`);
    assert.deepEqual(await values(), [now[0], now[1], `Edited: ${now[2]}`, now[3], now[4]]);
    await undo(`${noun === "target" ? "Target" : "Objective"} improved`);
    await toast("AI edit undone");
    assert.deepEqual(await values(), now);
    await clearToasts();

    // Keyboard only: the focus stays on the button after an edit and after Undo.
    ai.delay = 300;
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent || document.activeElement?.tagName);
    await rowButton("AI edit", 2).focus();
    await page.keyboard.press("Enter");
    await option(/^Improve/).waitFor();
    await page.waitForFunction(() => document.activeElement?.closest('[role="dialog"]'));
    await page.keyboard.press("Enter");
    await page.waitForTimeout(120);
    assert.equal(await focused(), "Stop writing");
    await toast("improved");
    assert.equal(await focused(), `AI edit, ${AREA} ${noun} 2`);
    await page.locator(".pc-toast-action").last().focus();
    await page.keyboard.press("Enter");
    await toast("AI edit undone");
    await page.waitForTimeout(400);
    assert.equal(await focused(), `AI edit, ${AREA} ${noun} 2`);
    await clearToasts();

    // Enter towards a row the AI is writing goes past it, and the focus stays where the user went.
    ai.delay = 900;
    await rowButton("AI edit", 2).click();
    await option(/^Improve/).click();
    await field(1).focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(100);
    assert.equal(await focused(), `${AREA} ${noun} 3`);
    await field(4).focus();
    await toast("improved");
    await page.waitForTimeout(400);
    assert.equal(await focused(), `${AREA} ${noun} 4`);
    await undo("improved");
    await clearToasts();

    // Deleting row 1 while the spelling of row 2 is checked: the correction stays with its row.
    ai.delay = 0;
    ai.grammarDelay = 900;
    ai.fix = (text) => text.replace("teh", "the");
    await field(2).fill("We check teh meters, 7%.");
    await field(2).blur();
    await panel.getByRole("button", { name: "Remove row 1" }).click();
    await page.waitForTimeout(1300);
    assert.deepEqual(await values(), ["We check the meters, 7%.", ...now.slice(2)]);
    ai.grammarDelay = 0;

    // Deleting a row while the AI writes it, then leaving the step during an edit.
    ai.delay = 1000;
    await rowButton("AI edit", 1).click();
    await option(/^Improve/).click();
    await panel.getByRole("button", { name: "Remove row 1" }).click();
    await page.waitForTimeout(1300);
    assert.deepEqual(await values(), now.slice(2));
    await topicEdit.click();
    await option(/^Improve/).click();
    await page.waitForTimeout(100);
    const step2 = page.getByRole("button", { name: step === "qualitative" ? /Quantitative/ : /Qualitative/ }).first();
    await step2.click();
    await page.waitForTimeout(1300);
    await page.getByRole("button", { name: step === "qualitative" ? /Qualitative/ : /Quantitative/ }).first().click();
    await field(1).waitFor();
    assert.deepEqual(await values(), now.slice(2));
    return { step, start: start.length, calls: ai.calls.length, errors };
  } catch (error) {
    await page.screenshot({ path: `${out}/${step}-FAILED.png` });
    return { step, failed: error.message.slice(0, 600), errors };
  } finally { await browser.close(); }
}

/** Two drafts of one organisation share a topic. Nothing started in the first may reach the second. */
async function drafts(step, noun) {
  const first = [0, 1, 2].map((index) => step === "qualitative" ? `Row ${index}.` : row(`Row ${index} by FY 2029-30.`));
  const patch = { ...policy, [step]: step === "qualitative" ? { [AREA]: first, Water: [] } : [{ area: AREA, targets: first }, { area: "Water", targets: [] }] };
  const { page, panel, ai, context, document, errors, browser } = await open(step, { policy: patch });
  // Draft two starts as draft one after its last row was removed, so only the draft itself tells them apart.
  const second = structuredClone({ ...document, id: "draft-two", title: "Second policy" });
  if (step === "qualitative") second.state.policy.qualitative[AREA].pop(); else second.state.policy.quantitative[0].targets.pop();
  await context.route("**/api/policycraft/documents/draft-two**", async (route) => {
    if (route.request().method() === "PATCH") Object.assign(second, { state: route.request().postDataJSON().state, lockVersion: second.lockVersion + 1 });
    await route.fulfill({ json: { document: second, progress: { percentage: 0, filledSections: 0, totalSections: 1 } } });
  });
  const values = () => panel.locator("textarea").evaluateAll((items) => items.map((item) => item.value));
  const dialog = page.getByRole("dialog", { name: /Edit with AI|Policy generation/ });
  const button = (name) => panel.getByRole("button", { name });
  const show = async (id, count) => {
    await page.evaluate((draft) => window.next.router.push(`/builder?draft=${draft}&orgId=11`), id);
    await page.waitForFunction(([draft, total]) => location.search.includes(draft) && document.querySelector("section.pc-authoring-panel")?.querySelectorAll("textarea").length === total, [id, count]);
  };
  const toasts = () => page.locator(".pc-toast").allTextContents();
  let during = "undo";
  try {
    const one = await values();
    assert.equal(one.length, 3);
    const removeThird = async () => {
      ai.delay = 0;
      ai.reply = (sent) => ({ rows: sent.slice(0, 2).map((item) => ({ from: [item.id], text: item.text })), removed: [sent[2].id] });
      await button(/^AI edit, all/).click();
      await dialog.getByRole("button", { name: /^Custom instruction/ }).click();
      await dialog.locator("textarea").fill("Remove number 3");
      await dialog.getByRole("button", { name: "Apply" }).click();
      await page.locator(".pc-toast").filter({ hasText: `1 ${noun} removed.` }).waitFor();
      ai.reply = null;
    };
    // Back to the workspace: the message with Undo goes with its draft.
    await removeThird();
    await page.waitForTimeout(1200);
    await page.getByRole("link", { name: /Workspace/ }).first().click();
    await page.waitForFunction(() => !location.pathname.startsWith("/builder"));
    await page.waitForFunction(() => !document.querySelector(".pc-toast"), null, { timeout: 5000 });
    await show("draft-two", 2);
    assert.deepEqual(await toasts(), [], "no Undo in the other draft");
    const two = await values();
    assert.deepEqual(two, one.slice(0, 2));

    // Work that is still running when the other draft opens.
    const late = {
      edit: async () => { await button(/^AI edit, all/).click(); await dialog.getByRole("button", { name: /^Improve/ }).click(); },
      row: async () => { await button(new RegExp(`^AI edit, ${AREA} ${noun} 1`)).click(); await dialog.getByRole("button", { name: /^Improve/ }).click(); },
      generate: async () => { await button(/^AI Generate/).click(); await dialog.getByRole("button", { name: /^Suggest for me/ }).click(); },
      write: async () => { await button("Add row").click(); await button(/^AI Write/).click(); await dialog.getByRole("button", { name: /^Suggest for me/ }).click(); },
      spelling: async () => { ai.fix = (text) => `${text} Corrected.`; ai.grammarDelay = 2500; await panel.locator("textarea").first().fill("Row 0, typed."); await panel.locator("textarea").first().blur(); },
      ...(step === "quantitative" ? { topic: async () => { ai.fix = (text) => text; ai.grammarDelay = 2500; await page.getByRole("button", { name: "Add topic" }).click(); await page.getByRole("textbox", { name: "New quantitative topic" }).fill("Late topic"); await page.getByRole("button", { name: "Generate targets" }).click(); } } : {}),
    };
    ai.delay = 2500;
    let rowsInOne = 2;
    for (const [name, start] of Object.entries(late)) {
      during = `${name}: opening draft one`;
      await show("cover-fixture", rowsInOne);
      await start();
      if (name === "write") rowsInOne += 1;
      await page.waitForTimeout(300);
      during = `${name}: opening draft two`;
      await show("draft-two", 2);
      await page.waitForTimeout(2500);
      assert.deepEqual(await values(), two, `${name}: draft two is untouched`);
      assert.deepEqual(await toasts(), [], `${name}: no message about the other draft`);
      assert.equal(await page.getByRole("heading", { name: "Late topic" }).count(), 0);
    }
    const saved = step === "qualitative" ? second.state.policy.qualitative[AREA] : second.state.policy.quantitative[0].targets.map((item) => item.target);
    assert.deepEqual(saved, two, "draft two is saved as it was");
    return { step, drafts: "kept apart", late: Object.keys(late), errors };
  } catch (error) {
    await page.screenshot({ path: `${out}/${step}-drafts-FAILED.png` });
    return { step, during, url: page.url(), failed: error.message.slice(0, 700), errors };
  } finally { await browser.close(); }
}

/** Contrast of the resting row actions, and whether anything sticks out of its header or the page. */
/** The same for focus areas, whose names are checked for spelling before they count. */
async function focusDrafts() {
  const { page, ai, context, document, errors, browser } = await open("focus");
  const second = structuredClone({ ...document, id: "draft-two", title: "Second policy" });
  second.state.policy.focusAreas = [AREA];
  await context.route("**/api/policycraft/documents/draft-two**", async (route) => {
    if (route.request().method() === "PATCH") Object.assign(second, { state: route.request().postDataJSON().state, lockVersion: second.lockVersion + 1 });
    await route.fulfill({ json: { document: second, progress: { percentage: 0, filledSections: 0, totalSections: 1 } } });
  });
  const typed = page.locator("#focus-area-new");
  const show = async (id, count) => {
    await page.evaluate((draft) => window.next.router.push(`/builder?draft=${draft}&orgId=11`), id);
    await page.waitForFunction(([draft, total]) => location.search.includes(draft) && document.querySelector("[data-authoring-root]")?.textContent.includes(`${total} selected`), [id, count]);
  };
  try {
    ai.grammarDelay = 2500;
    await typed.fill("Late area");
    await typed.press("Enter");
    await page.waitForTimeout(300);
    assert.equal(ai.grammar, 1, "the name is being checked");
    await show("draft-two", 1);
    await page.waitForTimeout(3500);
    assert.deepEqual(second.state.policy.focusAreas, [AREA], "draft two is saved as it was");
    assert.equal(await page.getByText("Late area").count(), 0);
    assert.equal(await typed.inputValue(), "", "the name typed in draft one is gone");
    assert.deepEqual(await page.locator(".pc-toast").allTextContents(), []);
    // In one and the same draft it still arrives.
    ai.grammarDelay = 300;
    await typed.fill("Own area");
    await typed.press("Enter");
    await page.waitForFunction(() => document.querySelector("[data-authoring-root]")?.textContent.includes("2 selected"));
    return { step: "focus", drafts: "kept apart", errors };
  } catch (error) {
    await page.screenshot({ path: `${out}/focus-drafts-FAILED.png` });
    return { step: "focus", drafts: "FAILED", url: page.url(), failed: error.message.slice(0, 700), errors };
  } finally { await browser.close(); }
}

const measure = (page) => page.evaluate(() => {
  const canvas = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  const over = (colors) => { canvas.clearRect(0, 0, 1, 1); for (const color of colors) { canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); } return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const light = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (element) => {
    const backs = [];
    let opacity = 1;
    for (let node = element; node; node = node.parentElement) { const style = getComputedStyle(node); backs.unshift(style.backgroundColor); opacity *= Number(style.opacity); }
    const [a, b] = [light(over([...backs, getComputedStyle(element).color])), light(over(backs))].sort((x, y) => y - x);
    return { ratio: Number(((a + 0.05) / (b + 0.05)).toFixed(2)), opacity };
  };
  const actions = [...document.querySelectorAll('[class*="rowActions"]:not([inert]) button:not(:disabled)')].map(contrast);
  const headers = [...document.querySelectorAll(".pc-authoring-panel-header")].map((header) => {
    const box = header.getBoundingClientRect();
    return [...header.querySelectorAll("button, h3")].every((item) => { const own = item.getBoundingClientRect(); return own.left >= box.left && own.right <= box.right + 1; });
  });
  return { actions: actions.length, minContrast: Math.min(...actions.map((item) => item.ratio)), minOpacity: Math.min(...actions.map((item) => item.opacity)), headersFit: headers.every(Boolean), pageFits: document.documentElement.scrollWidth <= innerWidth };
});

async function look(step, theme, widths) {
  const session = await open(step, { viewport: { width: widths[0], height: 900 }, theme });
  const results = [];
  try {
    for (const width of widths) {
      await session.page.setViewportSize({ width, height: 900 });
      await session.shot(`${step}-${width}-${theme}`);
      const result = { step, width, theme, ...await measure(session.page), errors: session.errors };
      if (step === "qualitative" || step === "quantitative") {
        // Both AI menus must fit on the screen.
        for (const [name, button] of [["topic", session.panel.getByRole("button", { name: /^AI edit, all/ })], ["generate", session.panel.getByRole("button", { name: /^AI Generate/ })], ["row", session.panel.getByRole("button", { name: new RegExp(`^AI edit, ${AREA}`) }).first()]]) {
          await button.click();
          const menu = session.page.getByRole("dialog", { name: /Edit with AI|Policy generation/ });
          await menu.waitFor();
          await session.page.waitForTimeout(300);
          const box = await menu.boundingBox();
          result[`${name}Menu`] = box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 900 ? "fits" : JSON.stringify(box);
          if (width === 390 && theme === "light") await session.shot(`${step}-390-${name}-menu`);
          await session.page.keyboard.press("Escape");
          await menu.waitFor({ state: "detached" });
        }
      }
      results.push(result);
    }
  } catch (error) { results.push({ step, theme, failed: error.message.slice(0, 300) }); }
  finally { await session.browser.close(); }
  return results;
}

const mode = process.env.MODE;
const print = (results) => { for (const result of results.flat()) console.log(JSON.stringify(result)); };
if (mode !== "look" && mode !== "drafts") print(await Promise.all([flow("qualitative", "objective"), flow("quantitative", "target")]));
if (!mode || mode === "drafts") print(await Promise.all([drafts("qualitative", "objective"), drafts("quantitative", "target"), focusDrafts()]));
if (!mode || mode === "look") {
  const widths = [1440, 768, 390];
  print(await Promise.all(["light", "dark"].flatMap((theme) => ["qualitative", "quantitative"].map((step) => look(step, theme, widths)))));
  print(await Promise.all([look("structure", "light", [1440, 390]), look("responsibilities", "light", [1440, 390]), look("focus", "dark", [1440]), look("custom", "light", [1440])]));
}
