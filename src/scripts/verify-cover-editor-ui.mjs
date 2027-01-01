// node --import tsx scripts/verify-cover-editor-ui.mjs [groups]
// Uses the cover editor the way a person does, with a real pointer and keyboard,
// in the running app (POLICYCRAFT_UI_URL, default http://localhost:3000).
// The groups are independent and run side by side, each in its own private window
// (WORKERS=2 for a slower computer).
// COVER=old, layout, generated or logo runs the groups that start on a normal cover on an AI cover instead:
// one from before the editor, one with a layout from the Designs panel, and a newly made one without and with a logo.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import sharp from "sharp";
import { enterCoverEditor, fixtureArtwork, fixtureLogo, fixturePhoto, launchBrowser, letteringAnswer, openBuilder, openCoverEditor, storedAICover, STORED_ARTWORK, textAnswer } from "./cover-editor-fixture.mjs";
import { settleMotion } from "./settle-motion.mjs";

const { makeSamplePolicy } = await import("../lib/store.ts");
const { toAuthoredCover } = await import("../lib/authored-cover.ts");
const { normalizeCoverComposition } = await import("../lib/cover-composition.ts");
const { coverGallery } = await import("../lib/cover-gallery.ts");
const { pictureCover, pictureLayouts } = await import("../lib/cover-gallery/on-picture.ts");
const { createAICoverComposition, fallbackAICoverLayout } = await import("../lib/ai/cover.ts");
const { readCoverGround } = await import("../lib/ai/cover-contrast.ts");
const { applyCoverTextStyle } = await import("../lib/cover-text-styles.ts");
const { drawnCoverTextRows, resolveCoverTextLayout } = await import("../lib/cover-renderer.ts");
const sample = makeSamplePolicy();
const company = { ...sample.company, companyLogo: await fixtureLogo() };
const COVER = process.env.COVER;
const TITLE = COVER && COVER !== "layout" ? "ai-cover-policyTitle" : "cover-policy-title";
const only = process.argv.slice(2);
const results = [];
const times = [];

function tools(session) {
  const { page, document } = session;
  const layer = (id) => page.locator(`[data-cover-page] [data-cover-layer="${id}"]`);
  const selection = page.locator("[data-cover-selection]");
  const helpers = {
    page, layer, selection,
    box: async (locator) => { const box = await locator.boundingBox(); assert.ok(box, "not on the page"); return box; },
    ids: () => page.locator("[data-cover-page] [data-cover-layer]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-cover-layer"))),
    centre: async (locator) => { const box = await helpers.box(locator); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; },
    /** Waits out a double click, so two clicks in a row stay two clicks. */
    click: async (id, options) => { await page.waitForTimeout(420); const box = await helpers.box(layer(id)); await page.mouse.click(box.x + Math.min(20, box.width / 3), box.y + Math.min(12, box.height / 2), options); },
    /** Presses, moves in steps like a hand does, and lifts. `during` runs before lifting. */
    drag: async (from, to, { keys = [], during } = {}) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      for (const key of keys) await page.keyboard.down(key);
      await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 });
      await page.mouse.move(to.x, to.y, { steps: 5 });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await during?.();
      await page.mouse.up();
      for (const key of keys) await page.keyboard.up(key);
    },
    handle: (name) => page.locator(`[data-cover-selection] [data-handle="${name}"]`),
    panel: async (name) => {
      const tab = page.getByRole("navigation", { name: "Cover tools" }).getByRole("button", { name, exact: true });
      if (await tab.getAttribute("aria-expanded") !== "true") await tab.click();
    },
    /** Opens a layer for typing with a double click. */
    edit: async (id = TITLE) => { await page.waitForTimeout(420); const at = await helpers.box(layer(id)); await page.mouse.dblclick(at.x + Math.min(20, at.width / 3), at.y + Math.min(12, at.height / 2)); await page.locator("[data-inline-text]").waitFor(); },
    typeOver: async (words) => { await page.keyboard.press("Control+a"); await page.keyboard.type(words); },
    /** Opens the editor if the check before this one left it closed. */
    ensureEditor: async () => { if (!await page.locator("[data-cover-editor]").count()) await enterCoverEditor(page); },
    pixels: async () => (await helpers.box(page.locator("[data-cover-page]"))).width / 210,
    /** The policy as autosave last stored it. */
    saved: async (check, message) => {
      const deadline = Date.now() + 8000;
      for (;;) {
        const { policy } = document.state;
        if (check(policy)) return policy;
        if (Date.now() > deadline) assert.fail(`${message}: ${JSON.stringify({ active: policy.activeCoverVariant, chosen: policy.coverChosen, own: policy.coverComposition?.elements?.length })}`);
        await page.waitForTimeout(100);
      }
    },
  };
  return helpers;
}
/** Fonts start loading when their text is laid out, so that has to happen first. */
const fontsLoaded = (page) => page.evaluate(async () => { await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); await document.fonts.ready; });
const near = (actual, expected, by, message) => assert.ok(Math.abs(actual - expected) <= by, `${message}: ${actual} is not ${expected} (±${by})`);

const WORDS = "Fjord policy, gypsy Quay";
/** Type that leaves its box: tight lines, slanted ends, swashes. One row each. */
const GLYPHS = Object.fromEntries([
  { name: "line height 0.98", fontFamily: "Playfair Display", bold: true, lineHeight: 0.98 },
  { name: "line height 1.04, centred", fontFamily: "Inter", bold: true, lineHeight: 1.04, align: "center" },
  { name: "line height 0.8, right", fontFamily: "Georgia", lineHeight: 0.8, align: "right" },
  { name: "italic", fontFamily: "Playfair Display", italic: true, lineHeight: 1 },
  { name: "italic at the right edge", fontFamily: "Cormorant Garamond", italic: true, lineHeight: 1, align: "right" },
  { name: "handwriting", fontFamily: "Caveat", lineHeight: 0.9 },
  { name: "capitals, underlined and spaced", fontFamily: "Archivo", uppercase: true, underline: true, letterSpacing: 2, lineHeight: 1 },
].map((type, index) => [`glyphs-${index}`, type]));
function glyphCover() {
  const cover = toAuthoredCover({ ...sample, company });
  const elements = Object.entries(GLYPHS).map(([id, { name, ...type }], index) => ({
    id, name, type: "text", x: 25, y: 14 + index * 39, width: 100, height: 10, zIndex: index, rotation: 0, opacity: 1, visible: true, locked: false,
    content: { kind: "literal", text: WORDS }, fontSize: 36, color: "#000000", bold: false, italic: false, underline: false, align: "left", letterSpacing: 0, ...type,
  }));
  return { ...cover, background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } }, elements };
}
/** An AI cover as they were saved before the editor: not marked as final, with a details line that no longer prints. */
async function oldAICover() {
  const text = { type: "text", x: 24, width: 126, rotation: 0, opacity: 1, visible: true, locked: false, aspectLocked: false, fontFamily: "Inter", color: "#174C3C", bold: true, italic: false, underline: false, align: "left", lineHeight: 1.2, letterSpacing: 0 };
  return {
    schemaVersion: 1, sourceTemplateId: "ai-generated",
    background: { color: "#FFFFFF", assetId: await fixtureArtwork(), fit: "contain", focalPoint: { x: 50, y: 50 } },
    elements: [
      { ...text, id: "ai-cover-policyTitle", y: 78, height: 64, zIndex: 13, fontSize: 32, lineHeight: 1.08, content: { kind: "binding", binding: "policyTitle" } },
      { ...text, id: "ai-cover-companyName", y: 24, height: 25, zIndex: 15, fontSize: 12, content: { kind: "binding", binding: "companyName" } },
      { ...text, id: "ai-cover-metadata", y: 200, height: 10, zIndex: 15, fontSize: 9, content: { kind: "literal", text: "Document ASC-ENV-001" } },
    ],
  };
}
/** The cover such a group changes. */
const own = (policy) => COVER ? policy.aiCoverComposition : policy.coverComposition;
/** What a group without a policy of its own starts on. */
async function startingCover() {
  if (!COVER) return { policy: { company } };
  const owner = COVER === "logo" ? { company } : noLogo;
  const { policy, stored } = await storedAICover(owner);
  const full = { ...sample, ...policy };
  const old = await oldAICover();
  const made = policy.aiCoverComposition;
  const { ground } = await readCoverGround(full, made.background, stored[STORED_ARTWORK]);
  const cover = {
    old: () => ({ ...old, background: made.background }),
    layout: () => pictureLayouts(full, pictureCover(full, made), ground, made).find(({ id }) => id === "swiss").build(),
    // With its title in one layer, as the checks expect. The group "ai" edits one in two layers.
    generated: () => ({ ...made, elements: [...made.elements.filter(({ role }) => !role?.startsWith("title")), old.elements[0]] }),
  }[COVER === "logo" ? "generated" : COVER]();
  return { policy: { ...policy, aiCoverComposition: cover }, stored };
}
/** The layers that print the policy title, in reading order. Older covers have one and no roles. */
const titleLayers = ({ elements }) => {
  const styled = ["title", "titleLead", "titleLast"].flatMap((role) => elements.filter((element) => element.type === "text" && element.role === role));
  return styled.length ? styled : elements.filter((element) => element.id === "ai-cover-policyTitle");
};
const OWN_WORDS = "My own words";
/** A cover with a line of the user's own. */
function withWords(cover) {
  const edited = { ...toAuthoredCover({ ...sample, ...noLogo }, cover), generated: undefined, brand: undefined };
  const line = { id: "text-12345678-1234", type: "text", x: 20, y: 210, width: 100, height: 12, zIndex: 90, rotation: 0, opacity: 1, visible: true, locked: false, content: { kind: "literal", text: OWN_WORDS }, fontFamily: "Inter", fontSize: 18, color: "#102030", bold: true, italic: false, underline: false, align: "left", lineHeight: 1.2, letterSpacing: 0 };
  return { ...edited, elements: [...edited.elements, line] };
}
const hasWords = (cover) => JSON.stringify(cover ?? null).includes(OWN_WORDS);
const openCoverSection = async (page) => {
  await page.getByRole("button", { name: "Design", exact: true }).click();
  await page.getByRole("button", { name: /^Cover\b/ }).or(page.getByRole("tab", { name: /^Cover\b/ })).first().click();
  await page.getByRole("radiogroup", { name: "Cover in use" }).waitFor();
};
/** The editor's way back is named after where it was opened. */
const BACK = /^Back to (design|review)$/;
/** An edit begun in Design ends there, on the Cover section, with that cover in use. */
async function backInDesign(page, inUse) {
  await page.locator("[data-cover-editor]").waitFor({ state: "detached" });
  await page.locator('[data-builder-mode="design"]').waitFor();
  await page.getByRole("tab", { name: "Cover", exact: true, selected: true }).waitFor();
  await page.getByRole("radiogroup", { name: "Cover in use" }).getByRole("radio", { name: inUse, checked: true }).waitFor();
}
const ownShape = (element) => element.type === "shape" && !element.role;
const noLogo = { company: { ...sample.company, companyLogo: undefined } };
/** Holds something back until the check lets it go. */
function hold() {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  return { held, release };
}
/** What a group needs other than a policy without a cover of its own, in a wide window. */
const SETUP = {
  touch: () => ({ hasTouch: true, viewport: { width: 390, height: 844 } }),
  back: () => ({ fromList: true }),
  // A chosen cover keeps the automatic AI cover away while the editor is closed.
  linked: () => ({ policy: { ...noLogo, coverChosen: true } }),
  // `enter: false` leaves the builder as it opens; the group finds its own way to the editor.
  ai: () => ({ policy: noLogo, enter: false, aiCovers: true }),
  aiold: async () => ({ policy: { ...noLogo, aiCoverComposition: await oldAICover(), activeCoverVariant: "ai" }, enter: false }),
  // With a page border, which older covers print without, and a title whose lines no box width gives.
  older: async () => ({ policy: { ...noLogo, policyType: "labour-human-rights", aiCoverComposition: await oldAICover(), activeCoverVariant: "ai", templateBrandOverrides: { schemaVersion: 1, pageBorder: { enabled: true, widthPt: 2, insetMm: 10, scope: "all" } } } }),
  aidesign: () => ({ policy: noLogo, enter: false, aiCovers: true }),
  othertitle: async () => {
    const { policy, stored } = await storedAICover({ ...noLogo, policyType: "ethics" });
    const full = { ...sample, ...policy };
    const aiCoverComposition = { ...toAuthoredCover(full, applyCoverTextStyle(full, policy.aiCoverComposition, "poster")), generated: undefined, brand: undefined };
    return { policy: { ...policy, aiCoverComposition }, stored };
  },
  ailayouts: async () => {
    const { policy, stored } = await storedAICover(noLogo);
    const full = { ...sample, ...noLogo };
    const plain = toAuthoredCover(full, coverGallery(full).find(({ id }) => id === "swiss").build());
    const photo = Buffer.from((await fixtureArtwork()).split(",")[1], "base64");
    return {
      policy, theme: process.env.THEME ?? "light", stored: { ...stored, "artwork-2": photo, "photo-1": await fixturePhoto() },
      library: [
        { name: "Swiss saved", composition: plain },
        { name: "Photo saved", composition: { ...toAuthoredCover(full), background: { ...plain.background, assetId: "photo-1" } } },
        { name: "Another AI cover", composition: createAICoverComposition(full, "artwork-2", fallbackAICoverLayout()) },
      ],
    };
  },
  lettering: async () => {
    // Each check says how the endpoint answers next.
    const lettering = { next: () => ({ status: 500 }) };
    const { policy, stored } = await storedAICover(noLogo);
    return { policy, stored, lettering: (body) => lettering.next(body), tools: { lettering } };
  },
  looks: () => {
    const lettering = { next: () => ({ status: 500 }) };
    const theme = process.env.THEME ?? "light";
    return { policy: { ...noLogo, coverChosen: true }, theme, lettering: (body) => lettering.next(body), tools: { lettering, theme } };
  },
  thumbs: async () => {
    const cover = await oldAICover();
    // As wide as an old cover's own estimate allows, and wider than its box in the real font.
    const elements = cover.elements.map((element) => ({ ...element, fontFamily: "Libre Caslon Text" }));
    return { policy: { ...noLogo, aiCoverComposition: { ...cover, elements }, activeCoverVariant: "ai", coverChosen: true }, enter: false };
  },
  arriving: () => {
    const cover = hold();
    return { policy: noLogo, enter: false, aiCovers: true, gate: { cover: () => cover.held }, tools: { cover } };
  },
  unasked: () => ({ policy: noLogo, aiCovers: true }),
  elsewhere: async () => {
    const cover = hold();
    return { ...await storedAICover(noLogo), enter: false, aiCovers: true, gate: { cover: () => cover.held }, tools: { cover } };
  },
  asking: async () => {
    const cover = hold();
    const { policy, stored } = await storedAICover(noLogo);
    const made = policy.aiCoverComposition;
    return { policy: { ...policy, aiCoverComposition: withWords(made) }, stored, library: [{ name: "Cover A", composition: made }], enter: false, aiCovers: true, gate: { cover: () => cover.held }, tools: { cover } };
  },
  bare: async () => {
    const { policy, stored } = await storedAICover(noLogo);
    return { policy: { ...policy, aiCoverComposition: withWords(policy.aiCoverComposition), coverComposition: withWords(toAuthoredCover({ ...sample, ...noLogo })) }, stored };
  },
  failing: () => {
    const save = { status: undefined };
    return { policy: { ...noLogo, coverChosen: true }, gate: { save: () => save.status }, tools: { save } };
  },
  uploading: () => {
    const upload = { ...hold() };
    return { policy: { ...noLogo, coverChosen: true }, gate: { upload: () => upload.held }, tools: { upload } };
  },
  missing: () => {
    const cover = toAuthoredCover({ ...sample, ...noLogo });
    const image = { id: "lost", name: "Lost picture", type: "image", assetId: "gone-1", altText: "Harbor", x: 30, y: 180, width: 90, height: 60, zIndex: 60, rotation: 0, opacity: 1, visible: true, locked: false, fit: "cover", focalPoint: { x: 50, y: 50 } };
    return { policy: { ...noLogo, coverComposition: { ...cover, background: { ...cover.background, assetId: "gone-2" }, elements: [...cover.elements, image] }, activeCoverVariant: "manual", coverChosen: true } };
  },
  // A wide logo nothing has shown yet.
  widelogo: () => ({ policy: { company: { ...company, companyLogo: `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="60"><rect width="600" height="60" fill="#0F3D33"/></svg>').toString("base64")}` }, coverChosen: true } }),
  glyphs: () => ({ policy: { company, coverComposition: glyphCover(), activeCoverVariant: "manual", coverChosen: true } }),
};

/**
 * Everything a person changes on a cover, on one the AI made. `enter` opens it in the editor.
 * Saving gives every AI cover the same form, so what comes after it is split between the groups: `then` is "reload" or "leave".
 */
