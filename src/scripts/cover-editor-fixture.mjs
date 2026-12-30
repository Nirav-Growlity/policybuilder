// Opens the real builder in a headless browser with fixture data.
// Every application API is answered here, so no live data is read or changed.
import { chromium } from "playwright-core";
import sharp from "sharp";
import { makeSamplePolicy } from "../lib/store.ts";
import { calculatePolicyProgress } from "../lib/policycraft-progress.ts";
import { coverTitleBox, createAICoverComposition, fallbackAICoverLayout } from "../lib/ai/cover.ts";
import { coverTextColours } from "../lib/cover-text-styles.ts";

const base = process.env.POLICYCRAFT_UI_URL || "http://localhost:3000";
const organization = { id: 11, code: "NORTH", name: "Northstar Manufacturing", deleted: false, expired: false };

const svg = (markup, width, height) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${markup}</svg>`)).png().toBuffer();
export const fixtureLogo = async () => `data:image/png;base64,${(await svg('<circle cx="44" cy="44" r="36" fill="#0f766e"/><path d="M28 56 44 24l16 32z" fill="#fff"/><text x="96" y="60" font-family="Arial" font-size="42" font-weight="700" fill="#0f2f2b">Northstar</text>', 330, 88)).toString("base64")}`;
/** A landscape-like picture with an obvious off-centre subject, to check focal points. */
export const fixturePhoto = () => svg('<defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="#9fd3e6"/><stop offset="1" stop-color="#f4ead2"/></linearGradient></defs><rect width="1800" height="1200" fill="url(#s)"/><circle cx="1420" cy="300" r="120" fill="#fff3c4"/><path d="M0 820 420 460l360 330 330-240 690 420v230H0z" fill="#3f7d63"/><path d="M0 980q520-190 960-60t840-50v330H0z" fill="#1f4d3d"/>', 1800, 1200);

/** Upright artwork like the image service returns, with room for text at the top left. */
export const fixtureArtwork = async () => `data:image/png;base64,${(await svg('<defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="#f6f1e4"/><stop offset="1" stop-color="#cfe3da"/></linearGradient></defs><rect width="1024" height="1456" fill="url(#s)"/><circle cx="800" cy="860" r="120" fill="#e9b44c"/><path d="M0 1180 300 880l240 240 200-180 284 300v216H0z" fill="#3f7d63"/><path d="M0 1290q300-150 560-40t464-50v256H0z" fill="#1f4d3d"/>', 1024, 1456)).toString("base64")}`;

/** Openings of the builder on an AI cover whose picture is stored, which new lettering needs. */
export const STORED_ARTWORK = "artwork-1";
export async function storedAICover(policy = {}) {
  const full = { ...makeSamplePolicy(), ...policy };
  const picture = Buffer.from((await fixtureArtwork()).split(",")[1], "base64");
  return { policy: { ...policy, aiCoverComposition: createAICoverComposition(full, STORED_ARTWORK, fallbackAICoverLayout()), activeCoverVariant: "ai", coverChosen: true }, stored: { [STORED_ARTWORK]: picture } };
}
/** An answer of the lettering endpoint: these styles, in the colors and the place of the cover that was sent. */
export function letteringAnswer({ policy }, styleIds, source = "ai", extra = {}) {
  const cover = policy.aiCoverComposition;
  return { source, suggestions: styleIds.map((styleId) => ({ styleId, colours: coverTextColours(policy, cover), box: coverTitleBox(policy, cover), shadow: false, source })), ...extra };
}

/** An answer of the same endpoint about any text: these looks, with the title's lettering beside them when there is some. */
export const textAnswer = (lookIds, source = "ai", extra = {}, lettering = []) => ({ source, suggestions: lookIds.map((lookId, index) => ({ lookId, colours: {}, source, ...(lettering[index] ? { lettering: lettering[index] } : {}) })), ...extra });

// Without a graphics card, emulating one costs more than drawing without it.
export const launchBrowser = () => chromium.launch({ channel: "msedge", headless: true, args: ["--disable-gpu"] });

/**
 * `policy` patches the sample policy; `fromList` opens it from the policy list; `aiCovers` lets AI covers be made;
 * `stored` holds pictures by asset id and `library` covers saved for the organization: { name, composition }; `lettering` answers the lettering endpoint: (body, count) => ({ status, body }), as slowly as it likes;
 * `gate` holds requests back or fails them: { save, upload, cover }, each may return a promise, and `save` and `cover` a status such as 500;
 * `gate.save` gets what is sent and the stored document, and `gate.saved` holds back the answer to a save that is stored already;
 * `browser` is one to share, each session in a private window of its own;
 * `url` opens another path and waits for `ready(page)`; `tasks` are the manager's tasks, and starting one makes `document` its draft.
 * Returns the page with the builder open, the saved document (its `state.policy` is what autosave last stored),
 * `created` with the policies the page made, by id, and anything the page logged as an error.
 */
export async function openBuilder({ policy: patch = {}, step = "structure", viewport = { width: 1440, height: 900 }, theme = "light", deviceScaleFactor = 1, hasTouch = false, fromList = false, aiCovers = false, stored = {}, library = [], lettering, gate = {}, browser: shared, url, ready, tasks = [] } = {}) {
  const policy = { ...makeSamplePolicy(), ...patch };
  const saved = { id: "cover-fixture", title: "Environmental Policy", policyType: policy.policyType, organization, currentStep: step, lockVersion: 1, createdAt: "2026-10-01T10:00:00Z", updatedAt: "2026-10-05T10:00:00Z", state: { policy, step, includeAuthorSignature: false } };
  const assets = new Map(Object.entries(stored));
  const templates = library.map((item, index) => ({ id: `library-${index + 1}`, source: item.composition.sourceTemplateId === "ai-generated" ? "ai" : "manual", lockVersion: 1, canDelete: true, createdAt: saved.createdAt, updatedAt: saved.createdAt, policyType: policy.policyType, ...item }));
  const requests = [];
  const created = new Map();
  const letteringRequests = [];
  const errors = [];
  const browser = shared ?? await launchBrowser();
  const context = await browser.newContext({ viewport, deviceScaleFactor, hasTouch, isMobile: hasTouch });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  await context.addCookies([{ name: "better-auth.session_token", value: "mock-ui-only", url: base }]);
  await context.addInitScript((value) => { try { localStorage.setItem("policycraft-application-theme", value); } catch {} }, theme);
  // The dev server's own badge sits over the bottom corner of the app.
  await context.addInitScript(() => document.addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: "nextjs-portal{display:none}" }))));
  await context.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    requests.push({ method, path });
    const json = (data, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
    if (path === "/api/policycraft/access") return json({ actor: { id: "9", name: "Morgan Manager", email: "morgan@example.test", role: "manager" }, organizations: [organization], homeHref: "/manager" });
    if (path === "/api/policycraft/bootstrap") return json({ company: { id: 11, code: "NORTH", name: organization.name, industry: "Manufacturing", subCategory: "", country: "India", websiteLink: "", address: "", city: "", sites: [] } });
    if (path.startsWith("/api/policycraft/documents/")) {
      const document = created.get(path.split("/").at(-1)) ?? saved;
      if (method === "PATCH") {
        const body = request.postDataJSON();
        const status = await gate.save?.(body, document);
        if (status) return json({ error: "Stubbed failure." }, status);
        Object.assign(document, { state: body.state, title: body.title, lockVersion: document.lockVersion + 1, updatedAt: new Date().toISOString() });
        await gate.saved?.();
      }
      return json({ document, progress: calculatePolicyProgress(document.state.policy) });
    }
    if (path === "/api/policycraft/documents" && method === "POST" && url) {
      const status = await gate.create?.();
      if (status) return json({ error: "Stubbed failure." }, status);
      const { title, state } = request.postDataJSON();
      const document = { ...saved, id: `created-${created.size + 1}`, title, policyType: state.policy.policyType, currentStep: state.step, state };
      created.set(document.id, document);
      return json({ document }, 201);
    }
    if (path === "/api/policycraft/documents") return json({ documents: [saved], document: saved });
    if (/^\/api\/policycraft\/tasks\/[^/]+\/start$/.test(path)) return json({ documentId: saved.id, organizationId: organization.id });
    if (path === "/api/policycraft/tasks") return json({ tasks, managers: [], managerWork: [], count: 0 });
    if (path === "/api/policycraft/signatures/me") return json({ signature: null });
    if (path === "/api/policycraft/cover-assets" && method === "POST") {
      await gate.upload?.();
      const id = `asset-${assets.size + 1}`;
      const body = request.postDataBuffer() || Buffer.alloc(0);
      const start = body.indexOf("\r\n\r\n") + 4;
      const boundary = body.subarray(0, body.indexOf("\r\n"));
      assets.set(id, body.subarray(start, body.indexOf(boundary, start) - 2));
      return json({ asset: { id, mimeType: "image/png", width: 1800, height: 1200 } }, 201);
    }
    if (path.startsWith("/api/policycraft/cover-assets/")) {
      const content = assets.get(decodeURIComponent(path.split("/").at(-1)));
      return content ? route.fulfill({ status: 200, contentType: "image/png", body: content }) : json({ error: "Not found" }, 404);
    }
    if (path === "/api/policycraft/ai-cover/text-style" && lettering) {
      const body = request.postDataJSON();
      letteringRequests.push({ ...body, search: new URL(request.url()).search });
      const answer = await lettering(body, letteringRequests.length);
      // The page may have stopped waiting.
      return json(answer.body ?? { error: "Stubbed failure." }, answer.status ?? 200).catch(() => undefined);
    }
    // What the route answers when both services do their work, without asking either.
    if (path === "/api/policycraft/ai-cover" && aiCovers) {
      const status = await gate.cover?.();
      if (typeof status === "number" && status) return json({ error: "Stubbed failure." }, status);
    }
    if (path === "/api/policycraft/ai-cover" && aiCovers) return json({ composition: createAICoverComposition(request.postDataJSON().policy, await fixtureArtwork(), fallbackAICoverLayout()) });
    if (path === "/api/policycraft/cover-templates") {
      if (method === "POST") { const body = request.postDataJSON(); const item = { id: `template-${templates.length + 1}`, source: body.composition?.sourceTemplateId === "ai-generated" ? "ai" : "manual", lockVersion: 1, canDelete: true, createdAt: saved.createdAt, updatedAt: saved.createdAt, ...body }; templates.push(item); return json({ id: item.id }, 201); }
      return json({ templates });
    }
    if (path.startsWith("/api/policycraft/cover-templates/")) {
      const index = templates.findIndex((item) => item.id === path.split("/").at(-1));
      if (method === "DELETE" && index >= 0) templates.splice(index, 1);
      return json({ ok: true });
    }
    if (path === "/api/auth/get-session") return json({ session: { id: "fixture", userId: "9", expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, user: { id: "9", name: "Morgan Manager", email: "morgan@example.test", role: "manager" } });
    if (path.startsWith("/api/auth/")) return json({ success: true });
    return json({ error: "Not available in the fixture." }, 503);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  // A server file saved while a page loads makes the dev server refresh it before its router is ready. Any other early call still counts.
  page.on("pageerror", (error) => {
    if (/dispatched before initialization/.test(error.message)) {
      if (/hmrRefresh/.test(error.stack ?? "")) return;
      errors.push(String(error.stack).slice(0, 600));
    } else errors.push(error.message);
  });
  page.on("console", (message) => { if (message.type() === "error" && !/503|Failed to load resource/.test(message.text())) errors.push(message.text().slice(0, 400)); });
  await page.goto(url ? `${base}${url}` : fromList ? `${base}/manager/policies` : `${base}/builder?draft=${saved.id}&orgId=${organization.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  // The way a person gets there, so Back stays inside the app.
  if (fromList) await page.locator('a[href^="/builder"]').first().click({ timeout: 60_000 });
  await (ready?.(page) ?? page.getByRole("group", { name: "Builder mode" })).waitFor({ timeout: 60_000 });
  const close = () => shared ? context.close() : browser.close();
  return { browser, close, context, page, document: saved, created, templates, assets, requests, letteringRequests, errors };
}

/** Design mode, Cover section, Edit this cover. */
export async function openCoverEditor(options) {
  const session = await openBuilder(options);
  try {
    await enterCoverEditor(session.page);
  } catch (error) {
    await session.page.screenshot({ path: "../.scratch/cover-editor/open-failed.png" });
    await session.close();
    throw error;
  }
  return session;
}

export async function enterCoverEditor(page) {
  await page.getByRole("button", { name: "Design", exact: true }).click();
  await page.getByRole("button", { name: /^Cover\b/ }).or(page.getByRole("tab", { name: /^Cover\b/ })).first().click();
  await page.getByRole("button", { name: "Edit this cover" }).click();
  await page.locator("[data-cover-editor]").waitFor();
}
