// node --import tsx scripts/shoot-cover-editor.mjs <out-dir> [width] [height] [light|dark] [states]
// states: "all" or a comma list of the keys in STATES. AI=1 opens an AI cover, LOGO=1 gives the company a logo, TOUCH=1 is a touch screen.
import { mkdir } from "node:fs/promises";
import { fixtureLogo, letteringAnswer, openCoverEditor, storedAICover } from "./cover-editor-fixture.mjs";
import { settleMotion } from "./settle-motion.mjs";

const [out = "../.scratch/cover-editor/shots", width = "1440", height = "900", theme = "light", wanted = "start"] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { makeSamplePolicy } = await import("../lib/store.ts");
const sample = makeSamplePolicy();
const ai = process.env.AI ? { ...await storedAICover(), lettering: async (body) => ({ body: letteringAnswer(body, ["italic-caps", "engraved", "panel"]) }) } : {};
const session = await openCoverEditor({ ...ai, hasTouch: Boolean(process.env.TOUCH), viewport: { width: Number(width), height: Number(height) }, theme, policy: { ...ai.policy, ...(process.env.LOGO ? { company: { ...sample.company, companyLogo: await fixtureLogo() } } : {}) } });
const { page } = session;
page.setDefaultTimeout(3_000);
const compact = Number(width) < 1100;

const openPanel = async (name) => {
  const tab = page.getByRole("navigation", { name: "Cover tools" }).getByRole("button", { name, exact: true });
  if (await tab.getAttribute("aria-expanded") !== "true") await tab.click();
};
const closePanel = async () => { if (compact && await page.locator("[data-cover-panel]").count()) await page.locator("[data-cover-panel] > button").click(); };
const clickLayer = async (id) => {
  const box = await page.locator(`[data-cover-page] [data-cover-layer="${id}"]`).boundingBox();
  await page.mouse.click(box.x + box.width / 3, box.y + box.height / 2);
};
const title = process.env.AI ? "cover-title-last" : "cover-policy-title";
const styled = async (name) => {
  if (compact) await openPanel("Add");
  const card = page.getByRole("button", { name: `Use ${name}`, exact: true });
  if (!await card.count()) await page.getByRole("button", { name: /^Show all/ }).click();
  await card.first().click();
  await page.mouse.move(5, 5);
};
const effects = page.locator("section").filter({ has: page.getByRole("heading", { name: "Effects" }) }).last();

/** In order: each state starts from the one before it. */
const STATES = {
  start: async () => {},
  designs: () => openPanel("Designs"),
  title: async () => { await closePanel(); await clickLayer(title); },
  titleEdit: async () => { if (compact) await openPanel("Edit"); },
  fonts: async () => { await page.getByRole("button", { name: /^Font/ }).first().click(); },
  color: async () => { await page.keyboard.press("Escape"); await page.getByRole("button", { name: /colou?r/i }).last().click(); },
  add: async () => { await page.keyboard.press("Escape"); await openPanel("Add"); },
  styles: async () => { await openPanel("Add"); await page.getByRole("button", { name: /^Show all/ }).click(); },
  styleTitle: async () => { await styled(process.env.STYLE || "Retro shadow"); if (compact) await openPanel("Edit"); },
  effects: async () => { if (!compact) await openPanel("Designs"); await effects.scrollIntoViewIfNeeded(); await effects.getByRole("switch", { name: "Highlight" }).click(); await effects.scrollIntoViewIfNeeded(); },
  longer: async () => { await closePanel(); const last = page.locator('[data-cover-page] [data-cover-layer="cover-title-last"]'); await page.waitForTimeout(450); const box = await last.boundingBox(); await page.mouse.dblclick(box.x + 10, box.y + box.height / 2); await page.keyboard.press("Control+a"); await page.keyboard.type("Water and land stewardship policy for all sites"); },
  hover: async () => { await page.keyboard.press("Control+Enter"); await openPanel("Add"); await page.getByRole("button", { name: "Use Marker highlight" }).first().hover(); },
  lettering: async () => { await openPanel("Add"); await page.getByRole("button", { name: "New lettering with AI" }).first().click(); await page.getByRole("list", { name: "Lettering suggestions" }).first().waitFor(); },
  shape: async () => { await page.locator("[data-cover-panel]").getByRole("button", { name: /circle|ellipse/i }).first().click(); await closePanel(); },
  shapeEdit: async () => { if (compact) await openPanel("Edit"); },
  uploads: () => openPanel("Uploads"),
  layers: () => openPanel("Layers"),
  inline: async () => { await closePanel(); const box = await page.locator(`[data-cover-page] [data-cover-layer="${title}"]`).boundingBox(); await page.mouse.dblclick(box.x + box.width / 4, box.y + box.height / 4); },
  design: async () => { await page.keyboard.press("Escape"); await openPanel("Designs"); await page.getByRole("button", { name: /^Use Color blocks/ }).click(); },
  preview: () => page.getByRole("button", { name: "Preview", exact: true }).click(),
  shortcuts: async () => { await page.getByRole("button", { name: "Back to editing" }).first().click(); await page.keyboard.press("?"); },
  leave: async () => { await page.keyboard.press("Escape"); await page.getByRole("button", { name: /^Back to (design|review)$/ }).click(); },
};
const keys = wanted === "all" ? Object.keys(STATES) : wanted.split(",");
const failed = {};
for (const key of keys) {
  try { await STATES[key](); } catch (error) { failed[key] = error.message.split("\n")[0]; }
  await settleMotion(page);
  await page.screenshot({ path: `${out}/${key}-${width}-${theme}.png` });
}
console.log(JSON.stringify({ width, theme, failed, errors: session.errors }));
await session.browser.close();