async function aiCover(tools, enter, then) {
  const { check, page, layer, box, click, edit, typeOver, saved, panel, handle, drag, centre } = tools;
  // A styled title may be two layers: all words but the last, and the last. The checks change the first.
  let titleIds = [];
  let firstWords = "";
  const pickTitle = async () => { await edit(titleIds[0]); await page.keyboard.press("Control+Enter"); };
  const settings = page.locator("[data-cover-inspector]");
  const editor = page.locator("[data-cover-editor]");
  const done = page.getByRole("button", { name: /Save & done/ });
  const shown = async (id) => (await layer(id).innerText()).replace(/\s+/g, " ").trim();
  const words = (policy) => JSON.stringify(policy.aiCoverComposition ?? {});
  const openDesign = async () => {
    await page.getByRole("button", { name: "Design", exact: true }).click();
    await page.getByRole("button", { name: /^Cover\b/ }).or(page.getByRole("tab", { name: /^Cover\b/ })).first().click();
    await page.getByRole("radiogroup", { name: "Cover in use" }).waitFor();
  };
  await check("the AI cover opens with its picture and linked text", async () => {
    await enter(tools);
    await page.locator("[data-cover-page] img.policy-custom-cover-background").waitFor();
    const { aiCoverComposition } = await saved((policy) => policy.aiCoverComposition, "there is no AI cover");
    titleIds = titleLayers(aiCoverComposition).map((element) => element.id);
    const parts = await Promise.all(titleIds.map(shown));
    firstWords = parts[0];
    assert.equal(parts.join(" ").toLowerCase(), "environmental policy");
  });
  await check("title, company, date and revision change", async () => {
    await edit(titleIds[0]);
    await typeOver("Water and land");
    await page.keyboard.press("Control+Enter");
    assert.match(await shown(titleIds[0]), /^water and land$/i);
    await page.keyboard.press("Escape");
    await click("ai-cover-companyName");
    await settings.getByLabel("Company name", { exact: true }).fill("Fjord Works");
    assert.equal(await shown("ai-cover-companyName"), "Fjord Works");
    await panel("Layers");
    const row = (name) => page.locator("[data-layer-row]").getByRole("button", { name, exact: true });
    await row("Revision number").click();
    await settings.getByLabel("Revision number", { exact: true }).fill("09");
    await row("Effective date").click();
    await settings.getByRole("button", { name: /^Effective date,?/ }).click();
    await page.getByRole("dialog", { name: "Choose a date" }).getByRole("button", { name: "28 January 2025", exact: true }).click();
    assert.equal(await shown("cover-revision"), "Revision no.: 09");
    assert.equal(await shown("cover-effective-date"), "Effective date: 28-01-2025");
  });
  await check("it moves, scales and changes color", async () => {
    await page.keyboard.press("Escape");
    await pickTitle();
    const before = await box(layer(titleIds[0]));
    await page.keyboard.press("Shift+ArrowDown");
    assert.ok((await box(layer(titleIds[0]))).y > before.y + 5);
    const from = await centre(handle("se"));
    await drag(from, { x: from.x - 40, y: from.y - 15 });
    assert.ok((await box(layer(titleIds[0]))).width < before.width - 15);
    await settings.getByRole("button", { name: /^Text color/ }).click();
    const field = page.getByRole("textbox", { name: "Text color hex value" });
    await field.fill("#AA3311");
    await field.press("Enter");
    await page.keyboard.press("Escape");
    assert.equal(await layer(titleIds[0]).evaluate((node) => getComputedStyle(node.firstElementChild).color), "rgb(170, 51, 17)");
  });
  await check("its picture is tinted and replaced", async () => {
    const canvas = await box(page.locator("[data-cover-canvas]"));
    await page.mouse.click(canvas.x + 12, canvas.y + 12);
    await settings.getByRole("button", { name: /^Tint:/ }).click();
    await page.getByRole("menuitemradio", { name: "Whole page" }).click();
    const picture = page.locator("[data-cover-page] img.policy-custom-cover-background");
    const source = await picture.getAttribute("src");
    await settings.locator('input[type="file"]').setInputFiles({ name: "hills.png", mimeType: "image/png", buffer: await fixturePhoto() });
    await page.waitForFunction((old) => document.querySelector("[data-cover-page] img.policy-custom-cover-background")?.getAttribute("src") !== old, source);
  });
  await check("saving keeps all of it, as the cover in use", async () => {
    await done.click();
    await editor.waitFor({ state: "detached" });
    const policy = await saved((value) => /Water and land/.test(words(value)) && value.coverChosen, "the AI cover was not stored");
    assert.equal(policy.activeCoverVariant, "ai");
    assert.equal(policy.aiCoverComposition.authored, true);
    assert.equal(policy.aiCoverComposition.background.overlay.from, "full");
    assert.ok(!policy.coverComposition, "it was stored as the user's own cover");
    assert.deepEqual([policy.company.name, policy.company.revNum, policy.company.effectiveDate], ["Fjord Works", "09", "2025-01-28"]);
  });
  if (then === "reload") {
    await check("it is the same after a reload, opened from Review & export", async () => {
      await page.waitForTimeout(300);
      await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.getByRole("group", { name: "Builder mode" }).waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: "Review & export", exact: true }).click();
      await page.getByText("This document uses the AI cover.").waitFor();
      await page.getByRole("button", { name: "Edit this cover" }).click();
      await editor.waitFor();
      assert.match(await shown(titleIds[0]), /^water and land$/i);
      assert.equal(await shown("ai-cover-companyName"), "Fjord Works");
    });
    await check("a title typed over before the reload can be linked again", async () => {
      await pickTitle();
      await settings.getByRole("button", { name: "Link again" }).click();
      assert.equal(await shown(titleIds[0]), firstWords);
    });
    await check("an edit begun in Review & export ends there", async () => {
      await page.getByRole("button", { name: "Back to review" }).waitFor();
      await done.click();
      await page.getByText("This document uses the AI cover.").waitFor();
      assert.equal(await page.locator('[data-builder-mode="review"]').count(), 1);
    });
    return;
  }
  await check("discarding goes back to the saved AI cover and policy", async () => {
    await enterCoverEditor(page);
    await click("ai-cover-companyName");
    await settings.getByLabel("Company name", { exact: true }).fill("Not this name");
    await saved((policy) => policy.company.name === "Not this name", "work in progress was not stored");
    await page.getByRole("button", { name: BACK }).click();
    await page.getByRole("button", { name: "Discard changes" }).click();
    await editor.waitFor({ state: "detached" });
    await saved((policy) => policy.company.name === "Fjord Works" && /Water and land/.test(words(policy)), "the saved cover did not come back");
  });
  await check("switching between the standard and the AI cover keeps both", async () => {
    await openDesign();
    await page.getByRole("radio", { name: "Standard" }).click();
    await saved((policy) => policy.activeCoverVariant === "manual" && /Water and land/.test(words(policy)), "the AI cover was lost");
    await page.getByRole("radio", { name: "AI cover" }).click();
    await saved((policy) => policy.activeCoverVariant === "ai", "the AI cover is not back in use");
    await page.getByRole("button", { name: "Edit this cover" }).click();
    await editor.waitFor();
    assert.match(await shown(titleIds[0]), /^water and land$/i);
  });
}

const GROUPS = {
  arriving: async ({ check, page, layer, click, saved, cover }) => {
    await check("an AI cover that arrives while the standard one is edited is kept", async () => {
      await page.getByRole("button", { name: "Design", exact: true }).click();
      await page.getByRole("button", { name: /^Cover\b/ }).or(page.getByRole("tab", { name: /^Cover\b/ })).first().click();
      await page.getByRole("button", { name: "Generate AI cover" }).click();
      await page.getByRole("button", { name: "Edit this cover" }).click();
      await page.locator("[data-cover-editor]").waitFor();
      await click(TITLE);
      await page.keyboard.press("ArrowDown");
      cover.release();
      await saved((policy) => policy.aiCoverComposition, "the AI cover did not arrive");
      await page.keyboard.press("ArrowDown");
      const at = (policy) => policy.coverComposition?.elements.find(({ id }) => id === TITLE)?.y;
      const first = at(await saved((policy) => policy.coverComposition, "the nudge was not stored"));
      await page.keyboard.press("Shift+ArrowDown");
      await saved((policy) => at(policy) > first + 4 && policy.aiCoverComposition, "a nudge wiped the AI cover");
    });
    await check("it is still there after Save & done, and after Discard", async () => {
      await page.getByRole("button", { name: /Save & done/ }).click();
      await backInDesign(page, "Your cover");
      const policy = await saved((value) => value.coverChosen && value.aiCoverComposition, "Save & done wiped the AI cover");
      assert.equal(policy.activeCoverVariant, "manual");
      await page.getByRole("button", { name: "Edit this cover" }).click();
      await layer(TITLE).waitFor();
      await click(TITLE);
      await page.keyboard.press("Shift+ArrowUp");
      await page.getByRole("button", { name: BACK }).click();
      await page.getByRole("button", { name: "Discard changes" }).click();
      await page.waitForTimeout(1300);
      const y = (value) => value.coverComposition?.elements.find(({ id }) => id === TITLE)?.y;
      const after = await saved((value) => value.aiCoverComposition && value.coverChosen, "Discard wiped the AI cover");
      assert.equal(y(after), y(policy));
    });
  },
  unasked: async ({ check, page, session }) => {
    await check("Design comes back over the step it was opened from", async () => {
      await page.getByRole("button", { name: BACK }).click();
      await backInDesign(page, "Standard");
      await page.getByRole("button", { name: "Write", exact: true }).click();
      const step = await page.locator("h1").innerText();
      assert.ok(!/review/i.test(step), step);
      await enterCoverEditor(page);
      await page.getByRole("button", { name: "Back to design" }).click();
      await backInDesign(page, "Standard");
      await page.getByRole("button", { name: "Write", exact: true }).click();
      assert.equal(await page.locator("h1").innerText(), step);
      await enterCoverEditor(page);
    });
    await check("opening and leaving the editor makes no AI cover", async () => {
      await page.getByRole("button", { name: BACK }).click();
      await backInDesign(page, "Standard");
      await page.getByRole("button", { name: "Edit this cover" }).click();
      await page.locator("[data-cover-editor]").waitFor();
      await page.getByRole("button", { name: BACK }).click();
      await page.waitForTimeout(1000);
      assert.deepEqual(session.requests.filter(({ path }) => path === "/api/policycraft/ai-cover"), []);
      assert.ok(!session.document.state.policy.aiCoverComposition);
    });
    await check("a reload in the editor opens the step Design was open over, and makes no AI cover", async () => {
      await page.getByRole("button", { name: "Write", exact: true }).click();
      const step = await page.locator("h1").innerText();
      await enterCoverEditor(page);
      await page.waitForTimeout(1500);
      assert.notEqual(session.document.state.step, "export", "the step borrowed for the editor was stored");
      await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.getByRole("group", { name: "Builder mode" }).waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      assert.equal(await page.locator("h1").innerText(), step);
      assert.deepEqual(session.requests.filter(({ path }) => path === "/api/policycraft/ai-cover"), []);
    });
  },
  elsewhere: async ({ check, page, session, cover }) => {
    await check("a cover that arrives in another policy waits in the library, and a message says so", async () => {
      const { created, document, templates } = session;
      const other = { ...document.state.policy, aiCoverComposition: createAICoverComposition({ ...sample, ...noLogo }, "artwork-of-B", fallbackAICoverLayout()) };
      created.set("second", { ...document, id: "second", title: "Policy B", state: { ...document.state, policy: other } });
      await openCoverSection(page);
      await page.getByRole("button", { name: "Generate another" }).click();
      await page.waitForTimeout(400);
      await page.evaluate(() => window.next.router.push("/builder?draft=second&orgId=11"));
      await page.waitForURL(/draft=second/);
      await page.getByRole("group", { name: "Builder mode" }).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(800);
      const before = templates.length;
      cover.release();
      await page.getByText(/^The new cover for “Environmental Policy.* is ready\. You left that policy/).waitFor({ timeout: 10_000 });
      await settleMotion(page);
      await page.screenshot({ path: "../.scratch/cover-editor/ai-templates/arrived-elsewhere.png" });
      assert.equal(templates.length, before + 1);
      assert.match(templates.at(-1).composition.background.assetId, /^asset-/);
      await page.waitForTimeout(1500);
      assert.equal(created.get("second").state.policy.aiCoverComposition.background.assetId, "artwork-of-B");
      assert.equal(document.state.policy.aiCoverComposition.background.assetId, STORED_ARTWORK);
    });
  },
  asking: async ({ check, page, saved, cover, session }) => {
    const original = page.getByRole("button", { name: "Use the original of Cover A again" });
    await check("a cover that arrives while a question is open stays, and the answer is about the card asked for", async () => {
      await openCoverSection(page);
      await original.waitFor();
      await page.getByRole("button", { name: "Generate another" }).click();
      await original.click();
      await page.getByRole("dialog").waitFor();
      cover.release();
      const { aiCoverComposition: made } = await saved((policy) => policy.editedAICovers?.length === 1, "the new cover did not arrive");
      await page.getByRole("button", { name: "Use the original", exact: true }).click();
      const policy = await saved((value) => !value.editedAICovers?.length, "the edited version is still kept");
      assert.equal(policy.aiCoverComposition.background.assetId, made.background.assetId);
      assert.ok(!hasWords(policy));
    });
    await check("deleting works the same way", async () => {
      await page.getByRole("button", { name: "Delete Cover A" }).click();
      await page.getByRole("button", { name: "Delete cover", exact: true }).click();
      await page.getByRole("button", { name: "Delete Cover A" }).waitFor({ state: "detached" });
      assert.ok(!session.templates.some(({ name }) => name === "Cover A"));
      assert.ok(session.document.state.policy.aiCoverComposition);
    });
  },
  bare: async ({ check, page, panel, saved, session }) => {
    await check("an AI cover without its picture never touches the user's own cover", async () => {
      const own = session.document.state.policy.coverComposition;
      await page.getByRole("button", { name: "Remove background image" }).click();
      await panel("Designs");
      const card = page.getByRole("button", { name: "Use Template default" });
      await card.click();
      await page.locator('button[aria-label="Use Template default"][aria-pressed="true"]').waitFor();
      await page.getByText("1 layer you added was removed.").waitFor();
      await page.getByRole("button", { name: /Save & done/ }).click();
      await backInDesign(page, "AI cover");
      const policy = await saved(({ aiCoverComposition }) => aiCoverComposition && !hasWords(aiCoverComposition), "the template's cover was not stored");
      assert.equal(policy.activeCoverVariant, "ai");
      assert.deepEqual(normalizeCoverComposition(policy.coverComposition), normalizeCoverComposition(own));
    });
  },
  added: async ({ check, page, panel, ids }) => {
    const said = page.getByText("2 layers you added were removed.");
    const designs = page.locator('[data-cover-panel="designs"]');
    await check("a design that takes the user's layers says so, and Undo brings them back", async () => {
      await panel("Add");
      for (const name of ["Rectangle", "Ellipse"]) await page.locator('[data-cover-panel="add"]').getByRole("button", { name, exact: true }).click();
      const before = await ids();
      await panel("Designs");
      const card = designs.getByRole("list").first().getByRole("button").first();
      await page.waitForFunction((node) => !node.disabled, await card.elementHandle(), { timeout: 30_000 });
      await card.click();
      await said.waitFor();
      await settleMotion(page);
      await page.screenshot({ path: `../.scratch/cover-editor/ai-templates/removed-${COVER ?? "standard"}.png` });
      await page.locator("[data-cover-editor]").getByRole("button", { name: "Undo", exact: true }).last().click();
      await said.waitFor({ state: "detached" });
      assert.deepEqual(await ids(), before);
    });
    await check("without such layers it says nothing, and the button goes with the next step", async () => {
      await designs.getByRole("list").first().getByRole("button").nth(1).click();
      await said.waitFor();
      await designs.getByRole("list").first().getByRole("button").nth(2).click();
      await said.waitFor({ state: "detached" });
      await page.waitForTimeout(300);
      assert.equal(await page.getByText(/you added/).count(), 0);
    });
  },
  failing: async ({ check, page, click, save }) => {
    const bar = page.locator("[data-cover-toolbar]").getByRole("status");
    const header = (text) => page.getByRole("status").filter({ hasText: new RegExp(`^${text}$`) }).first();
    /** Everything the editor's bar says from now on. */
    const listen = () => bar.evaluate((node) => { window.said = [node.textContent]; new MutationObserver(() => window.said.push(node.textContent)).observe(node, { subtree: true, childList: true, characterData: true }); });
    await check("Ctrl S says Saved only when it is stored", async () => {
      await click(TITLE);
      save.status = 500;
      await listen();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Control+s");
      await page.waitForFunction(() => window.said.at(-1) === "Not saved");
      await header("Offline").waitFor();
      assert.ok(!(await page.evaluate(() => window.said)).includes("Saved"), "it said Saved");
      assert.equal(await bar.textContent(), "Not saved");
      save.status = undefined;
      await page.keyboard.press("Control+s");
      await page.waitForFunction(() => window.said.at(-1) === "Saved");
      await header("Saved").waitFor();
    });
    await check("a change in another window is a conflict, not Saved", async () => {
      save.status = 409;
      await page.evaluate(() => { window.said = []; });
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Control+s");
      await page.waitForFunction(() => window.said.at(-1) === "Not saved");
      await header("Conflict").waitFor();
      assert.ok(!(await page.evaluate(() => window.said)).includes("Saved"), "it said Saved");
      save.status = undefined;
    });
  },
  reach: async ({ check, page, layer, panel, selection, click }) => {
    const settings = page.locator("[data-cover-inspector]");
    const title = () => settings.getByRole("heading", { level: 2 }).innerText();
    await check("Tab goes from the layer list to that layer's settings, for every layer", async () => {
      await panel("Layers");
      const rows = page.locator("[data-layer-row] > button:first-child");
      const names = (await rows.allInnerTexts()).map((name) => name.trim());
      assert.ok(names.length > 3);
      for (const [index, name] of names.entries()) {
        await rows.nth(index).focus();
        await page.keyboard.press("Enter");
        const inSettings = () => page.evaluate(() => Boolean(document.activeElement?.closest("[data-cover-inspector]")));
        for (let tabs = 0; tabs < 60 && !await inSettings(); tabs += 1) await page.keyboard.press("Tab");
        assert.ok(await inSettings(), `${name}: the settings were not reached`);
        assert.equal(await title(), name);
      }
    });
    await check("N goes through the layers on the page and round again", async () => {
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Escape");
      const seen = [];
      for (let step = 0; step < 12; step += 1) { await page.keyboard.press("n"); seen.push(await title()); }
      assert.ok(new Set(seen).size > 2, seen.join());
      assert.equal(seen.indexOf(seen[0], 1) > 0, true, "it did not come round");
      await page.keyboard.press("Shift+N");
      assert.equal(await title(), seen.at(-2));
    });
    await check("after Delete on the bar at the layer, the keyboard is on the page", async () => {
      await page.keyboard.press("Escape");
      await click(TITLE);
      await page.getByRole("toolbar", { name: "Selected layer" }).getByRole("button", { name: "Delete" }).click();
      await layer(TITLE).waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-cover-canvas")), true);
      await page.keyboard.press("Control+z");
      await layer(TITLE).waitFor();
      assert.equal(await selection.count() <= 1, true);
    });
  },
  uploading: async ({ check, page, panel, saved, upload, ensureEditor }) => {
    const editor = page.locator("[data-cover-editor]");
    const send = async () => {
      await panel("Uploads");
      await page.locator('[data-cover-panel="uploads"] input[type="file"]').setInputFiles({ name: "hills.png", mimeType: "image/png", buffer: await fixturePhoto() });
      await page.getByText("Uploading hills.png").waitFor();
    };
    const pictures = (policy) => policy.coverComposition?.elements.filter(({ type }) => type === "image").length ?? 0;
    await check("Save & done waits for an upload and says so", async () => {
      await send();
      await page.getByRole("button", { name: /Save & done/ }).click();
      await page.getByRole("button", { name: "Finishing upload…" }).waitFor();
      await page.waitForTimeout(300);
      assert.equal(await editor.count(), 1, "it closed without the picture");
      upload.release();
      await editor.waitFor({ state: "detached" });
      await saved((policy) => pictures(policy) === 1 && policy.coverChosen, "the picture is missing");
    });
    await check("Back during an upload asks, and Discard leaves without the picture", async () => {
      await ensureEditor();
      Object.assign(upload, hold());
      await send();
      await page.getByRole("button", { name: BACK }).click();
      await page.getByText("A picture is still uploading.").waitFor();
      await page.getByRole("button", { name: "Discard changes" }).click();
      await editor.waitFor({ state: "detached" });
      upload.release();
      await page.waitForTimeout(1300);
      await saved((policy) => pictures(policy) === 1, "a discarded picture was stored");
    });
    await check("a photo too heavy for the host goes as a smaller copy of itself", async () => {
      await ensureEditor();
      await panel("Uploads");
      // Noise does not compress, like a very detailed photo.
      const buffer = await sharp(randomBytes(1700 * 1700 * 3), { raw: { width: 1700, height: 1700, channels: 3 } }).png().toBuffer();
      assert.ok(buffer.length > 8_000_000 && buffer.length < 10 * 1024 * 1024, `${buffer.length} bytes is not a useful test`);
      const [request] = await Promise.all([
        page.waitForRequest((sent) => sent.method() === "POST" && sent.url().includes("/cover-assets"), { timeout: 20_000 }),
        page.locator('[data-cover-panel="uploads"] input[type="file"]').setInputFiles({ name: "forest.png", mimeType: "image/png", buffer }),
      ]);
      const sent = request.postDataBuffer();
      assert.ok(sent.length < 4_500_000, `${sent.length} bytes were sent`);
      const copy = await sharp(sent.subarray(sent.indexOf("\r\n\r\n") + 4)).metadata();
      assert.equal(copy.width, copy.height);
      assert.ok(copy.width >= 1600, `${copy.width} px wide`);
      await page.getByText("Uploading forest.png").waitFor({ state: "detached" });
      await saved((policy) => pictures(policy) === 2, "the photo is not on the page");
    });
  },
  clipboard: async ({ check, page, layer, ids, box, click }) => {
    const menu = async (name) => {
      const at = await box(layer(TITLE));
      await page.mouse.click(at.x + 20, at.y + 12, { button: "right" });
      await page.getByRole("menuitem", { name }).click();
      await page.getByRole("menu").waitFor({ state: "detached" });
    };
    const settled = () => page.waitForTimeout(150);
    const words = async (known) => { const added = (await ids()).filter((id) => !known.includes(id)); assert.equal(added.length, 1, `${added.length} layers were added`); return (await layer(added[0]).innerText()).replace(/\s+/g, " ").trim(); };
    let title;
    await check("the menu's Copy is what Ctrl V pastes", async () => {
      title = (await layer(TITLE).innerText()).replace(/\s+/g, " ").trim();
      await page.evaluate(() => navigator.clipboard.writeText("Older words"));
      await click(TITLE);
      const before = await ids();
      await menu(/^Copy/);
      await page.keyboard.press("Control+v");
      await settled();
      assert.equal(await words(before), title);
      await page.keyboard.press("Control+z");
    });
    await check("the menu's Paste follows Ctrl C, and what was copied elsewhere after it", async () => {
      await click(TITLE);
      await page.keyboard.press("Control+c");
      let before = await ids();
      await menu(/^Paste/);
      await settled();
      assert.equal(await words(before), title);
      await page.keyboard.press("Control+z");
      // Copying in another window means leaving this one.
      await page.evaluate(async () => { window.dispatchEvent(new Event("blur")); await navigator.clipboard.writeText("Newer words"); });
      before = await ids();
      await menu(/^Paste/);
      await settled();
      assert.equal(await words(before), "Newer words");
      await page.keyboard.press("Control+z");
      before = await ids();
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Control+v");
      await settled();
      assert.equal(await words(before), "Newer words");
      await page.keyboard.press("Control+z");
    });
    await check("the menu's Cut can be pasted with Ctrl V", async () => {
      await click(TITLE);
      await menu(/^Cut/);
      await layer(TITLE).waitFor({ state: "detached" });
      const before = await ids();
      await page.keyboard.press("Control+v");
      await settled();
      assert.equal(await words(before), title);
    });
  },
  missing: async ({ check, page, layer, click, saved, session }) => {
    const settings = page.locator("[data-cover-inspector]");
    const lost = layer("lost");
    await check("a picture that is gone shows a calm note on the page and in the settings", async () => {
      await lost.getByText("This picture is no longer available").waitFor();
      await page.getByText("The background picture is no longer available").waitFor();
      assert.equal(await page.locator("[data-cover-page] img").count(), 0, "a broken image is left");
      await settings.getByText(/^This picture is no longer available\. Replace it/).waitFor();
      await click("lost");
      await settings.getByText("This picture is no longer available. Replace it, or delete this layer.").waitFor();
      await page.getByRole("button", { name: "Preview", exact: true }).click();
      assert.equal(await page.getByText(/no longer available/).count(), 0, "the note is part of the preview");
      await page.getByRole("button", { name: "Back to editing" }).first().click();
    });
    await check("both can be replaced", async () => {
      const file = { name: "hills.png", mimeType: "image/png", buffer: await fixturePhoto() };
      await click("lost");
      await settings.locator('input[type="file"]').setInputFiles(file);
      await lost.locator("img").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Escape");
      await settings.locator('input[type="file"]').setInputFiles(file);
      await page.locator("[data-cover-page] img.policy-custom-cover-background").waitFor();
      assert.equal(await page.getByText(/no longer available/).count(), 0);
      await saved((policy) => !JSON.stringify(policy.coverComposition).includes("gone-"), "the old pictures are still stored");
    });
    await check("a picture dropped on the settings is placed on the page", async () => {
      const before = await page.locator("[data-cover-page] [data-cover-layer] img").count();
      const data = await page.evaluateHandle((bytes) => { const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(bytes)], "dropped.png", { type: "image/png" })); return transfer; }, [...await fixturePhoto()]);
      await settings.dispatchEvent("dragenter", { dataTransfer: data });
      await page.getByText("Drop images to place them on the page").waitFor();
      await settings.dispatchEvent("dragover", { dataTransfer: data });
      await settings.dispatchEvent("drop", { dataTransfer: data });
      await page.waitForFunction((count) => document.querySelectorAll("[data-cover-page] [data-cover-layer] img").length === count + 1, before);
      assert.equal(await page.getByText(/select a \.docx/).count(), 0);
      assert.equal(await page.getByText(/Drop images|Drop a policy/).count(), 0);
      assert.ok(session.assets.size > 0);
    });
  },
  pointer: async ({ check, page, layer, selection, box, centre, click, drag, handle }) => {
    await check("a click selects, Escape lets go", async () => {
      await click(TITLE);
      await selection.waitFor();
      const frame = await box(selection);
      const title = await box(layer(TITLE));
      near(frame.x, title.x, 2, "frame");
      await page.keyboard.press("Escape");
      assert.equal(await selection.count(), 0);
    });
    await check("dragging snaps to the page centre and shows the line", async () => {
      await click(TITLE);
      const pageBox = await box(page.locator("[data-cover-page]"));
      const title = await box(layer(TITLE));
      const by = pageBox.x + pageBox.width / 2 - title.x - title.width / 2;
      const from = { x: title.x + 20, y: title.y + 12 };
      let guides = 0;
      await drag(from, { x: from.x + by + 4, y: from.y + 150 }, { during: async () => { guides = await page.locator('[data-cover-guide="x"]').count(); } });
      const moved = await box(layer(TITLE));
      near(moved.x + moved.width / 2, pageBox.x + pageBox.width / 2, 0.75, "centre");
      assert.ok(guides > 0, "no guide was shown");
      assert.equal(await page.locator("[data-cover-guide]").count(), 0, "guides stay behind");
      await page.keyboard.press("Control+z");
    });
    await check("a corner of the title scales its type and keeps the line breaks", async () => {
      await click(TITLE);
      const before = await box(layer(TITLE));
      const lines = await layer(TITLE).innerText();
      const size = await page.getByRole("textbox", { name: /Font size/ }).or(page.getByRole("spinbutton", { name: /Font size/ })).first().inputValue();
      const from = await centre(handle("se"));
      await drag(from, { x: from.x - 60, y: from.y - 20 });
      const after = await box(layer(TITLE));
      assert.ok(after.width < before.width - 20);
      near(after.x, before.x, 1, "left edge");
      near(after.y, before.y, 1, "top edge");
      assert.equal(await layer(TITLE).innerText(), lines);
      assert.ok(Number(await page.getByRole("textbox", { name: /Font size/ }).or(page.getByRole("spinbutton", { name: /Font size/ })).first().inputValue()) < Number(size));
      await page.keyboard.press("Control+z");
      near((await box(layer(TITLE))).width, before.width, 1, "undo");
    });
    await check("the rotate handle turns, Shift holds steps of 15", async () => {
      await click(TITLE);
      const middle = await centre(layer(TITLE));
      await drag(await centre(handle("rotate")), { x: middle.x - 120, y: middle.y + 8 }, { keys: ["Shift"] });
      const angle = await layer(TITLE).evaluate((node) => Number(/rotate\(([-\d.]+)deg\)/.exec(node.style.transform)?.[1]));
      assert.ok(angle !== 0 && angle % 15 === 0, `turned to ${angle}`);
      await page.keyboard.press("Control+z");
    });
    await check("Escape during a drag puts the layer back", async () => {
      const before = await box(layer(TITLE));
      await drag({ x: before.x + 20, y: before.y + 12 }, { x: before.x + 90, y: before.y + 90 }, { during: () => page.keyboard.press("Escape") });
      near((await box(layer(TITLE))).x, before.x, 0.5, "position");
    });
  },

  arrange: async ({ check, page, layer, selection, box, click, drag, ids, pixels, panel }) => {
    await check("groups say what they are, in the list and in the settings", async () => {
      await panel("Layers");
      await page.locator("[data-layer-row]").getByRole("button", { name: "Document details", exact: true }).click();
      await page.locator("[data-cover-inspector]").getByRole("heading", { name: "Document details" }).waitFor();
    });
    await check("a drawn selection picks up layers, which group and ungroup", async () => {
      await page.keyboard.press("Escape");
      const pageBox = await box(page.locator("[data-cover-page]"));
      await drag({ x: pageBox.x + 6, y: pageBox.y + 6 }, { x: pageBox.x + pageBox.width - 8, y: pageBox.y + pageBox.height / 2 });
      await page.getByText(/^\d layers/).first().waitFor();
      await page.keyboard.press("Control+g");
      await page.keyboard.press("Escape");
      await click(TITLE);
      const grouped = await box(selection);
      assert.ok(grouped.height > (await box(layer(TITLE))).height + 20, "the group is not selected as one");
      await page.keyboard.press("Control+Shift+g");
      await page.keyboard.press("Escape");
      await click(TITLE);
      assert.ok((await box(selection)).height < grouped.height);
    });
    await check("copy, paste, duplicate and Alt drag make copies", async () => {
      const count = (await ids()).length;
      await page.keyboard.press("Control+c");
      await page.keyboard.press("Control+v");
      assert.equal((await ids()).length, count + 1);
      await page.keyboard.press("Control+d");
      assert.equal((await ids()).length, count + 2);
      const from = await box(selection);
      await drag({ x: from.x + 20, y: from.y + 12 }, { x: from.x + 60, y: from.y + 160 }, { keys: ["Alt"] });
      assert.equal((await ids()).length, count + 3);
      for (let step = 0; step < 3; step += 1) await page.keyboard.press("Control+z");
      assert.equal((await ids()).length, count);
    });
    await check("arrows move by 1 mm, Shift by 5, as one step", async () => {
      await click(TITLE);
      const before = await box(layer(TITLE));
      const scale = await pixels();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Shift+ArrowRight");
      near((await box(layer(TITLE))).x - before.x, 6 * scale, 0.6, "distance");
      await page.keyboard.press("Control+z");
      near((await box(layer(TITLE))).x, before.x, 0.5, "undo");
    });
    await check("the right mouse button opens a menu for the layer", async () => {
      await click(TITLE, { button: "right" });
      const menu = page.getByRole("menu");
      await menu.waitFor();
      const count = (await ids()).length;
      await menu.getByRole("menuitem", { name: /^Duplicate/ }).click();
      assert.equal((await ids()).length, count + 1);
      await page.keyboard.press("Control+z");
    });
  },

  text: async ({ check, page, layer, box, click, ids }) => {
    const editing = page.locator("[data-inline-text] textarea, textarea[data-inline-text]");
    const open = async () => { const at = await box(layer(TITLE)); await page.mouse.dblclick(at.x + 20, at.y + 12); await editing.waitFor(); };
    await check("a double click edits in place without moving the lines", async () => {
      await click(TITLE);
      const lines = (await layer(TITLE).innerText()).trim().split(/\n+/);
      const before = await box(layer(TITLE));
      await page.keyboard.press("Escape");
      await open();
      assert.deepEqual((await editing.inputValue()).split("\n").map((line) => line.trim()), lines.map((line) => line.trim()));
      const during = await box(layer(TITLE));
      near(during.height, before.height, 1, "height");
      await page.keyboard.press("Escape");
    });
    await check("typing keeps shortcuts quiet and is one undo step", async () => {
      const count = (await ids()).length;
      await open();
      await page.keyboard.press("Control+a");
      await page.keyboard.type("Water and land report");
      assert.equal((await ids()).length, count, "a letter added a layer");
      const canvas = await box(page.locator("[data-cover-canvas]"));
      await page.mouse.click(canvas.x + 12, canvas.y + 12);
      await editing.waitFor({ state: "detached" });
      assert.match((await layer(TITLE).innerText()).replace(/\s+/g, " "), /Water and land report/);
      await page.keyboard.press("Control+z");
      assert.match((await layer(TITLE).innerText()).replace(/\s+/g, " "), /Environmental Policy/);
      await page.keyboard.press("Control+Shift+z");
      assert.match((await layer(TITLE).innerText()).replace(/\s+/g, " "), /Water and land report/);
      await page.keyboard.press("Control+z");
    });
    await check("Escape cancels typing", async () => {
      await open();
      await page.keyboard.press("Control+a");
      await page.keyboard.type("Nothing of this stays");
      await page.keyboard.press("Escape");
      assert.match((await layer(TITLE).innerText()).replace(/\s+/g, " "), /Environmental Policy/);
    });
    await check("capitals and underline survive editing", async () => {
      await click(TITLE);
      await page.getByRole("button", { name: "All capitals" }).click();
      await page.getByRole("button", { name: /^Underline/ }).click();
      assert.match(await layer(TITLE).innerText(), /ENVIRONMENTAL/);
      await open();
      await page.keyboard.press("End");
      await page.keyboard.type("x");
      await page.keyboard.press("Escape");
      assert.match((await layer(TITLE).innerText()).replace(/\s+/g, " "), /ENVIRONMENTAL POLICY$/);
      await page.keyboard.press("Control+z");
      await page.keyboard.press("Control+z");
    });
    await check("T adds text ready to type, and plain text pastes as a layer", async () => {
      await page.keyboard.press("Escape");
      const count = (await ids()).length;
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("t");
      await editing.waitFor();
      await page.keyboard.type("A new line");
      const canvas = await box(page.locator("[data-cover-canvas]"));
      await page.mouse.click(canvas.x + 12, canvas.y + 12);
      assert.equal((await ids()).length, count + 1);
      await page.evaluate(() => navigator.clipboard.writeText("Pasted words"));
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Control+v");
      await page.waitForFunction(() => /Pasted words/.test(document.querySelector("[data-cover-page]").textContent));
    });
    await check("lines between settings reach both edges", async () => {
      await click(TITLE);
      const { gaps, count, scrolls } = await page.locator("[data-cover-inspector]").evaluate((panel) => {
        const area = panel.querySelector("[data-studio-scroll]");
        const edge = panel.getBoundingClientRect();
        const lines = [...area.querySelectorAll("section")].map((node) => node.getBoundingClientRect());
        return { count: lines.length, scrolls: area.scrollHeight > area.clientHeight, gaps: lines.filter((line) => line.right < edge.right - 0.5 || line.left > edge.left + 1.5).length };
      });
      assert.ok(count > 2 && scrolls);
      assert.equal(gaps, 0);
    });
    await check("nothing runs out of the tablet panel", async () => {
      await page.setViewportSize({ width: 1024, height: 768 });
      try {
        await page.getByRole("navigation", { name: "Cover tools" }).getByRole("button", { name: "Edit", exact: true }).click();
        const outside = await page.locator("[data-cover-panel]").evaluate((panel) => {
          const { right } = panel.getBoundingClientRect();
          return [...panel.querySelectorAll("button, input, textarea")].filter((node) => node.getBoundingClientRect().right > right - 8).map((node) => node.getAttribute("aria-label") || node.textContent);
        });
        assert.deepEqual(outside.filter((name) => !/^Close/.test(name)), []);
        const cut = await page.locator("[data-cover-panel] [role=radio] span").evaluateAll((nodes) => nodes.filter((node) => node.textContent && node.scrollWidth > node.closest("[role=radio]").clientWidth).map((node) => node.textContent));
        assert.deepEqual(cut, [], "words in a choice are cut off");
      } finally {
        await page.setViewportSize({ width: 1440, height: 900 });
      }
    });
    await check("the font menu searches and applies with the keyboard", async () => {
      await click(TITLE);
      await page.getByRole("button", { name: /^Font/ }).first().click();
      await page.keyboard.type("georgia");
      await page.keyboard.press("Enter");
      const family = await layer(TITLE).evaluate((node) => getComputedStyle(node.firstElementChild).fontFamily);
      assert.match(family, /Georgia/i);
      assert.equal((await ids()).filter(Boolean).length > 0, true);
    });
  },

  library: async ({ check, page, layer, box, ids, panel, session, click, drag }) => {
    await check("a design replaces the cover in one step", async () => {
      const before = await ids();
      await panel("Designs");
      await page.getByRole("button", { name: "Use Big type" }).click();
      assert.notDeepEqual(await ids(), before);
      await page.keyboard.press("Control+z");
      assert.deepEqual(await ids(), before);
    });
    await check("an upload is stored and lands on the page", async () => {
      await panel("Uploads");
      const photo = await fixturePhoto();
      const count = (await ids()).length;
      const stored = session.assets.size;
      await page.locator('[data-cover-panel="uploads"] input[type="file"]').setInputFiles({ name: "hills.png", mimeType: "image/png", buffer: photo });
      await page.waitForFunction((wanted) => document.querySelectorAll("[data-cover-page] [data-cover-layer]").length === wanted, count + 1);
      assert.ok(session.assets.size === stored + 1, "the picture was not stored");
      // An AI cover's own picture is listed with the uploads.
      assert.equal(await page.locator("[data-cover-panel] img").count(), COVER ? 2 : 1);
    });
    await check("a file that is not a picture is explained", async () => {
      await page.locator('[data-cover-panel="uploads"] input[type="file"]').setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("no") });
      await page.locator("[data-cover-editor] [role=alert]").waitFor();
      await page.getByRole("button", { name: "Dismiss" }).click();
    });
    await check("a picture from the clipboard is placed", async () => {
      const count = (await ids()).length;
      await page.evaluate(async (data) => {
        const blob = await (await fetch(data)).blob();
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      }, await fixtureLogo());
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Control+v");
      await page.waitForFunction((wanted) => document.querySelectorAll("[data-cover-page] [data-cover-layer]").length === wanted, count + 1);
      await page.keyboard.press("Control+z");
    });
    await check("dragging a row in the list changes the stack", async () => {
      await panel("Layers");
      const rows = page.locator("[data-layer-row]");
      const names = () => rows.allInnerTexts();
      const before = await names();
      const first = await box(rows.first());
      const last = await box(rows.last());
      await drag({ x: first.x + 60, y: first.y + first.height / 2 }, { x: first.x + 60, y: last.y + last.height - 3 });
      const after = await names();
      assert.equal(after.at(-1), before[0]);
      await page.keyboard.press("Control+z");
      assert.deepEqual(await names(), before);
    });
    await check("hiding and locking from the list works on the page", async () => {
      const row = page.locator("[data-layer-row]", { hasText: "Policy title" });
      await row.hover();
      await row.getByRole("button", { name: "Lock Policy title" }).click();
      const title = await box(layer(TITLE));
      await page.keyboard.press("Escape");
      await drag({ x: title.x + 20, y: title.y + 12 }, { x: title.x + 80, y: title.y + 60 });
      near((await box(layer(TITLE))).x, title.x, 0.5, "a locked layer moved");
      await row.hover();
      await row.getByRole("button", { name: "Unlock Policy title" }).click();
      await row.getByRole("button", { name: "Hide Policy title" }).click();
      assert.equal((await ids()).includes(TITLE) && await layer(TITLE).isVisible(), false);
      await row.getByRole("button", { name: "Show Policy title" }).click();
      await click(TITLE);
    });
  },

  touch: async ({ check, page, layer, box, selection, panel }) => {
    const pointer = await page.context().newCDPSession(page);
    const touch = (type, points) => pointer.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    await check("a tap selects and a finger drags the layer", async () => {
      const before = await box(layer(TITLE));
      await page.touchscreen.tap(before.x + 20, before.y + 12);
      await selection.waitFor();
      await touch("touchStart", [[before.x + 20, before.y + 12]]);
      for (let step = 1; step <= 8; step += 1) await touch("touchMove", [[before.x + 20, before.y + 12 + step * 10]]);
      await touch("touchEnd", []);
      assert.ok((await box(layer(TITLE))).y > before.y + 50);
    });
    await check("two fingers zoom the page", async () => {
      const before = (await box(page.locator("[data-cover-page]"))).width;
      await touch("touchStart", [[150, 640], [230, 640]]);
      for (let step = 1; step <= 6; step += 1) await touch("touchMove", [[150 - step * 8, 640], [230 + step * 8, 640]]);
      await touch("touchEnd", []);
      assert.ok((await box(page.locator("[data-cover-page]"))).width > before * 1.5);
    });
    await check("controls are at least 40 px high", async () => {
      await panel("Edit");
      const small = await page.locator("[data-cover-editor] button:visible").evaluateAll((nodes) => nodes.filter((node) => {
        // Switches look smaller than the area that answers to a finger.
        if (node.getAttribute("role") === "switch") return parseFloat(getComputedStyle(node, "::after").height) < 39.5;
        return node.getBoundingClientRect().height < 39.5;
      }).map((node) => `${node.getAttribute("aria-label") || node.textContent} ${Math.round(node.getBoundingClientRect().height)}`));
      assert.ok(!small.length, small.join(", "));
    });
  },

  saving: async ({ check, page, layer, box, click, ids, saved, panel, ensureEditor, session }) => {
    const done = page.getByRole("button", { name: /Save & done/ });
    const editor = page.locator("[data-cover-editor]");
    await check("discarding leaves no custom cover behind", async () => {
      const form = (policy) => JSON.stringify(own(policy) && normalizeCoverComposition(own(policy)));
      const before = form(session.document.state.policy);
      await panel("Add");
      await page.locator("[data-cover-panel]").getByRole("button", { name: /ellipse/i }).click();
      await saved((policy) => form(policy) !== before && own(policy).elements.length, "work in progress was not stored");
      await page.getByRole("button", { name: BACK }).click();
      await page.getByRole("button", { name: "Discard changes" }).click();
      await editor.waitFor({ state: "detached" });
      const policy = await saved((value) => form(value) === before, "a cover stayed behind");
      assert.equal(Boolean(policy.coverChosen), Boolean(COVER));
    });
    await check("save and done makes the cover the one in use", async () => {
      await enterCoverEditor(page);
      await click(TITLE);
      await page.keyboard.press("Shift+ArrowDown");
      await done.click();
      await editor.waitFor({ state: "detached" });
      const policy = await saved((value) => value.coverChosen && own(value).authored, "the cover was not chosen");
      assert.equal(policy.activeCoverVariant, COVER ? "ai" : "manual");
      if (COVER) assert.ok(!policy.coverComposition, "it was stored as the user's own cover");
    });
    await check("work is stored without pressing save", async () => {
      await enterCoverEditor(page);
      const count = (await ids()).length;
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("r");
      await saved((value) => own(value).elements.length === count + 1, "the new layer was not stored");
    });
    await check("reopening shows the cover as it was left", async () => {
      await ensureEditor();
      const before = await box(layer(TITLE));
      await done.click();
      await editor.waitFor({ state: "detached" });
      await enterCoverEditor(page);
      await settleMotion(page);
      const after = await box(layer(TITLE));
      near(after.y, before.y, 1, "title");
      near(after.height, before.height, 1, "title height");
    });
    if (COVER) await check("the template's layout leaves it an AI cover with its picture", async () => {
      await ensureEditor();
      await panel("Designs");
      await page.locator('button[aria-label="Use Template layout"]:not([disabled])').click({ timeout: 20_000 });
      await done.click();
      await editor.waitFor({ state: "detached" });
      await saved((value) => !value.coverComposition && value.activeCoverVariant === "ai" && own(value).background.assetId === STORED_ARTWORK && value.coverChosen, "the AI cover is gone");
    });
    else await check("the template default takes the custom cover away", async () => {
      await ensureEditor();
      await panel("Designs");
      await page.getByRole("button", { name: "Use Template default" }).click();
      await done.click();
      await saved((value) => !value.coverComposition && value.coverChosen, "the custom cover is still there");
    });
  },

  typing: async ({ check, page, layer, edit, typeOver, saved, ensureEditor }) => {
    const field = page.locator("[data-inline-text]");
    const has = (words) => (policy) => JSON.stringify(own(policy) ?? {}).includes(words);
    const shown = async () => (await layer(TITLE).innerText()).replace(/\s+/g, " ").trim();
    await check("Escape after a pause puts the old text back in the stored cover", async () => {
      await edit();
      await typeOver("Stored for a moment");
      await saved(has("Stored for a moment"), "typing was not stored along the way");
      assert.equal(await field.count(), 1, "storing ended the edit");
      await page.keyboard.press("Escape");
      await saved((policy) => !has("Stored for a moment")(policy), "the cancelled words are still stored");
      assert.equal(await shown(), "Environmental Policy");
    });
    await check("typing that was stored along the way is still one undo step", async () => {
      await ensureEditor();
      await edit();
      await typeOver("First words");
      await saved(has("First words"), "typing was not stored along the way");
      await page.keyboard.type(" and more");
      await page.keyboard.press("Control+Enter");
      assert.equal(await shown(), "First words and more");
      await page.keyboard.press("Control+z");
      assert.equal(await shown(), "Environmental Policy");
      await saved((policy) => !has("First words")(policy), "undo was not stored");
    });
  },

  reload: async ({ check, page, layer, edit, typeOver, saved, ensureEditor, session }) => {
    const field = page.locator("[data-inline-text]");
    const has = (words) => (policy) => JSON.stringify(own(policy) ?? {}).includes(words);
    const shown = async () => (await layer(TITLE).innerText()).replace(/\s+/g, " ").trim();
    const builderReady = () => page.getByRole("group", { name: "Builder mode" }).waitFor({ timeout: 30_000 });
    await check("the app refreshing the page while someone types is not noticed", async () => {
      await ensureEditor();
      await edit();
      await page.keyboard.press("Control+a");
      const before = session.errors.length;
      const refresh = setInterval(() => void page.evaluate(() => window.next.router.refresh()).catch(() => undefined), 150);
      await page.keyboard.type("Typed while the page refreshes", { delay: 60 });
      clearInterval(refresh);
      await saved(has("Typed while the page refreshes"), "the words were not stored");
      assert.equal(await field.count(), 1, "the refresh ended the edit");
      assert.deepEqual(session.errors.slice(before), []);
      await page.keyboard.press("Escape");
    });
    await check("reloading in the middle of typing keeps the words", async () => {
      await ensureEditor();
      await edit();
      await typeOver("Half a sentence");
      await saved(has("Half a sentence"), "the words were not stored while typing");
      assert.equal(await field.count(), 1, "storing ended the edit");
      const accept = (dialog) => void dialog.accept();
      page.on("dialog", accept);
      await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
      page.off("dialog", accept);
      await builderReady();
      await enterCoverEditor(page);
      assert.equal(await shown(), "Half a sentence");
    });
    await check("reloading right after typing warns first, and staying goes on typing", async () => {
      await ensureEditor();
      await edit();
      await typeOver("Typed just now");
      const [dialog] = await Promise.all([page.waitForEvent("dialog"), page.evaluate(() => { setTimeout(() => location.reload()); })]);
      const type = dialog.type();
      await dialog.dismiss();
      assert.equal(type, "beforeunload");
      assert.equal(await field.count(), 1, "staying ended the edit");
      await page.keyboard.type(" and on");
      await saved(has("Typed just now and on"), "the words after staying were not stored");
      await page.keyboard.press("Escape");
    });
  },

  back: async ({ check, page, layer, box, edit, typeOver, saved, drag, session }) => {
    const enter = async () => {
      await page.locator("a[href^='/builder']").first().click({ timeout: 20_000 });
      await page.getByRole("group", { name: "Builder mode" }).waitFor({ timeout: 30_000 });
      await enterCoverEditor(page);
    };
    const back = async () => {
      await page.evaluate(() => history.back());
      await page.waitForURL("**/manager/policies", { timeout: 15_000 });
      await page.locator("[data-cover-editor]").waitFor({ state: "detached" });
    };
    await check("Back while typing stores the last words before leaving", async () => {
      await edit();
      await typeOver("Typed before Back");
      await back();
      assert.match(JSON.stringify(own(session.document.state.policy) ?? {}), /Typed before Back/, "the words were lost");
    });
    await check("Back with nothing being typed leaves with the work stored", async () => {
      if (new URL(page.url()).pathname !== "/builder") await enter();
      assert.equal((await layer(TITLE).innerText()).replace(/\s+/g, " ").trim(), "Typed before Back");
      const title = await box(layer(TITLE));
      await drag({ x: title.x + 20, y: title.y + 12 }, { x: title.x + 20, y: title.y + 72 });
      const top = (await saved((policy) => own(policy).elements.some((element) => element.id === TITLE && element.y > 0), "the move was not stored"), await box(layer(TITLE))).y;
      await page.waitForTimeout(1500);
      await back();
      await enter();
      near((await box(layer(TITLE))).y, top, 1, "title");
    });
  },

  linked: async ({ check, page, layer, box, drag, edit, typeOver, saved, ids, panel }) => {
    const settings = page.locator("[data-cover-inspector]");
    const shown = async (id) => (await layer(id).innerText()).replace(/\s+/g, " ").trim();
    const DATE = "cover-effective-date";
    const REVISION = "cover-revision";
    const own = sample.company;
    /** Details sit in a group; a double click picks the one under the pointer. */
    const pick = async (id) => { await page.keyboard.press("Escape"); await panel("Layers"); await page.locator("[data-layer-row]").getByRole("button", { name: id === DATE ? "Effective date" : id === REVISION ? "Revision number" : "Policy title", exact: true }).click(); };
    const chooseDate = async (field, day) => {
      await settings.getByRole("button", { name: new RegExp(`^${field},?`) }).click();
      await page.getByRole("dialog", { name: "Choose a date" }).getByRole("button", { name: day, exact: true }).click();
    };
    await check("a linked revision number changes in the whole policy and undoes there too", async () => {
      await pick(REVISION);
      const field = settings.getByLabel("Revision number", { exact: true });
      assert.equal(await field.inputValue(), own.revNum);
      await field.fill("07");
      await field.press("Enter");
      assert.equal(await shown(REVISION), "Revision no.: 07");
      await saved((policy) => policy.company.revNum === "07", "the policy was not changed");
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Control+z");
      assert.equal(await shown(REVISION), `Revision no.: ${own.revNum}`);
      await saved((policy) => policy.company.revNum === own.revNum, "undo did not reach the policy");
      await page.keyboard.press("Control+Shift+z");
      await saved((policy) => policy.company.revNum === "07", "redo did not reach the policy");
    });
    await check("a new effective date does what Document information does", async () => {
      await pick(DATE);
      await chooseDate("Effective date", "28 January 2025");
      assert.equal(await shown(DATE), "Effective date: 28-01-2025");
      const policy = await saved((value) => value.company.effectiveDate === "2025-01-28", "the date was not stored");
      assert.equal(policy.company.lastReviewDate, "", "a last review before the effective date was kept");
      assert.equal(policy.revisionHistory[0].date, "28-01-2025");
      await page.getByText(/last review came before the new effective date/).waitFor();
    });
    await check("the date style changes how a linked date prints", async () => {
      await pick(DATE);
      for (const [style, words] of [["15 January 2025", "28 January 2025"], ["2025-01-15", "2025-01-28"], ["15-01-2025", "28-01-2025"]]) {
        await settings.getByRole("button", { name: /^Date style/ }).click();
        await page.getByRole("menuitemradio", { name: style }).click();
        assert.equal(await shown(DATE), `Effective date: ${words}`);
      }
    });
    await check("discarding puts the policy back as it was", async () => {
      await page.getByRole("button", { name: BACK }).click();
      await page.getByRole("button", { name: "Discard changes" }).click();
      await page.locator("[data-cover-editor]").waitFor({ state: "detached" });
      const policy = await saved(({ company: now }) => now.revNum === own.revNum && now.effectiveDate === own.effectiveDate && now.lastReviewDate === own.lastReviewDate, "the old details did not come back");
      assert.equal(policy.revisionHistory[0].date, "15-01-2025");
      assert.ok(!policy.coverComposition);
      await enterCoverEditor(page);
    });
    await check("typing over a linked text says so, and Link again brings it all back", async () => {
      await edit();
      await typeOver("Our promise to nature");
      await page.keyboard.press("Control+Enter");
      await settings.getByText("Only changed on this cover.").waitFor();
      await settings.getByRole("button", { name: "Link again" }).click();
      assert.equal(await shown(TITLE), "Environmental Policy");
      await settings.getByText(/title comes from the policy type/).waitFor();
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Control+z");
      assert.equal(await shown(TITLE), "Our promise to nature");
    });
    await check("the background picture turns into a layer at the same place, and back", async () => {
      await page.keyboard.press("Escape");
      await settings.locator('input[type="file"]').setInputFiles({ name: "hills.png", mimeType: "image/png", buffer: await fixturePhoto() });
      const background = page.locator("[data-cover-page] img.policy-custom-cover-background");
      await background.waitFor();
      const before = await box(background);
      const count = (await ids()).length;
      await settings.getByRole("button", { name: "Turn into a picture layer" }).click();
      const now = await ids();
      assert.equal(now.length, count + 1);
      assert.equal(await background.count(), 0);
      // Layers are drawn from the bottom up.
      const id = await page.locator("[data-cover-page] [data-cover-layer]").evaluateAll((nodes) => nodes.sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex))[0].dataset.coverLayer);
      const placed = await box(layer(id).locator("img"));
      for (const side of ["x", "y", "width", "height"]) near(placed[side], before[side], 0.6, side);
      const page210 = await box(page.locator("[data-cover-page]"));
      await drag({ x: page210.x + page210.width / 2, y: page210.y + page210.height - 60 }, { x: page210.x + page210.width / 2 + 80, y: page210.y + page210.height - 90 }, { keys: ["Control"] });
      assert.ok((await box(layer(id).locator("img"))).x > before.x + 60, "the picture does not move");
      await page.keyboard.press("Control+z");
      await page.keyboard.press("Control+z");
      await background.waitFor();
      await page.keyboard.press("Control+Shift+z");
      await page.keyboard.press("Escape");
      await page.mouse.click(page210.x + 30, page210.y + page210.height - 60);
      await settings.getByRole("button", { name: "Use as background" }).click();
      await background.waitFor();
      const after = await box(background);
      for (const side of ["x", "y", "width", "height"]) near(after[side], before[side], 0.6, side);
      assert.equal((await ids()).length, count);
    });
  },

  ai: async (tools) => aiCover(tools, async ({ page, saved, session }) => {
    await page.getByRole("button", { name: "Review & export", exact: true }).click();
    await page.getByText("Your AI cover is ready.").waitFor({ timeout: 15_000 });
    const policy = await saved((value) => value.aiCoverComposition && value.activeCoverVariant === "ai", "the AI cover was not stored");
    assert.match(policy.aiCoverComposition.background.assetId, /^asset-/, "the picture was not stored on its own");
    for (let tries = 0; !session.templates.length && tries < 40; tries += 1) await page.waitForTimeout(100);
    assert.deepEqual(session.templates.map((item) => item.source), ["ai"]);
    await page.getByRole("button", { name: "Edit this cover" }).click();
    await page.locator("[data-cover-editor]").waitFor();
  }, "reload"),

  // An AI cover saved before covers could be edited, with layers it never printed.
  aiold: async (tools) => aiCover(tools, async ({ page, layer }) => {
    await enterCoverEditor(page);
    assert.equal(await layer("ai-cover-policyTitle").count(), 1);
    assert.equal(await layer("ai-cover-metadata").count(), 0, "a line that never printed came back");
  }, "leave"),

  older: async ({ check, page, layer, box, click, edit, saved }) => {
    const id = "ai-cover-policyTitle";
    const words = () => layer(id).evaluate((node) => { const text = node.querySelector("div") ?? node; const style = getComputedStyle(text); return { lines: text.innerText.trim().split("\n"), stroke: style.webkitTextStrokeWidth, shadow: style.textShadow }; });
    const shadow = (name) => page.locator("[data-cover-inspector]").getByRole("radiogroup", { name: "Shadow" }).getByRole("radio", { name });
    await check("an older AI cover shows the thin edge and the lines it prints, without the page border", async () => {
      await layer(id).waitFor();
      const shown = await words();
      assert.deepEqual(shown.lines, ["Labour & Human", "Rights", "Policy"]);
      assert.ok(parseFloat(shown.stroke) > 0 && shown.shadow === "none", JSON.stringify(shown));
      assert.equal(await page.locator("[data-cover-print-frame]").count(), 0);
    });
    await check("its letters look the same while typing", async () => {
      await page.evaluate(() => document.fonts.ready);
      await page.addStyleTag({ content: "[data-inline-text]{caret-color:transparent!important} [data-inline-text]::selection{background:transparent!important} [data-cover-page] > :not(:first-child){visibility:hidden!important}" });
      const picture = async () => { const at = await box(layer(id)); return sharp(await page.screenshot({ clip: { x: at.x, y: at.y, width: at.width, height: at.height } })).removeAlpha().raw().toBuffer(); };
      const before = await picture();
      await edit(id);
      const during = await picture();
      await page.keyboard.press("Escape");
      let changed = 0;
      for (let index = 0; index < before.length; index += 1) if (Math.abs(before[index] - during[index]) > 24) changed += 1;
      assert.equal(changed, 0, `${changed} values changed`);
    });
    await check("the edge can be left for the soft shadow and taken back", async () => {
      const stored = (value) => saved((policy) => policy.aiCoverComposition.elements.find((element) => element.id === id)?.shadow === value, `the shadow is not ${value}`);
      await click(id);
      assert.equal(await shadow("Edge").getAttribute("aria-checked"), "true");
      await shadow("Soft").click();
      await stored(true);
      assert.notEqual((await words()).shadow, "none");
      await page.locator("[data-cover-inspector]").getByRole("button", { name: "Underline" }).click();
      await shadow("Edge").click();
      await stored("edge");
    });
  },

  aidesign: async ({ check, page, saved, session, layer }) => {
    const openCoverSection = async () => {
      await page.getByRole("button", { name: "Design", exact: true }).click();
      const section = page.getByRole("button", { name: /^Cover\b/ }).or(page.getByRole("tab", { name: /^Cover\b/ })).first();
      await section.click();
      await page.getByRole("region", { name: "Saved AI covers" }).waitFor();
    };
    const editor = page.locator("[data-cover-editor]");
    await check("after generating in Design the new cover can be edited right there", async () => {
      await openCoverSection();
      await page.getByRole("button", { name: "Generate AI cover" }).click();
      await page.getByRole("button", { name: "Edit the new cover" }).click({ timeout: 15_000 });
      await editor.waitFor();
      const { aiCoverComposition } = await saved((value) => value.aiCoverComposition, "the new cover was not stored");
      for (const { id } of titleLayers(aiCoverComposition)) assert.equal(await layer(id).count(), 1);
      await page.getByRole("button", { name: BACK }).click();
      await editor.waitFor({ state: "detached" });
    });
    await check("editing from the library starts from the cover kept there", async () => {
      await openCoverSection();
      await page.getByRole("button", { name: /^Edit AI cover/ }).click();
      await editor.waitFor();
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("r");
      await page.getByRole("button", { name: /Save & done/ }).click();
      await editor.waitFor({ state: "detached" });
      const policy = await saved((value) => value.aiCoverComposition?.elements.some(ownShape), "the edited AI cover was not stored");
      assert.equal(policy.activeCoverVariant, "ai");
      const [kept] = session.templates;
      assert.equal(kept.composition.elements.some(ownShape), false, "the library's cover changed as well");
    });
    const cards = page.getByRole("region", { name: "Saved AI covers" }).getByRole("listitem");
    const mine = cards.and(page.locator("[data-cover-edited]"));
    const other = cards.and(page.locator(":not([data-cover-edited])"));
    const drawn = (policy) => Boolean(policy.aiCoverComposition?.elements.some(ownShape));
    const editOther = async () => {
      await other.getByRole("button", { name: /^Edit AI cover/ }).click();
      await editor.waitFor();
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("t");
      await page.keyboard.type("Second cover");
      await page.keyboard.press("Control+Enter");
    };
    const typed = (composition) => /Second cover/.test(JSON.stringify(composition));
    await check("an edited AI cover shows on its card, and is not put back in the library as a lost one", async () => {
      await openCoverSection();
      await mine.getByText("Edited", { exact: true }).waitFor();
      await mine.getByRole("button", { name: /in use$/ }).waitFor();
      await page.waitForTimeout(600);
      assert.equal(await cards.count(), 1);
      assert.equal(session.templates.length, 1);
    });
    await check("generating another cover keeps the edited one, and its card brings it back", async () => {
      await page.getByRole("button", { name: "Generate another" }).click();
      await saved((value) => value.aiCoverComposition && !drawn(value) && value.editedAICovers?.length === 1, "the edited cover was not kept");
      await other.waitFor({ timeout: 15_000 });
      await settleMotion(page);
      await page.screenshot({ path: "../.scratch/cover-editor/ai-templates/library.png" });
      await mine.getByRole("button", { name: /^Use AI cover/ }).click();
      await saved((value) => drawn(value) && !value.editedAICovers, "the edits did not come back");
      assert.ok(session.templates.every((item) => !item.composition.elements.some(ownShape)), "the library's cover changed as well");
    });
    await check("trying another card in the editor and discarding leaves everything as it was", async () => {
      await editOther();
      await saved((value) => typed(value.aiCoverComposition) && value.editedAICovers?.length === 1, "the replaced cover was not put away");
      await page.getByRole("button", { name: BACK }).click();
      await page.getByRole("button", { name: /Discard/ }).click();
      await editor.waitFor({ state: "detached" });
      await saved((value) => drawn(value) && !value.editedAICovers, "discard did not put the edited cover back");
    });
    await check("saving it keeps both edited covers, also after a reload", async () => {
      await openCoverSection();
      await editOther();
      await page.getByRole("button", { name: /Save & done/ }).click();
      await editor.waitFor({ state: "detached" });
      await saved((value) => typed(value.aiCoverComposition) && value.editedAICovers?.some((cover) => cover.elements.some(ownShape)), "one of the two is gone");
      await page.waitForTimeout(1200);
      await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.getByRole("group", { name: "Builder mode" }).waitFor({ timeout: 60_000 });
      await openCoverSection();
      await mine.nth(1).waitFor();
      assert.equal(await mine.count(), 2);
      await mine.getByRole("button", { name: /^Use AI cover/ }).click();
      await saved((value) => drawn(value) && typed(value.editedAICovers), "switching back after a reload lost edits");
    });
    await check("the original comes back only after asking", async () => {
      const card = mine.filter({ has: page.getByRole("button", { name: /in use$/ }) });
      await card.getByRole("button", { name: /^Use the original/ }).click();
      await page.getByRole("button", { name: "Keep my changes" }).click();
      assert.equal(await mine.count(), 2);
      await card.getByRole("button", { name: /^Use the original/ }).click();
      await page.getByRole("button", { name: "Use the original", exact: true }).click();
      await saved((value) => value.aiCoverComposition && !drawn(value) && typed(value.editedAICovers), "the original did not come back");
      assert.equal(await mine.count(), 1);
    });
    await check("deleting an edited cover says that the edits go too, and they do", async () => {
      await mine.getByRole("button", { name: /^Delete AI cover/ }).click();
      await page.getByText("Your changes to it in this policy are deleted too.").waitFor();
      await page.getByRole("button", { name: "Delete cover" }).click();
      await saved((value) => !value.editedAICovers && value.aiCoverComposition, "the edits stayed");
      await mine.waitFor({ state: "detached" });
      assert.equal(await cards.count(), 1);
    });
  },

  ailayouts: async ({ check, page, layer, panel, saved, ids, edit, typeOver }) => {
    const designs = page.locator('[data-cover-panel="designs"]');
    const card = (name) => designs.getByRole("button", { name: `Use ${name}`, exact: true });
    const picture = () => page.locator("[data-cover-page] img.policy-custom-cover-background").getAttribute("src");
    const ready = (name) => page.waitForFunction((label) => { const button = document.querySelector(`[data-cover-panel="designs"] button[aria-label="${label}"]`); return button && !button.disabled; }, `Use ${name}`, { timeout: 30_000 });
    const pressed = (name) => designs.locator(`button[aria-label="Use ${name}"][aria-pressed="true"]`).waitFor();
    const undo = async () => { await page.locator("[data-cover-canvas]").focus(); await page.keyboard.press("Control+z"); };
    const texts = async () => (await page.locator("[data-cover-page]").innerText()).replace(/\s+/g, " ").toLowerCase();
    const look = async (name) => { await settleMotion(page); await page.screenshot({ path: `../.scratch/cover-editor/ai-templates/panel-${name}.png` }); };
    /** The layer that prints these words. */
    const words = (pattern) => page.locator("[data-cover-page] [data-cover-layer]").filter({ hasText: pattern }).first().getAttribute("data-cover-layer");
    /** Still an AI cover on the picture the AI made. */
    const kept = (policy) => policy.activeCoverVariant === "ai" && !policy.coverComposition && policy.aiCoverComposition?.sourceTemplateId === "ai-generated" && policy.aiCoverComposition.background.assetId === STORED_ARTWORK;
    let first, opened;
    await check("the panel offers layouts for the AI picture, and every card shows that picture", async () => {
      first = await ids();
      opened = await picture();
      await panel("Designs");
      await card("Template layout").waitFor();
      assert.equal(await card("Template default").count(), 0);
      await ready("Another AI cover");
      await page.waitForFunction(() => [...document.querySelectorAll('[data-cover-panel="designs"] button[aria-label^="Use "]')].every((button) => !button.disabled), null, { timeout: 30_000 });
      const shown = await designs.locator('button[aria-label^="Use "]').evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("aria-label"), node.querySelector("img.policy-custom-cover-background")?.getAttribute("src") ?? ""]));
      // The builder files the AI cover this policy came with among the saved ones as well.
      assert.equal(shown.length, 17);
      for (const [name, source] of shown) assert.ok(source.includes(name === "Use Another AI cover" ? "artwork-2" : STORED_ARTWORK), `${name} shows ${source.slice(0, 80)}`);
      await look(process.env.THEME ?? "light");
    });
    await check("the template's layout keeps the picture and can be undone", async () => {
      await card("Template layout").click();
      await pressed("Template layout");
      assert.equal(await picture(), opened);
      assert.notDeepEqual(await ids(), first);
      assert.match(await texts(), /environmental policy/);
      await saved((policy) => kept(policy) && policy.aiCoverComposition.authored, "the template's layout lost the AI cover");
      await undo();
      assert.deepEqual(await ids(), first);
      assert.equal(await card("Template layout").getAttribute("aria-pressed"), "false");
    });
    let design;
    await check("a design and its colors keep the picture, each one step to undo", async () => {
      design = (await designs.getByRole("list").first().getByRole("button").first().getAttribute("aria-label")).slice(4);
      await card(design).click();
      await pressed(design);
      const markup = () => page.locator("[data-cover-page]").innerHTML();
      const before = await markup();
      const colors = designs.getByRole("radiogroup", { name: "Design colors" }).getByRole("radio");
      await colors.nth(2).click();
      await page.waitForFunction((old) => document.querySelector("[data-cover-page]").innerHTML !== old, before);
      await pressed(design);
      assert.equal(await colors.nth(2).getAttribute("aria-checked"), "true");
      assert.equal(await picture(), opened);
      await saved(kept, "a design lost the AI cover");
      await undo();
      await page.waitForFunction((old) => document.querySelector("[data-cover-page]").innerHTML === old, before);
      await pressed(design);
      await undo();
      assert.deepEqual(await ids(), first);
    });
    await check("a saved cover without an AI picture is set on this one", async () => {
      for (const name of ["Swiss saved", "Photo saved"]) {
        await ready(name);
        await card(name).click();
        assert.equal(await picture(), opened, name);
        await saved((policy) => kept(policy) && policy.aiCoverComposition.authored, `${name} lost the AI cover`);
        assert.match(await texts(), /environmental policy/);
        await undo();
        assert.deepEqual(await ids(), first);
      }
    });
    await check("a saved AI cover brings its own picture", async () => {
      await ready("Another AI cover");
      await card("Another AI cover").click();
      await page.waitForFunction(() => document.querySelector("[data-cover-page] img.policy-custom-cover-background")?.getAttribute("src").includes("artwork-2"));
      await saved((policy) => policy.activeCoverVariant === "ai" && !policy.coverComposition && policy.aiCoverComposition.background.assetId === "artwork-2", "it is not in use as an AI cover");
      await undo();
      assert.equal(await picture(), opened);
    });
    await check("a typed title stays in every layout, and all layouts are edited like any cover", async () => {
      await edit(await words(/environmental/i));
      await typeOver("Water and land");
      await page.keyboard.press("Control+Enter");
      await page.waitForTimeout(400);
      await ready(design);
      await card(design).click();
      await page.waitForFunction(() => /water\s+and\s+land/i.test(document.querySelector("[data-cover-page]").innerText));
      await saved((policy) => kept(policy) && /Water and land/i.test(JSON.stringify(policy.aiCoverComposition)), "the typed title is gone");
      const title = await words(/water/i);
      await edit(title);
      await typeOver("Rivers and soil");
      await page.keyboard.press("Control+Enter");
      assert.match(await layer(title).innerText(), /rivers\s+and\s+soil/i);
    });
    await check("saved and opened again it is the same AI cover, and the panel still offers layouts", async () => {
      const before = await ids();
      await page.getByRole("button", { name: /Save & done/ }).click();
      await page.locator("[data-cover-editor]").waitFor({ state: "detached" });
      await saved((policy) => kept(policy) && policy.coverChosen, "the layout was not stored");
      await page.getByRole("button", { name: "Edit this cover" }).click();
      await page.locator("[data-cover-editor]").waitFor();
      assert.deepEqual(await ids(), before);
      assert.equal(await picture(), opened);
      await panel("Designs");
      await ready("Template layout");
    });
  },

  styles: async ({ check, page, layer, ids, panel, saved, drag, centre, click, edit }) => {
    const list = page.locator('[data-cover-panel="add"]').getByRole("list", { name: "Text styles" });
    const card = (name, within = list) => within.getByRole("button", { name: `Use ${name}`, exact: true });
    const pictures = () => list.locator("button > span:first-child").evaluateAll((nodes) => nodes.filter((node) => node.childElementCount).length);
    const away = () => page.mouse.move(720, 890);
    const active = (name, within = list) => within.locator(`button[aria-label="Use ${name}"][aria-pressed="true"]`).waitFor();
    const words = () => page.locator("[data-cover-page]").innerText();
    await check("the Add panel shows this policy's title in every style, drawn once it is in view", async () => {
      await panel("Add");
      await card("Engraved rules").waitFor();
      assert.equal(await list.getByRole("button").count(), 6);
      await page.getByRole("button", { name: "Show all 16" }).click();
      assert.equal(await list.getByRole("button").count(), 16);
      await page.waitForTimeout(300);
      assert.ok(await pictures() < 16, "styles far below were drawn as well");
      await card("Wide and light").scrollIntoViewIfNeeded();
      for (const button of await list.getByRole("button").all()) await button.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => [...document.querySelectorAll('[data-cover-panel="add"] ul[aria-label="Text styles"] button > span:first-child')].every((node) => node.childElementCount));
      await fontsLoaded(page);
      const read = await list.locator("button").evaluateAll((nodes) => nodes.map((node) => {
        const frame = node.firstElementChild.getBoundingClientRect();
        const texts = [...node.querySelectorAll(".policy-custom-cover-text")];
        const inside = texts.every((text) => { const range = document.createRange(); const walk = document.createTreeWalker(text, NodeFilter.SHOW_TEXT); for (let at = walk.nextNode(); at; at = walk.nextNode()) { range.selectNodeContents(at); const area = range.getBoundingClientRect(); const middle = (area.top + area.bottom) / 2; if (area.right > frame.right + 1 || area.left < frame.left - 1 || middle < frame.top || middle > frame.bottom) return false; } return true; });
        return { name: node.getAttribute("aria-label"), text: texts.map((text) => text.textContent).join(" ").toLowerCase(), size: Math.max(...texts.map((text) => parseFloat(getComputedStyle(text.firstElementChild).fontSize))), inside };
      }));
      for (const { name, text, size, inside } of read) assert.ok(/environmental/.test(text) && /policy/.test(text) && size >= 9 && inside, `${name}: ${text} at ${size}px, inside: ${inside}`);
      await page.getByRole("button", { name: "Show fewer" }).click();
    });
    await check("pointing at a style shows it on the page and stores nothing", async () => {
      const before = await ids();
      await card("Retro shadow").hover();
      await layer("cover-title-lead").waitFor();
      assert.equal(await page.getByRole("button", { name: /^Undo/ }).isDisabled(), true);
      await page.waitForTimeout(900);
      await away();
      await layer("cover-title-lead").waitFor({ state: "detached" });
      assert.deepEqual(await ids(), before);
      const policy = await saved(() => true, "");
      assert.ok(!JSON.stringify(own(policy) ?? {}).includes("titleLead"), "the style pointed at was stored");
    });
    await check("the keyboard previews and applies, and focus stays on the style", async () => {
      await card("Marker highlight").focus();
      await page.keyboard.press("Tab");
      await layer("cover-title-lead").waitFor();
      await page.keyboard.press("Enter");
      await active("Retro shadow");
      assert.equal(await card("Retro shadow").evaluate((node) => node === document.activeElement), true);
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Control+z");
      await layer("cover-title-lead").waitFor({ state: "detached" });
    });
    await check("a click is one undo step and the title stays selected", async () => {
      const before = await words();
      await card("Engraved rules").click();
      await away();
      await page.locator("[data-cover-inspector]").getByRole("heading", { name: "Title", exact: true }).waitFor();
      await saved((policy) => own(policy)?.elements.some(({ role }) => role === "titleLead"), "the style was not stored");
      await card("Retro shadow").click();
      await away();
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Control+z");
      await active("Engraved rules");
      await page.keyboard.press("Control+z");
      assert.equal(await words(), before);
    });
    await check("dragging and typing do not draw the thumbnails again", async () => {
      // A title without a style gets the room its neighbors leave, so moving those does change its pictures.
      await card("Engraved rules").click();
      await away();
      await active("Engraved rules");
      // Nothing selected, or the drag would take hold of the title's handles.
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      await list.evaluate((node) => { window.redraws = 0; new MutationObserver((changes) => { window.redraws += changes.length; window.redrawn = [...new Set(changes.map((change) => `${change.type} ${change.attributeName} ${change.target.tagName} ${change.target.className}`))].slice(0, 4); }).observe(node, { subtree: true, childList: true, attributes: true, characterData: true }); });
      const from = await centre(layer("cover-effective-date"));
      await drag(from, { x: from.x + 40, y: from.y - 30 });
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => window.redraws), 0, `after a drag: ${await page.evaluate(() => JSON.stringify([window.redrawn, document.querySelector("[data-cover-inspector] h2").textContent]))}`);
      await page.keyboard.press("Control+z");
      await edit("cover-title-lead");
      await page.keyboard.type("abcdef");
      assert.equal(await page.evaluate(() => window.redraws), 0, "while typing");
      await page.keyboard.press("Escape");
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Control+z");
    });
    await check("a locked title says so and can be unlocked right there", async () => {
      await click(TITLE);
      await page.keyboard.press("Control+Shift+l").catch(() => undefined);
      if (!await page.getByText("The title is locked, so its style cannot change.").count()) await page.getByRole("toolbar", { name: "Selected layer" }).getByRole("button", { name: /^Lock/ }).click();
      await page.getByText("The title is locked, so its style cannot change.").first().waitFor();
      assert.equal(await card("Engraved rules").isDisabled(), true);
      await page.locator('[data-cover-panel="add"]').getByRole("button", { name: "Unlock" }).click();
      assert.equal(await card("Engraved rules").isDisabled(), false);
    });
    await check("the settings offer the styles for one part of the title, and keep that part selected", async () => {
      await card("Engraved rules").click();
      await panel("Designs");
      const settings = page.locator("[data-cover-inspector]");
      await edit("cover-title-last");
      await page.keyboard.press("Control+Enter");
      const styles = settings.getByRole("list", { name: "Text styles" });
      await card("Script and capitals", styles).click();
      await away();
      await active("Script and capitals", styles);
      assert.equal(await settings.getByText(/^\d layers$/).count(), 0, "the whole title was selected");
      await settings.getByRole("heading", { name: "Content" }).waitFor();
      await click("cover-effective-date");
      await card("Wide capitals", styles).waitFor();
      assert.equal(await card("Script and capitals", styles).count(), 0, "the dates were offered title styles");
    });
  },

  looks: async ({ check, page, layer, ids, panel, session, saved, click, edit, lettering, theme }) => {
    const DATE = "cover-effective-date";
    const REVISION = "cover-revision";
    const settings = page.locator("[data-cover-inspector]");
    const section = settings.locator("section").filter({ has: page.getByRole("heading", { name: "Text styles", exact: true }) });
    const list = section.getByRole("list", { name: "Text styles" });
    const card = (name, within = list) => within.getByRole("button", { name: `Use ${name}`, exact: true });
    const scope = (name) => section.getByRole("radio", { name, exact: true });
    const away = () => page.mouse.move(720, 890);
    const font = (id) => layer(id).evaluate((node) => { let deep = node; while (deep.firstElementChild) deep = deep.firstElementChild; return getComputedStyle(deep).fontFamily.replace(/"/g, "").split(",")[0]; });
    /** The dates are a group, so a click takes both. */
    const one = async (id) => { await page.locator("[data-cover-canvas]").focus(); await page.keyboard.press("Control+a"); await page.keyboard.press("Escape"); await edit(id); await page.keyboard.press("Control+Enter"); await scope("This text").waitFor(); };
    const undo = async () => { await page.locator("[data-cover-canvas]").focus(); await page.keyboard.press("Control+z"); };
    const others = async () => (await page.locator("[data-cover-page] [data-cover-layer]").evaluateAll((nodes, own) => nodes.filter((node) => !own.includes(node.getAttribute("data-cover-layer"))).map((node) => node.outerHTML), [DATE, REVISION])).join("");
    const shot = async (name) => { await away(); await page.waitForTimeout(300); await fontsLoaded(page); await page.screenshot({ path: `../.scratch/cover-editor/text-looks/editor-${name}-${theme}.png` }); };
    await check("a date line gets looks first in its settings, drawn with its own words", async () => {
      await one(DATE);
      await card("Clean sans").waitFor();
      assert.equal(await settings.locator("section h3").first().innerText(), "Text styles");
      assert.equal(await scope("This text").getAttribute("aria-checked"), "true");
      await page.waitForFunction(() => [...document.querySelectorAll('[data-cover-inspector] ul[aria-label="Text styles"] button > span:first-child')].filter((node) => node.childElementCount).length >= 4);
      const words = await list.locator("button").evaluateAll((nodes) => nodes.flatMap((node) => { const texts = [...node.querySelectorAll(".policy-custom-cover-text")]; return texts.length ? [{ text: texts.map((item) => item.textContent).join("|"), size: parseFloat(getComputedStyle(texts[0].firstElementChild).fontSize) }] : []; }));
      for (const { text, size } of words) assert.ok(/^effective date/i.test(text) && !/revision/i.test(text) && size >= 6, `${text} at ${size}px`);
      const show = section.getByRole("button", { name: /^Show all \d+$/ });
      const all = Number((await show.innerText()).match(/\d+/)[0]);
      assert.ok(all >= 8, `${all} looks for a small line`);
      assert.equal(await card("Outline").count(), 0);
      await shot("date");
    });
    await check("pointing at a look tries it, a click is one step, and nothing else changes", async () => {
      await one(DATE);
      const [before, rest] = [await font(DATE), await others()];
      await card("Wide capitals").hover();
      await page.waitForFunction((id) => /Lato/.test(document.querySelector(`[data-cover-page] [data-cover-layer="${id}"]`).innerHTML), DATE);
      assert.equal(await page.getByRole("button", { name: /^Undo/ }).isDisabled(), true);
      await away();
      assert.equal(await font(DATE), before);
      for (const name of ["Wide capitals", "Clean sans", "Wide capitals"]) { await card(name).click(); await list.locator(`button[aria-label="Use ${name}"][aria-pressed="true"]`).waitFor(); }
      await away();
      assert.equal(await others(), rest);
      await saved((policy) => policy.coverComposition?.elements.find(({ id }) => id === DATE)?.fontFamily === "Lato", "the look was not stored");
      for (let step = 0; step < 3; step += 1) await undo();
      assert.equal(await font(DATE), before);
      assert.equal(await page.getByRole("button", { name: /^Undo/ }).isDisabled(), true);
    });
    await check("the keyboard tries and sets a look, and focus stays", async () => {
      await one(DATE);
      await scope("This text").focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      assert.equal(await card("Clean sans").evaluate((node) => node === document.activeElement), true);
      await page.keyboard.press("Enter");
      await list.locator('button[aria-label="Use Clean sans"][aria-pressed="true"]').waitFor();
      assert.equal(await card("Clean sans").evaluate((node) => node === document.activeElement), true);
      await undo();
    });
    await check("two texts get one look, in one step", async () => {
      await page.keyboard.press("Escape");
      await click(DATE);
      await scope("These texts").waitFor();
      const before = [await font(DATE), await font(REVISION)];
      await section.getByRole("button", { name: /^Show all \d+$/ }).click();
      await card("Marker highlight").click();
      await away();
      assert.deepEqual([await font(DATE), await font(REVISION)], ["Libre Franklin", "Libre Franklin"]);
      const [first, second] = await Promise.all([DATE, REVISION].map(async (id) => { const { x, y, width, height } = await layer(id).boundingBox(); return { x, y, width, height }; }));
      assert.ok(second.y >= first.y + first.height - 1);
      await shot("two");
      await section.getByRole("button", { name: "Show fewer" }).click();
      await undo();
      assert.deepEqual([await font(DATE), await font(REVISION)], before);
    });
    await check("a heading the user added gets the looks for large letters too", async () => {
      await panel("Add");
      await page.locator('[data-cover-panel="add"]').getByRole("button", { name: "Heading", exact: true }).click();
      await page.keyboard.type("Working together");
      await page.keyboard.press("Control+Enter");
      await scope("This text").waitFor();
      const show = section.getByRole("button", { name: /^Show all \d+$/ });
      if (await show.count()) await show.click();
      await card("Outline").click();
      await shot("heading");
      const [own] = (await ids()).slice(-1);
      assert.equal(await font(own), "Archivo");
      await section.getByRole("button", { name: "Show fewer" }).click();
      for (let step = 0; step < 2; step += 1) await undo();
    });
    await check("all text gets a matching set in one step, and another selection starts with just that text", async () => {
      await panel("Designs");
      await one(DATE);
      const before = await page.locator("[data-cover-page]").innerHTML();
      await scope("All text").click();
      await card("Engraved rules").waitFor();
      const shape = await list.locator("button > span:first-child").first().evaluate((node) => { const { width, height } = node.getBoundingClientRect(); return height / width; });
      assert.ok(Math.abs(shape - 297 / 210) < 0.02, `a card is ${shape}`);
      await shot("all");
      await card("Engraved rules").click();
      await list.locator('button[aria-label="Use Engraved rules"][aria-pressed="true"]').waitFor();
      await away();
      assert.deepEqual([await font(DATE), await font(REVISION), await font("cover-company-name")], ["Cinzel", "Cinzel", "Cinzel"]);
      await layer("cover-title-lead").waitFor();
      assert.equal(await scope("All text").getAttribute("aria-checked"), "true", "picking a set left All text");
      await undo();
      assert.equal(await page.locator("[data-cover-page]").innerHTML(), before);
      await one(REVISION);
      assert.equal(await scope("This text").getAttribute("aria-checked"), "true");
    });
    await check("the AI is asked about exactly the selected text, also without a picture, and only on a click", async () => {
      await one(REVISION);
      assert.equal(session.letteringRequests.length, 0, "something asked by itself");
      lettering.next = () => ({ body: textAnswer(["serif", "wide", "italic"]) });
      const suggestions = section.getByRole("list", { name: "Style suggestions" });
      const before = await page.locator("[data-cover-page]").innerHTML();
      await section.getByRole("button", { name: "Style with AI" }).click();
      await section.getByText("Suggested for this text.").waitFor();
      assert.equal(await suggestions.getByRole("button").count(), 3);
      assert.equal(await page.locator("[data-cover-page]").innerHTML(), before, "the cover changed by itself");
      assert.deepEqual(session.letteringRequests[0].target, { title: false, ids: [REVISION] });
      await shot("ai");
      await card("Wide capitals", suggestions).click();
      await away();
      assert.equal(await font(REVISION), "Lato");
      assert.equal(await suggestions.getByRole("button").count(), 3, "using one took the others away");
      await one(DATE);
      await section.getByRole("button", { name: "Style with AI" }).waitFor();
      assert.equal(await suggestions.count(), 0, "suggestions for another text were shown");
      await one(REVISION);
      await suggestions.waitFor();
      lettering.next = () => ({ body: textAnswer(["clean"], "local", { reason: "failed" }) });
      await section.getByRole("button", { name: "Suggest other styles" }).click();
      await section.getByText("The AI gave no usable answer, so these are ready-made picks.").waitFor();
      assert.deepEqual(session.letteringRequests.at(-1).seen, ["serif", "wide", "italic"]);
      await undo();
    });
    await check("stop and failure are said for texts, and all text can be asked about", async () => {
      await one(REVISION);
      await scope("All text").click();
      lettering.next = () => new Promise(() => undefined);
      await section.getByRole("button", { name: "Style all text with AI" }).click();
      await section.getByText(/Choosing styles for your cover/).waitFor();
      assert.deepEqual(session.letteringRequests.at(-1).target, { title: true, ids: null });
      await section.getByRole("button", { name: "Stop" }).click();
      lettering.next = () => ({ status: 500, body: { error: "stack trace" } });
      await section.getByRole("button", { name: "Style all text with AI" }).click();
      await section.getByText("New styles could not be made. Try again.").waitFor();
      lettering.next = (body) => ({ body: textAnswer(["condensed"], "ai", {}, letteringAnswer({ policy: { ...body.policy, aiCoverComposition: body.policy.coverComposition } }, ["poster"]).suggestions) });
      await section.getByRole("button", { name: "Try again" }).click();
      await card("Condensed poster", section.getByRole("list", { name: "Style suggestions" })).click();
      await away();
      assert.equal(await font(DATE), "Oswald");
      await layer("cover-title-lead").waitFor();
      await undo();
    });
    await check("a suggestion for all text goes away when the title moves, and comes back with it", async () => {
      await one(REVISION);
      await scope("All text").click();
      lettering.next = (body) => ({ body: textAnswer(["condensed"], "ai", {}, letteringAnswer({ policy: { ...body.policy, aiCoverComposition: body.policy.coverComposition } }, ["poster"]).suggestions) });
      const suggestions = section.getByRole("list", { name: "Style suggestions" });
      if (!await suggestions.count()) await section.getByRole("button", { name: "Style all text with AI" }).click();
      await suggestions.waitFor();
      await click(TITLE);
      await scope("All text").click();
      await suggestions.waitFor();
      await page.locator("[data-cover-canvas]").focus();
      for (let step = 0; step < 6; step += 1) await page.keyboard.press("Shift+ArrowDown");
      await suggestions.waitFor({ state: "detached" });
      await undo();
      await suggestions.waitFor();
    });
    await check("asking keeps the keyboard focus, and a preview ends when its card goes away", async () => {
      await one(DATE);
      const focused = () => page.evaluate(() => document.activeElement.textContent.trim());
      const html = () => page.locator("[data-cover-page]").innerHTML();
      const suggestions = section.getByRole("list", { name: "Style suggestions" });
      const before = await html();
      const slow = (answer) => { let release; const held = new Promise((resolve) => { release = resolve; }); lettering.next = async () => { await held; return { body: answer }; }; return release; };
      const mixed = textAnswer(["serif", "wide", "label"]);
      mixed.suggestions[2].source = "local";
      let release = slow(mixed);
      await section.getByRole("button", { name: "Style with AI" }).focus();
      const asked = session.letteringRequests.length;
      await page.keyboard.down("Enter");
      for (let repeat = 0; repeat < 4; repeat += 1) await page.keyboard.down("Enter");
      await page.keyboard.up("Enter");
      await section.getByText(/Choosing styles/).waitFor();
      assert.equal(await focused(), "Stop");
      assert.equal(session.letteringRequests.length, asked + 1, "holding Enter asked more than once");
      release();
      await suggestions.waitFor();
      assert.equal(await focused(), "Suggest other styles");
      await card("Solid label, ready-made", suggestions).waitFor();

      for (const way of ["keyboard", "pointer"]) {
        release = slow(textAnswer(way === "keyboard" ? ["condensed", "italic", "technical"] : ["serif", "wide", "label"]));
        await section.getByRole("button", { name: "Suggest other styles" }).focus();
        await page.keyboard.press("Enter");
        await section.getByText(/Choosing styles/).waitFor();
        if (way === "keyboard") for (let tab = 0; tab < 2; tab += 1) await page.keyboard.press("Tab");
        else await suggestions.getByRole("button").nth(1).hover();
        await page.waitForFunction((was) => document.querySelector("[data-cover-page]").innerHTML !== was, before);
        release();
        await section.getByText(/Choosing styles/).waitFor({ state: "detached" });
        // The card with the focus is gone, and the focus must not fall to the page.
        if (way === "keyboard") assert.equal(await focused(), "Suggest other styles");
        await page.waitForFunction((was) => document.querySelector("[data-cover-page]").innerHTML === was, before, { timeout: 3000 });
        await away();
        assert.equal(await html(), before);
      }
    });
    await check("a title part with another text counts as the whole title", async () => {
      await click(TITLE);
      await page.keyboard.down("Shift");
      await click("cover-company-name");
      await page.keyboard.up("Shift");
      await scope("These texts").waitFor();
      const date = await font(DATE);
      await card("Engraved rules").click();
      await away();
      await layer("cover-title-lead").waitFor();
      assert.equal(await font("cover-company-name"), "Cinzel");
      assert.equal(await font(DATE), date);
      await undo();
    });
    await check("locked text says so and is unlocked right there", async () => {
      await one(DATE);
      await page.getByRole("toolbar", { name: "Selected layer" }).getByRole("button", { name: /^Lock/ }).click();
      await section.getByText("This text is locked, so its style cannot change.").waitFor();
      assert.equal(await settings.getByRole("button", { name: "Unlock" }).count(), 1);
      assert.equal(await card("Clean sans").isDisabled(), true);
      await section.getByRole("button", { name: "Unlock" }).click();
      assert.equal(await card("Clean sans").isDisabled(), false);
    });
  },

  effects: async ({ check, page, layer, box, click, saved, edit }) => {
    const settings = page.locator("[data-cover-inspector]");
    const letters = (name) => settings.getByRole("radiogroup", { name: "Letters" }).getByRole("radio", { name });
    const shadow = (name) => settings.getByRole("radiogroup", { name: "Shadow" }).getByRole("radio", { name });
    const toggle = (name) => settings.getByRole("switch", { name });
    const stored = (test, message) => saved((policy) => { const title = own(policy)?.elements.find(({ id }) => id === TITLE); return title && test(title); }, message);
    const useFont = async (name) => { await settings.getByRole("button", { name: /^Font/ }).first().click(); await page.keyboard.type(name); await page.keyboard.press("Enter"); };
    await check("each choice shows its own settings, and only those", async () => {
      await click(TITLE);
      await useFont("Archivo");
      assert.equal(await settings.getByRole("button", { name: /^(Gradient|Letter outline color|Shadow color|Highlight color)/ }).count(), 0);
      await letters("Gradient").click();
      assert.equal(await settings.getByRole("button", { name: /^Gradient (top|bottom)/ }).count(), 2);
      assert.equal(await settings.getByRole("button", { name: /^Text color/ }).count(), 0, "a color that does not print");
      assert.equal(await shadow("Soft").isDisabled(), true);
      await settings.getByText("Only solid letters can have a shadow.").waitFor();
      await letters("Outline only").click();
      await settings.getByRole("button", { name: /^Letter outline color/ }).waitFor();
      assert.equal(await toggle("Outline").count(), 0);
      await stored(({ hollow, outline }) => hollow && outline, "the outline was not stored");
      await letters("Solid").click();
      assert.equal(await toggle("Outline").getAttribute("aria-checked"), "false", "an outline in the color of the letters stayed behind");
      await shadow("Offset").click();
      await settings.getByLabel("Shadow down").fill("2");
      await page.keyboard.press("Enter");
      await stored(({ offsetShadow, shadow: soft }) => offsetShadow?.y === 2 && !soft, "the offset shadow was not stored");
      await shadow("Soft").click();
      await stored(({ offsetShadow, shadow: soft }) => soft && !offsetShadow, "the soft shadow was not stored");
      await toggle("Highlight").click();
      await settings.getByLabel("Highlight padding").fill("3");
      await page.keyboard.press("Enter");
      await stored(({ highlight }) => highlight?.padding === 3, "the highlight was not stored");
    });
    await check("a font that cannot carry an outline keeps it for later and says so", async () => {
      await toggle("Outline").click();
      await useFont("Libre Caslon");
      await settings.getByText(/Not possible in .* Your outline is kept/).waitFor();
      assert.equal(await toggle("Outline").isDisabled(), true);
      assert.equal(await letters("Outline only").isDisabled(), true);
      await stored(({ outline, fontFamily }) => outline && /Caslon/.test(fontFamily), "the outline was lost");
      await useFont("Archivo");
      assert.equal(await toggle("Outline").getAttribute("aria-checked"), "true");
    });
    await check("bold is off for a font with one weight, with the reason", async () => {
      await useFont("Pacifico");
      assert.equal(await settings.getByRole("button", { name: "Bold" }).isDisabled(), true);
      await settings.getByText("Pacifico comes in one weight, so there is no bold.").waitFor();
      await useFont("Archivo");
      assert.equal(await settings.getByRole("button", { name: "Bold" }).isDisabled(), false);
    });
    await check("a title with accents keeps its text settings, and its accents a color of their own", async () => {
      await settings.getByRole("button", { name: "Show all 16" }).click();
      await settings.getByRole("button", { name: "Use Tagged headline" }).click();
      await page.mouse.move(720, 890);
      await letters("Gradient").click();
      const after = await saved((policy) => own(policy)?.elements.find(({ role }) => role === "titleLead")?.gradient && own(policy), "the words got no gradient");
      assert.ok(after);
      await settings.getByRole("button", { name: /^Accent color/ }).click();
      await page.getByRole("textbox", { name: "Accent color hex value" }).fill("#AA3311");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await saved((policy) => { const { elements } = own(policy); return elements.filter(({ role }) => role === "titleAccent").every(({ fill }) => fill === "#AA3311") && elements.filter(({ role, type }) => type === "text" && role).every(({ color }) => color !== "#AA3311"); }, "the accents were not colored alone");
      await page.locator("[data-cover-canvas]").focus();
      for (let step = 0; step < 3; step += 1) await page.keyboard.press("Control+z");
      await layer(TITLE).waitFor();
      await click(TITLE);
    });
    await check("letters with effects look the same while typing", async () => {
      await page.addStyleTag({ content: "[data-cover-page] > :not(:first-child){visibility:hidden!important} [data-inline-text]{caret-color:transparent!important} [data-inline-text]::selection{background:transparent!important}" });
      const picture = async () => { const at = await box(layer(TITLE)); return sharp(await page.screenshot({ clip: { x: at.x - 16, y: at.y - 16, width: at.width + 32, height: at.height + 32 } })).removeAlpha().raw().toBuffer(); };
      for (const [name, set] of [["outline, shadow and highlight", async () => { await shadow("Offset").click(); }], ["gradient", () => letters("Gradient").click()], ["outline only", () => letters("Outline only").click()]]) {
        await set();
        await page.waitForTimeout(350);
        const before = await picture();
        await edit(TITLE);
        const during = await picture();
        const typed = await page.locator("[data-inline-text]").evaluate((node) => getComputedStyle(node).color);
        await page.keyboard.press("Escape");
        assert.equal(typed, "rgba(0, 0, 0, 0)");
        let changed = 0;
        for (let index = 0; index < before.length; index += 1) if (Math.abs(before[index] - during[index]) > 24) changed += 1;
        assert.equal(changed, 0, `${name}: ${changed} values changed`);
      }
    });
  },

  lettering: async ({ check, page, layer, ids, panel, session, saved, edit, typeOver, lettering }) => {
    const add = page.locator('[data-cover-panel="add"]');
    const suggestions = add.getByRole("list", { name: "Lettering suggestions" });
    const ask = add.getByRole("button", { name: /New lettering with AI|Suggest other lettering|Try again/ });
    const title = async () => JSON.stringify(await page.locator('[data-cover-page] [data-cover-layer^="cover-title"]').evaluateAll((nodes) => nodes.map((node) => node.innerHTML)));
    await check("small text on a picture gets looks in colors that read there", async () => {
      const [date] = (await ids()).filter((id) => /effective/i.test(id));
      await edit(date);
      await page.keyboard.press("Control+Enter");
      const list = page.locator("[data-cover-inspector]").getByRole("list", { name: "Text styles" });
      const color = () => layer(date).evaluate((node) => { let deep = node; while (deep.firstElementChild) deep = deep.firstElementChild; return getComputedStyle(deep).color.match(/\d+/g).slice(0, 3).map(Number); });
      for (const name of ["Clean sans", "Strong sans", "Wide capitals"]) {
        await list.getByRole("button", { name: `Use ${name}`, exact: true }).click();
        await list.locator(`button[aria-label="Use ${name}"][aria-pressed="true"]`).waitFor();
        // The fixture's artwork is light where the text stands.
        const [red, green, blue] = await color();
        assert.ok(0.21 * red + 0.72 * green + 0.07 * blue < 110, `${name}: ${red},${green},${blue}`);
      }
      await page.mouse.move(720, 890);
      await page.waitForTimeout(300);
      await page.screenshot({ path: "../.scratch/cover-editor/text-looks/editor-picture-light.png" });
      await page.locator("[data-cover-canvas]").focus();
      for (let step = 0; step < 3; step += 1) await page.keyboard.press("Control+z");
      await page.keyboard.press("Escape");
    });
    await check("a longer title stays off the dark hills, near its place, and shorter words bring its size back", async () => {
      const [date] = (await ids()).filter((id) => /effective/i.test(id));
      const color = () => layer(date).evaluate((node) => { let deep = node; while (deep.firstElementChild) deep = deep.firstElementChild; const [red, green, blue] = getComputedStyle(deep).color.match(/\d+/g).map(Number); return 0.21 * red + 0.72 * green + 0.07 * blue; });
      const canvas = page.locator("[data-cover-canvas]");
      await canvas.focus();
      await page.keyboard.press("Control+a");
      // The dates stand right above the hills, and can be read there.
      const paper = await page.locator("[data-cover-page]").boundingBox();
      const mm = paper.width / 210;
      for (let step = 0; step < 40 && ((await layer(date).boundingBox()).y - paper.y) / mm < 158; step += 1) await page.keyboard.press("Shift+ArrowDown");
      await page.waitForTimeout(500);
      await page.keyboard.press("Escape");
      await page.screenshot({ path: "../.scratch/cover-editor/text-looks/editor-pushed-before.png" });
      const [before, light] = [await page.locator("[data-cover-page]").innerHTML(), await color()];
      const [lead] = (await ids()).filter((id) => /^cover-title/.test(id));
      const from = (await layer(date).boundingBox()).y;
      const drawn = async () => { const { x, y, width, height } = await layer(lead).boundingBox(); return [x, y, width, height].map(Math.round); };
      const place = await drawn();
      const first = await layer(lead).innerText();
      await edit(lead);
      await typeOver("Water, land and biodiversity stewardship at all sites");
      await page.keyboard.press("Control+Enter");
      await page.waitForTimeout(400);
      await page.keyboard.press("Escape");
      await page.screenshot({ path: "../.scratch/cover-editor/text-looks/editor-pushed-after.png" });
      assert.ok(Math.abs((await layer(date).boundingBox()).y - from) < 1, "the dates were pushed");
      assert.equal(await color(), light);
      const long = await drawn();
      assert.ok(long[1] + long[3] <= place[1] + place[3] + 2, `the title ends at ${long[1] + long[3]}, not at ${place[1] + place[3]}`);
      await edit(lead);
      await typeOver(first.replace(/\s+/g, " ").trim());
      await page.keyboard.press("Control+Enter");
      assert.deepEqual(await drawn(), place, "shorter words did not bring the title back");
      await canvas.focus();
      await page.keyboard.press("Control+z");
      assert.deepEqual(await drawn(), long);
      await page.keyboard.press("Escape");
      await canvas.focus();
      await page.keyboard.press("Control+z");
      assert.equal(await page.locator("[data-cover-page]").innerHTML(), before);
      assert.equal(await color(), light);
    });
    await check("suggestions are shown, and only a click uses one, as one step", async () => {
      await panel("Add");
      const before = await title();
      lettering.next = (body) => ({ body: letteringAnswer(body, ["engraved", "panel", "italic-caps"]) });
      await ask.click();
      await suggestions.waitFor();
      await add.getByText("Suggested for your picture.").waitFor();
      assert.equal(await suggestions.getByRole("button").count(), 3);
      assert.equal(await title(), before, "the cover changed by itself");
      const [{ search, assetId, policy }] = session.letteringRequests;
      assert.equal(search, "?orgId=11");
      assert.equal(assetId, STORED_ARTWORK);
      assert.equal(policy.aiCoverComposition.background.assetId.includes(STORED_ARTWORK), true);
      await suggestions.getByRole("button", { name: "Use Reversed panel" }).click();
      await page.mouse.move(720, 890);
      assert.notEqual(await title(), before);
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Control+z");
      assert.equal(await title(), before);
    });
    await check("the editor stays usable while waiting, and asking again names what was shown", async () => {
      let release;
      lettering.next = async (body) => { await new Promise((resolve) => { release = resolve; }); return { body: letteringAnswer(body, ["marker", "classic", "wide"], "local", { reason: "failed" }) }; };
      await ask.click();
      await add.getByText(/Choosing lettering/).waitFor();
      const count = (await ids()).length;
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("r");
      assert.equal((await ids()).length, count + 1);
      assert.deepEqual(session.letteringRequests.at(-1).seen, ["engraved", "panel", "italic-caps"]);
      release();
      await add.getByText("The AI gave no usable answer, so these are ready-made picks.").waitFor();
      await page.keyboard.press("Control+z");
    });
    await check("stop, failure, retry and no key are said as they are", async () => {
      lettering.next = () => new Promise(() => undefined);
      await ask.click();
      await add.getByRole("button", { name: "Stop" }).click();
      assert.equal(await suggestions.getByRole("button").count(), 3, "what was offered before went away");
      lettering.next = () => ({ status: 500, body: { error: "stack trace" } });
      await ask.click();
      await add.getByText("New lettering could not be made. Try again.").waitFor();
      lettering.next = (body) => ({ body: letteringAnswer(body, ["poster", "tagged", "wide"], "local", { reason: "no-key" }) });
      await add.getByRole("button", { name: "Try again" }).click();
      await add.getByText("There is no AI key on this server, so these are ready-made picks.").waitFor();
    });
    await check("a reply after the picture was taken away is dropped", async () => {
      let release;
      lettering.next = async (body) => { await new Promise((resolve) => { release = resolve; }); return { body: letteringAnswer(body, ["engraved"]) }; };
      await ask.click();
      await add.getByText(/Choosing lettering/).waitFor();
      await page.keyboard.press("Escape");
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Remove background image" }).click();
      const after = await title();
      release();
      await page.waitForTimeout(400);
      assert.equal(await suggestions.count(), 0);
      await add.getByRole("button", { name: "New lettering with AI" }).waitFor();
      assert.equal(await title(), after);
      await saved((policy) => !policy.aiCoverComposition?.background.assetId, "the cover was not stored");
    });
  },

  longer: async ({ check, page, layer, box, panel, edit, typeOver, click }) => {
    const LONG = "Water and land stewardship policy for all sites";
    const place = async () => Object.fromEntries(await page.locator("[data-cover-page] [data-cover-layer]").evaluateAll((nodes) => { const page = document.querySelector("[data-cover-page]").getBoundingClientRect(); return nodes.map((node) => { const at = node.getBoundingClientRect(); return [node.getAttribute("data-cover-layer"), [at.x - page.x, at.y - page.y, at.width, at.height].map((value) => Math.round(value * 10) / 10)]; }); }));
    // Where the lines end, not the box: a box may be taller than its words.
    const linesEnd = (id) => layer(id).evaluate((node) => { const range = document.createRange(); const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); let end = 0; while (walker.nextNode()) { range.selectNodeContents(walker.currentNode); end = Math.max(end, range.getBoundingClientRect().bottom); } return Math.min(end, node.getBoundingClientRect().bottom); });
    const clear = async (first, second) => { const [end, b] = [await linesEnd(first), await box(layer(second))]; assert.ok(end <= b.y + 1, `${first} ends at ${end}, ${second} starts at ${b.y}`); };
    // Some layouts have the dates above the title.
    const dates = async () => (await box(layer("cover-effective-date"))).y > (await box(layer("cover-title-lead"))).y ? clear("cover-title-last", "cover-effective-date") : clear("cover-revision", "cover-title-lead");
    for (const name of ["Tagged headline", "Handwritten underline", "Reversed panel"]) await check(`typing a longer title pushes what is below it: ${name}`, async () => {
      await panel("Add");
      if (await page.getByRole("button", { name: "Show all 16" }).count()) await page.getByRole("button", { name: "Show all 16" }).first().click();
      await page.getByRole("button", { name: `Use ${name}`, exact: true }).click();
      await page.mouse.move(720, 890);
      await page.keyboard.press("Escape");
      const before = await place();
      await edit("cover-title-lead");
      await typeOver(LONG);
      await clear("cover-title-lead", "cover-title-last");
      await dates();
      await page.keyboard.press("Control+Enter");
      await dates();
      assert.deepEqual((await place())["cover-company-name"], before["cover-company-name"]);
      await page.screenshot({ path: `../.scratch/cover-editor/shots/r4-longer-${name.split(" ")[0].toLowerCase()}.png` });
      await page.keyboard.press("Control+z");
      assert.deepEqual(await place(), before);
    });
    await check("a larger type size moves it too, and going back returns everything", async () => {
      await page.waitForTimeout(420);
      await click("cover-title-lead");
      await page.keyboard.press("Escape");
      await edit("cover-title-lead");
      await page.keyboard.press("Control+Enter");
      const before = await place();
      const size = page.locator("[data-cover-inspector]").getByLabel("Font size");
      const was = await size.inputValue();
      await size.fill(String(Number(was) + 14));
      await page.keyboard.press("Enter");
      await page.waitForTimeout(100);
      await clear("cover-title-lead", "cover-title-last");
      await dates();
      await page.waitForTimeout(400);
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Control+z");
      assert.deepEqual(await place(), before);
    });
  },

  othertitle: async ({ check, page, panel, session }) => {
    const { policy: ethics } = session.document.state;
    /** The title and dates as a picture of the cover shows them: words, place and size as a share of the page. */
    const printed = (picture) => picture.evaluate((node) => {
      const page = node.getBoundingClientRect();
      const range = document.createRange();
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const lines = [];
      while (walker.nextNode()) {
        if (walker.currentNode.parentElement.closest("style")) continue;
        const words = walker.currentNode.data.trim();
        range.selectNodeContents(walker.currentNode);
        const at = range.getBoundingClientRect();
        if (words && !words.includes("Pvt")) lines.push({ words, top: (at.top - page.top) / page.height * 297, bottom: (at.bottom - page.top) / page.height * 297 });
      }
      return lines.sort((left, right) => left.top - right.top);
    });
    const fits = (lines, where) => {
      const story = `${where}: ${JSON.stringify(lines)}`;
      assert.equal(lines[0].words.toLowerCase(), "environmental", story);
      // Letters stand within their line box, so those may touch.
      for (let index = 1; index < lines.length; index += 1) assert.ok(lines[index].top > lines[index - 1].top + 4 && lines[index].top > lines[index - 1].bottom - 5, story);
    };
    // On a card a pixel is two millimetres.
    const alike = (left, right, where) => left.forEach((line, index) => { assert.equal(line.words, right[index].words, where); near(line.top, right[index].top, 3, `${where}, ${line.words}`); });
    const start = page.locator("[data-cover-page]");
    await check("a cover is saved in an Ethics policy", async () => {
      assert.equal((await printed(start))[0].words.toLowerCase(), "ethics");
      await panel("Designs");
      await page.getByRole("button", { name: "Save this cover" }).click();
      await page.getByLabel("Name", { exact: true }).fill("Ethics cover");
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: "Use Ethics cover" }).waitFor();
      assert.equal(session.templates.length, 1);
    });
    /** The same organization, in an Environmental policy. */
    const other = async (open, patch, body) => {
      const next = await open({ browser: session.browser, stored: Object.fromEntries(session.assets), library: session.templates, policy: { ...noLogo, coverChosen: true, ...patch } });
      try { await body(next, tools(next)); assert.deepEqual(next.errors, []); }
      catch (error) { await next.page.screenshot({ path: "../.scratch/cover-editor/failures/othertitle-second-policy.png" }); throw error; }
      finally { await next.close(); }
    };
    const ownAI = (await storedAICover(noLogo)).policy;
    for (const slot of ["AI", "standard"]) await check(`used in an Environmental policy on its ${slot} cover it fits, and looks like its card`, () => other(openCoverEditor, slot === "AI" ? ownAI : {}, async ({ page }, { panel, ids }) => {
      await panel("Designs");
      const before = await ids();
      const card = page.getByRole("button", { name: "Use Ethics cover" });
      await card.scrollIntoViewIfNeeded();
      await card.getByText("Effective date").waitFor({ timeout: 15_000 });
      await fontsLoaded(page);
      const shown = await printed(card.locator("[aria-hidden]").first());
      await card.click();
      await fontsLoaded(page);
      const after = await printed(page.locator("[data-cover-page]"));
      fits(after, "page");
      alike(shown, after, "card and page");
      await page.screenshot({ path: `../.scratch/cover-editor/stored/editor-${slot.toLowerCase()}.png` });
      await page.locator("[data-cover-canvas]").focus();
      await page.keyboard.press("Control+z");
      assert.deepEqual(await ids(), before);
    }));
    await check("a policy whose title changed since shows the cover right in Design, the library and the editor", () => other(openBuilder, { aiCoverComposition: ethics.aiCoverComposition, activeCoverVariant: "ai" }, async ({ page, document }) => {
      const stored = JSON.stringify(document.state.policy.aiCoverComposition);
      await openCoverSection(page);
      const card = page.locator("[data-ai-cover-preview]").first();
      await card.getByText("Effective date").waitFor();
      await settleMotion(page);
      await fontsLoaded(page);
      const shown = await printed(card);
      fits(shown, "library card");
      await page.getByRole("region", { name: "Saved AI covers" }).getByRole("button", { name: /^Edit / }).first().click();
      await page.locator("[data-cover-page]").waitFor();
      await fontsLoaded(page);
      const opened = await printed(page.locator("[data-cover-page]"));
      fits(opened, "editor");
      alike(shown, opened, "card and editor");
      assert.equal(JSON.stringify(document.state.policy.aiCoverComposition), stored, "looking at it changed the cover");
    }));
  },

  thumbs: async ({ check, page, session }) => {
    await check("the library shows an older AI cover with the lines its title prints, clear of the dates", async () => {
      session.templates.push({ id: "template-1", name: "Old cover", source: "ai", lockVersion: 1, canDelete: true, policyType: "environmental", composition: session.document.state.policy.aiCoverComposition, createdAt: "2026-10-01T10:00:00Z", updatedAt: "2026-10-01T10:00:00Z" });
      await page.getByRole("button", { name: "Design", exact: true }).click();
      await page.getByRole("button", { name: /^Cover\b/ }).or(page.getByRole("tab", { name: /^Cover\b/ })).first().click();
      const picture = page.locator("[data-ai-cover-preview]").first();
      await picture.locator(".policy-custom-cover-text").first().waitFor();
      await fontsLoaded(page);
      await settleMotion(page);
      const heights = await picture.locator(".policy-custom-cover-text").evaluateAll((nodes) => nodes.map((node) => { const range = document.createRange(); range.selectNodeContents(document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode()); const at = range.getBoundingClientRect(); return { text: node.textContent, top: at.top, bottom: at.bottom, size: parseFloat(getComputedStyle(node.firstElementChild).fontSize) }; }));
      const title = heights.find(({ text }) => /Environmental/.test(text));
      // Every output breaks an older title that turns out wider than its box, and the picture has to agree.
      const old = await oldAICover();
      const element = { ...old.elements[0], fontFamily: "Libre Caslon Text" };
      const { lines } = drawnCoverTextRows(element, resolveCoverTextLayout("Environmental Policy", element, old));
      assert.equal(title.text, lines.join("\n"));
      const rows = Math.round((title.bottom - title.top) / (title.size * element.lineHeight));
      assert.equal(rows, lines.length, `the title takes ${rows} lines: ${JSON.stringify(heights)}`);
      assert.ok(heights.filter(({ text }) => /Effective|Revision/.test(text)).every(({ top }) => top >= title.bottom - title.size * 0.4), "the title runs over the dates");
    });
  },

  widelogo: async ({ check, page, layer, box }) => {
    await check("the standard cover opens laid out around the logo as it prints", async () => {
      const mm = 210 / (await box(page.locator("[data-cover-page]"))).width;
      const logo = await box(layer("cover-logo")), title = await box(layer(TITLE));
      near(logo.height / logo.width, 0.1, 0.01, "the logo's box has another shape than the logo");
      // The brand row is at least 34 px tall, and the title starts 42 px under it.
      near((title.y - logo.y) * mm, (34 + 42) * 25.4 / 96, 0.5, "the title is not where the PDF prints it");
    });
  },

  glyphs: async ({ check, page, layer, box, edit }) => {
    // Everything drawn over the page, the caret and the selection would differ between the two pictures.
    await page.addStyleTag({ content: "[data-cover-page] > :not(:first-child){visibility:hidden!important} [data-inline-text]{caret-color:transparent!important} [data-inline-text]::selection{background:transparent!important}" });
    const picture = async (id) => {
      const at = await box(layer(id));
      // Room on every side, because it is outside the box that letters get cut off.
      const clip = { x: at.x - 16, y: at.y - 16, width: at.width + 32, height: at.height + 32 };
      return sharp(await page.screenshot({ clip })).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    };
    for (const [id, { name }] of Object.entries(GLYPHS)) await check(`typing neither moves nor cuts letters: ${name}`, async () => {
      await page.evaluate(() => document.fonts.ready);
      const before = await picture(id);
      await edit(id);
      const during = await picture(id);
      await page.keyboard.press("Escape");
      assert.deepEqual([during.info.width, during.info.height], [before.info.width, before.info.height]);
      let ink = 0;
      let changed = 0;
      for (let index = 0; index < before.data.length; index += 3) {
        if (before.data[index] < 128) ink += 1;
        if (Math.abs(before.data[index] - during.data[index]) > 24) changed += 1;
      }
      assert.ok(ink > 200, "there is nothing to compare");
      if (changed) for (const [when, { data, info }] of Object.entries({ before, during })) await sharp(data, { raw: info }).png().toFile(`../.scratch/cover-editor/failures/glyphs-${id}-${when}.png`);
      assert.equal(changed, 0, `${changed} pixels changed, of ${ink} with ink`);
    });
    await check("a press just outside the letters ends typing", async () => {
      await edit(Object.keys(GLYPHS)[0]);
      const at = await box(layer(Object.keys(GLYPHS)[0]));
      await page.mouse.click(at.x + at.width / 2, at.y - 5);
      await page.locator("[data-inline-text]").waitFor({ state: "detached" });
    });
  },
};

await mkdir("../.scratch/cover-editor/failures", { recursive: true });
// The slow groups go first, so none of them is left running alone at the end.
const SLOW = ["ai", "aiold", "back", "linked", "reload", "text", "saving", "pointer", "typing"];
const turn = ([name]) => (SLOW.indexOf(name) + SLOW.length + 1) % (SLOW.length + 1);
const queue = Object.entries(GROUPS).filter(([name]) => !only.length || only.includes(name)).sort((left, right) => turn(left) - turn(right));
// More browsers at once than this only slow each other down.
const AT_ONCE = Number(process.env.WORKERS) || 5;
async function runGroup([group, run], browser) {
  let session;
  try {
    const started = Date.now();
    const { enter = true, tools: more = {}, ...options } = await SETUP[group]?.() ?? {};
    session = await (enter ? openCoverEditor : openBuilder)({ ...(options.policy ? {} : await startingCover()), ...options, browser });
    session.page.setDefaultTimeout(4_000);
    const check = async (name, body) => {
      const began = Date.now();
      try {
        await body();
        results.push({ group, name, ok: true, seconds: (Date.now() - began) / 1000 });
      } catch (error) {
        const file = `../.scratch/cover-editor/failures/${group}-${name.replace(/[^a-z]+/gi, "-")}.png`;
        await session.page.screenshot({ path: file });
        results.push({ group, name, ok: false, error: String(error.message).split("\n").slice(0, 3).join(" | ").slice(0, 400), file });
        // Leave nothing open for the next check.
        await session.page.keyboard.press("Escape").catch(() => undefined);
      }
    };
    await run({ ...tools(session), ...more, session, check });
    times.push(`${group} ${Math.round((Date.now() - started) / 1000)}s`);
    if (session.errors.length) results.push({ group, name: "no errors in the console", ok: false, error: session.errors.slice(0, 3).join(" | ") });
  } catch (error) {
    results.push({ group, name: "the group could not run", ok: false, error: String(error.message).slice(0, 400) });
  } finally {
    await session?.close();
  }
}
await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
  const browser = await launchBrowser();
  while (queue.length) await runGroup(queue.shift(), browser);
  await browser.close();
}));
for (const { group, name, ok, error, file, seconds } of results) console.log(`${ok ? "ok  " : "FAIL"} ${group}: ${name}${ok ? ` (${seconds.toFixed(1)}s)` : `\n       ${error}${file ? `\n       ${file}` : ""}`}`);
const failures = results.filter((result) => !result.ok).length;
console.log(`${results.length - failures} of ${results.length} passed in ${Math.round(performance.now() / 1000)}s (${times.join(", ")})`);
process.exit(failures ? 1 : 0);
