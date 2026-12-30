import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, mock, test } from "node:test";
import sharp from "sharp";
import { AI_COVER_LETTERING_COUNT, AI_COVER_LOGO_PLATE_ID, aiCoverLetteringBody, applyAICoverLettering, coverTitleBox, createAICoverComposition, fallbackAICoverLayout, isTitleText, type AICoverLetteringResponse, type AICoverLetteringSuggestion } from "@/lib/ai/cover";
import { coverTextGround, coverTextReadability, readCoverGround, settleAICover } from "@/lib/ai/cover-contrast";
import { coverTextValue } from "@/lib/cover-composition";
import { coverHighlightBands, coverLetterMetrics, coverTextLines, resolveCoverTextLayout } from "@/lib/cover-renderer";
import { applyCoverTextStyle, coverTextStyles } from "@/lib/cover-text-styles";
import { makeSamplePolicy } from "@/lib/store";
import type { CoverComposition, CoverElement, Policy } from "@/lib/types";
import { ARTWORK, ASSET, FOREIGN_ASSET, ORG, hanging, openRoutes, stub } from "./route.fixture";

let routes: Awaited<ReturnType<typeof openRoutes>>;
const warn = mock.method(console, "warn", () => undefined);
const logged = mock.method(console, "error", () => undefined);
before(async () => { routes = await openRoutes(); });
after(() => { routes.close(); warn.mock.restore(); logged.mock.restore(); });
beforeEach(() => { assert.deepEqual(stub.unexpected, []); stub.reset(); warn.mock.resetCalls(); logged.mock.resetCalls(); });

const IDS = coverTextStyles.map((style) => style.id);
const pick = (textStyle: string, titleColor = "#12324A", accentColor = "#C2410C", secondColor = "#0F766E") => ({ textStyle, titleColor, accentColor, secondColor });
const layout = JSON.stringify({ railSide: "left", elements: [{ role: "brand", x: 22, y: 22, width: 110, height: 24, fontSize: 13, align: "left", bold: true }, { role: "policyTitle", x: 22, y: 70, width: 130, height: 64, fontSize: 34, align: "left", bold: true }] });
const policyWith = (artwork?: string): Policy => {
  const policy = makeSamplePolicy();
  policy.company.companyLogo = "";
  if (artwork) policy.coverComposition = { schemaVersion: 1, authored: true, sourceTemplateId: "ai-generated", background: { color: "#FFFFFF", assetId: artwork, fit: "cover", focalPoint: { x: 50, y: 50 } }, elements: [
    { id: "t", type: "text", role: "title", groupId: "cover-title", x: 30, y: 60, width: 140, height: 60, rotation: 0, opacity: 1, zIndex: 2, visible: true, locked: false, content: { kind: "binding", binding: "policyTitle" }, fontFamily: "Lora", fontSize: 30, color: "#111111", bold: false, italic: false, underline: false, align: "left", lineHeight: 1.1, letterSpacing: 0 },
  ] };
  return policy;
};
const answered = async (response: Response) => ({ status: response.status, body: await response.json() as AICoverLetteringResponse & { error?: string } });

const grounds = new Map<string, ReturnType<typeof readCoverGround>>();
/** The lowest readability of these texts over the real artwork; 1 is just enough. */
async function readability(policy: Policy, cover: CoverComposition, artwork: Buffer, counts: (element: CoverElement) => boolean = () => true): Promise<number> {
  // Drawing the page takes most of the time, and only the background decides it.
  const key = JSON.stringify([{ ...cover.background, assetId: "" }, createHash("sha256").update(artwork).digest("hex")]);
  if (!grounds.has(key)) grounds.set(key, readCoverGround(policy, cover.background, artwork));
  const { ground } = await grounds.get(key)!;
  return Math.min(...cover.elements.flatMap((element) => {
    const found = element.type === "text" && counts(element) ? coverTextGround(policy, cover, element, ground) : undefined;
    return found ? [coverTextReadability(policy, cover, found)] : [];
  }));
}

for (const [artwork, style] of [["light", "poster"], ["dark", "engraved"], ["busy", "panel"], ["transparent", "italic-caps"]] as const) {
  test(`a generated cover on ${artwork} artwork is an editable, readable cover in the style the model chose`, async () => {
    stub.image = await ARTWORK[artwork]();
    // Colours the model got wrong on every one of these artworks.
    const grey = pick(style, "#808080", "#7F8C84", "#8A8A7A");
    stub.claude = [layout, JSON.stringify({ ...grey, brandColor: "#808080", bodyFontFamily: "Inter", alternatives: [pick("wide"), pick("classic")] })];
    const policy = policyWith();
    const response = await routes.generate({ policy });
    const body = await response.json() as { composition: CoverComposition; suggestions: AICoverLetteringSuggestion[] };
    assert.equal(response.status, 200);
    const { composition } = body;
    assert.equal(composition.authored, true);
    assert.equal(composition.generated, true);
    assert.match(composition.background.assetId!, /^data:image\/png;base64,/);
    const fonts = (cover: CoverComposition) => cover.elements.filter(isTitleText).map((element) => element.fontFamily).join();
    assert.equal(fonts(composition), fonts(applyCoverTextStyle(policy, composition, style)), "the style the model chose");
    const texts = composition.elements.filter((element) => element.type === "text");
    assert.ok(texts.every((element) => element.content.kind === "binding"), "all text follows the policy");
    const bindings = new Set(texts.map((element) => element.content.kind === "binding" && element.content.binding));
    assert.deepEqual([...bindings].sort(), ["companyName", "effectiveDate", "policyTitle", "revision"]);
    assert.ok(composition.elements.some((element) => element.groupId === "cover-title"));
    const score = await readability(policy, composition, stub.image);
    assert.ok(score >= 1, `readability ${score.toFixed(2)}`);
    const small = texts.filter((element) => !element.role);
    assert.ok(small.every((element) => !element.shadow && Boolean(element.highlight) === (artwork === "busy")), "a band only where nothing else helps, and no shadow with it");
    assert.equal(body.suggestions.length, 2);
    for (const suggestion of body.suggestions) assert.ok(IDS.includes(suggestion.styleId));
    assert.equal(stub.imageCalls.length, 1);
    assert.match(stub.imageCalls[0].prompt, /Do not create visible text/);
    assert.match(stub.imageCalls[0].prompt, /quiet, low-detail region/);
  });
}

test("on restless artwork every style ends up readable, and no band covers the words beside it", async () => {
  const artwork = await ARTWORK.busy();
  const policy = policyWith();
  const box = { x: 20, y: 70, width: 128, height: 66 };
  const base = createAICoverComposition(policy, ASSET, fallbackAICoverLayout(), { titleColor: "#FFFFFF", brandColor: "#FFFFFF" });
  const { ground } = await readCoverGround(policy, base.background, artwork);
  for (const [index, style] of IDS.entries()) {
    const colours = index % 2 ? ["#FFFFFF", "#D9A441", "#EEF3D4"] : ["#10301F", "#D9A441", "#2F6B45"];
    const { composition } = await settleAICover(policy, base, ground, box, [{ ...pick(style, ...colours), source: "ai" }], 1);
    assert.ok(await readability(policy, composition, artwork) >= 1, style);
    const texts = composition.elements.filter((element) => element.type === "text");
    assert.ok(texts.every((element) => !(element.highlight && element.shadow)), style);
    assert.ok(texts.filter((element) => element.role !== "titleLead").every((element) => !element.shadow), `${style}: a shadow is not enough for small words here`);
    const areas = texts.filter((element) => !element.rotation).map((element) => {
      const drawn = resolveCoverTextLayout(coverTextValue(policy, element), element, composition);
      const em = element.fontSize * 25.4 / 72;
      const capital = coverLetterMetrics(element.fontFamily).capital * em;
      return { element, bands: coverHighlightBands(element, drawn).map((band) => ({ ...band, x: element.x + band.x, y: element.y + band.y })), letters: coverTextLines(element, drawn).map((line) => ({ x: element.x + line.x, y: element.y + line.baseline - capital, width: line.width, height: capital })) };
    });
    for (const { element, bands } of areas) for (const other of areas) if (other.element !== element) for (const band of bands) for (const line of other.letters) {
      assert.ok(band.x >= line.x + line.width || line.x >= band.x + band.width || band.y >= line.y + line.height - 0.05 || line.y >= band.y + band.height - 0.05, `${style}: the band of ${element.id} covers ${other.element.id}`);
    }
    assert.ok(Math.max(...texts.map((element) => element.y + element.height)) <= 290, style);
  }
});

test("a logo that would vanish gets a plate, also when the policy only refers to a stored logo", async () => {
  stub.image = await ARTWORK.dark();
  const logo = await sharp({ create: { width: 200, height: 40, channels: 4, background: "#00000000" } }).composite([20, 70, 120].map((left) => ({ input: { create: { width: 40, height: 24, channels: 4 as const, background: "#0F2F2B" } }, left, top: 8 }))).png().toBuffer();
  stub.assets.set(`${ORG}:${ASSET}`, logo);
  stub.claude = [layout, JSON.stringify({ ...pick("poster", "#FFFFFF", "#F0A03C", "#4FC3D9"), brandColor: "#FFFFFF" })];
  for (const [companyLogo, plated] of [[`data:image/png;base64,${logo.toString("base64")}`, true], [`/api/policycraft/cover-assets/${ASSET}?orgId=${ORG}`, true], [`/api/policycraft/cover-assets/${FOREIGN_ASSET}?orgId=${ORG}`, false]] as const) {
    const policy = policyWith();
    policy.company.companyLogo = companyLogo;
    stub.claude = [layout, JSON.stringify({ ...pick("poster", "#FFFFFF", "#F0A03C", "#4FC3D9"), brandColor: "#FFFFFF" })];
    const { composition } = await (await routes.generate({ policy })).json() as { composition: CoverComposition };
    assert.equal(composition.elements.some((element) => element.id === AI_COVER_LOGO_PLATE_ID), plated, companyLogo.slice(0, 60));
    assert.equal(composition.elements.filter((element) => element.type === "logo").length, 1);
    assert.ok(!JSON.stringify(composition.elements).includes("data:"), "the logo is not copied into the cover");
  }
});

test("a title of any length is answered in time, and the server is never stuck for long", async () => {
  const artwork = await ARTWORK.busy();
  stub.assets.set(`${ORG}:${ASSET}`, artwork);
  stub.claude = [new Error("down")];
  const long = "Prevention of Sexual Harassment at the Workplace, Grievance Redressal and Protection of Complainants ".repeat(60);
  for (const title of [undefined, long.slice(0, 300), long.slice(0, 5000), "W".repeat(5000)]) {
    const policy = policyWith(ASSET);
    policy.company.name = title ?? policy.company.name;
    const [element] = policy.coverComposition!.elements;
    if (title && element.type === "text") element.content = { kind: "literal", text: title };
    // The longest time between two turns of the event loop.
    let last = performance.now(), stuck = 0;
    const watch = setInterval(() => { const now = performance.now(); stuck = Math.max(stuck, now - last); last = now; }, 5);
    const start = performance.now();
    const { status, body } = await answered(await routes.letter({ policy, assetId: ASSET, seen: [] }));
    const took = performance.now() - start;
    clearInterval(watch);
    assert.deepEqual([status, body.suggestions.length], [200, 3]);
    // Generous: about a tenth of this on an idle machine. It took 7 s and 75 s before.
    assert.ok(took < 6000 && stuck < 1500, `${title?.length ?? "normal"}: ${took.toFixed(0)} ms, stuck for ${stuck.toFixed(0)} ms`);
  }
});

test("a title of many long layers does not hold up the server either", async () => {
  stub.assets.set(`${ORG}:${ASSET}`, await ARTWORK.busy());
  stub.claude = [new Error("down")];
  const policy = policyWith(ASSET);
  const [title] = policy.coverComposition!.elements;
  assert.ok(title.type === "text");
  policy.company.name = "Environment and Safety ".repeat(200);
  for (const content of [{ kind: "literal", text: "Prevention of Sexual Harassment at the Workplace ".repeat(100) }, { kind: "binding", binding: "companyName" }] as const) {
    policy.coverComposition!.elements = Array.from({ length: 80 }, (_, index) => ({ ...title, id: `t${index}`, y: 20 + index * 3, content }));
    let last = performance.now(), stuck = 0;
    const watch = setInterval(() => { const now = performance.now(); stuck = Math.max(stuck, now - last); last = now; }, 5);
    const { status, body } = await answered(await routes.letter({ policy, assetId: ASSET, seen: [] }));
    clearInterval(watch);
    assert.deepEqual([status, body.suggestions.length], [200, 3]);
    assert.ok(stuck < 1500, `stuck for ${stuck.toFixed(0)} ms`);
  }
});

test("a long company name does not hold up a new cover", async () => {
  stub.image = await ARTWORK.busy();
  stub.claude = [new Error("down")];
  const policy = policyWith();
  policy.company.name = "W".repeat(5000);
  const start = performance.now();
  const response = await routes.generate({ policy });
  assert.equal(response.status, 200);
  assert.ok(performance.now() - start < 8000);
});

test("the lettering is designed for the place where the title prints", async () => {
  stub.image = await ARTWORK.light();
  // No room for the detail lines under this title, so the cover uses the standard place.
  stub.claude = [layout.replace('"y":70', '"y":215'), JSON.stringify({ ...pick("poster"), brandColor: "#12324A" })];
  const { composition, layout: used } = await (await routes.generate({ policy: policyWith() })).json() as { composition: CoverComposition; layout: { elements: { role: string; y: number }[] } };
  const { y } = used.elements.find((element) => element.role === "policyTitle")!;
  assert.notEqual(y, 215);
  assert.ok(!stub.claudeCalls[1].user.includes("215"), "the model is told the same");
  assert.equal(Math.min(...composition.elements.filter((element) => element.role).map((element) => element.y)), y);
});

test("a model that hangs after the picture is cut off, and the cover comes back with local lettering", async () => {
  stub.image = await ARTWORK.light();
  const real = AbortSignal.timeout;
  for (const answers of [[hanging], [layout, hanging]]) {
    stub.claude = answers;
    const timeout = mock.method(AbortSignal, "timeout", () => real.call(AbortSignal, 300));
    try {
      const response = await routes.generate({ policy: policyWith() });
      const { composition, suggestions } = await response.json() as { composition: CoverComposition; suggestions: unknown[] };
      assert.equal(response.status, 200);
      assert.equal(timeout.mock.callCount(), 1, "one limit for both steps");
      assert.ok(await readability(policyWith(), composition, stub.image) >= 1);
      assert.equal(suggestions.length, 2);
    } finally {
      timeout.mock.restore();
    }
  }
});

test("leaving while the lettering is designed stops the model", async () => {
  stub.image = await ARTWORK.light();
  stub.claude = [hanging];
  const stop = new AbortController();
  const running = routes.generate({ policy: policyWith() }, { signal: stop.signal });
  await until(() => stub.claudeCalls.length === 1);
  stop.abort();
  assert.equal((await running).status, 499);
  assert.equal(stub.claudeCalls.length, 1);
});

test("a generated cover survives every bad answer from the model, because the picture is paid for", async () => {
  stub.image = await ARTWORK.light();
  for (const answer of ["{ broken", "null", "[]", "", '{"textStyle":"__proto__","alternatives":"x"}', { refusal: true as const }, new Error("timeout")]) {
    stub.claude = [answer];
    const response = await routes.generate({ policy: policyWith() });
    const { composition } = await response.json() as { composition: CoverComposition };
    assert.equal(response.status, 200);
    assert.ok(await readability(policyWith(), composition, stub.image) >= 1);
  }
});

test("new lettering returns three suggestions that apply directly, in the title's place, without an image call", async () => {
  const artwork = await ARTWORK.light();
  stub.assets.set(`${ORG}:${ASSET}`, artwork);
  stub.claude = [JSON.stringify({ suggestions: [pick("poster"), pick("not-a-style"), pick("poster"), pick("marker", "red", "url(x)", "#0F766E"), pick("engraved")] })];
  const policy = policyWith(`/api/policycraft/cover-assets/${ASSET}?orgId=${ORG}`);
  const { status, body } = await answered(await routes.letter({ policy, assetId: ASSET, seen: [] }));
  assert.equal(status, 200);
  assert.equal(body.source, "ai");
  assert.equal(body.reason, undefined);
  assert.deepEqual(body.suggestions.map((item) => [item.styleId, item.source]), [["poster", "ai"], ["marker", "ai"], ["engraved", "ai"]]);
  assert.equal(stub.claudeCalls.length, 1);
  assert.equal(stub.imageCalls.length, 0);
  for (const suggestion of body.suggestions) {
    assert.ok(Object.values(suggestion.colours).every((colour) => /^#[0-9A-F]{6}$/.test(colour)));
    assert.deepEqual(suggestion.box, coverTitleBox(policy, policy.coverComposition!));
    const cover = applyAICoverLettering(policy, policy.coverComposition!, suggestion);
    assert.ok(cover.elements.some(isTitleText));
    assert.ok(await readability(policy, cover, artwork) >= 1, suggestion.styleId);
  }
});

test("styles already seen are not offered to the model or picked again while others are left", async () => {
  stub.assets.set(`${ORG}:${ASSET}`, await ARTWORK.light());
  const seen = IDS.slice(0, 5);
  stub.claude = [JSON.stringify({ suggestions: [pick(seen[0]), pick(IDS[6])] })];
  const { body } = await answered(await routes.letter({ policy: policyWith(ASSET), assetId: ASSET, seen: [...seen, "nonsense", 4, null] }));
  for (const id of seen) assert.ok(!stub.claudeCalls[0].user.includes(`- ${id}:`), id);
  assert.ok(!stub.claudeCalls[0].user.includes("nonsense"));
  assert.ok(body.suggestions.every((item) => !seen.includes(item.styleId)));
  assert.equal(body.suggestions[0].styleId, IDS[6]);
  stub.claude = [JSON.stringify({ suggestions: [] })];
  const all = await answered(await routes.letter({ policy: policyWith(ASSET), assetId: ASSET, seen: IDS }));
  assert.equal(all.body.suggestions.length, AI_COVER_LETTERING_COUNT, "after the last style it starts again");
});

test("without a key, or when the model fails, there are readable local picks and the answer says so", async () => {
  const artwork = await ARTWORK.dark();
  stub.assets.set(`${ORG}:${ASSET}`, artwork);
  const policy = policyWith(ASSET);
  const check = async (reason: string) => {
    const { status, body } = await answered(await routes.letter({ policy, assetId: ASSET, seen: [] }));
    assert.equal(status, 200);
    assert.equal(body.source, "local");
    assert.equal(body.reason, reason);
    assert.equal(new Set(body.suggestions.map((item) => item.styleId)).size, AI_COVER_LETTERING_COUNT);
    for (const suggestion of body.suggestions) {
      assert.equal(suggestion.source, "local");
      assert.ok(await readability(policy, applyAICoverLettering(policy, policy.coverComposition!, suggestion), artwork) >= 1, suggestion.styleId);
    }
  };
  for (const answer of ["{ broken", "null", '{"suggestions":{"0":1}}', '{"suggestions":[{"textStyle":"nope"},null,7]}', { refusal: true as const }, new Error("503")]) {
    stub.claude = [answer];
    await check("failed");
  }
  assert.equal(stub.claudeCalls.length, 6, "a failure is not cached");
  delete process.env.ANTHROPIC_API_KEY;
  await check("no-key");
  assert.equal(stub.claudeCalls.length, 6);
});

test("a model that never answers is cut off and replaced by local picks", async () => {
  stub.assets.set(`${ORG}:${ASSET}`, await ARTWORK.light());
  stub.claude = [hanging];
  const timeout = mock.method(AbortSignal, "timeout", () => AbortSignal.abort(new DOMException("too slow", "TimeoutError")));
  try {
    const { status, body } = await answered(await routes.letter({ policy: policyWith(ASSET), assetId: ASSET, seen: [] }));
    assert.equal(timeout.mock.callCount(), 1);
    assert.deepEqual([status, body.source, body.reason], [200, "local", "failed"]);
  } finally {
    timeout.mock.restore();
  }
});

const until = async (ready: () => boolean) => { for (let wait = 0; !ready(); wait += 1) { assert.ok(wait < 500, "nothing happened"); await new Promise((resolve) => setTimeout(resolve, 20)); } };

test("leaving stops the model call, but only when nobody else waits for the same answer", async () => {
  stub.assets.set(`${ORG}:${ASSET}`, await ARTWORK.light());
  stub.claude = [hanging];
  const body = { policy: policyWith(ASSET), assetId: ASSET, seen: [] };
  const [first, second] = [new AbortController(), new AbortController()];
  const answers = [routes.letter(body, { signal: first.signal }), routes.letter(body, { signal: second.signal })];
  await until(() => stub.claudeCalls.length === 1 && stub.assetReads.length === 2);
  await new Promise((resolve) => setTimeout(resolve, 50));
  first.abort();
  assert.equal((await answers[0]).status, 499);
  assert.equal(stub.claudeCalls[0].signal?.aborted, false);
  second.abort();
  assert.equal((await answers[1]).status, 499);
  assert.equal(stub.claudeCalls[0].signal?.aborted, true);
  assert.equal(stub.claudeCalls.length, 1);
  // The stopped request does not stand in the way of the next one.
  stub.claude = [JSON.stringify({ suggestions: [pick("poster")] })];
  assert.equal((await answered(await routes.letter(body))).body.source, "ai");
});

test("one request at a time for an artwork; the same request shares its answer, now and for a short while", async () => {
  stub.assets.set(`${ORG}:${ASSET}`, await ARTWORK.light());
  let release: (answer: string) => void = () => undefined;
  stub.claude = [() => new Promise<string>((resolve) => { release = resolve; })];
  const body = { policy: policyWith(ASSET), assetId: ASSET, seen: ["wide"] };
  const running = [routes.letter(body), routes.letter(body)];
  await until(() => stub.claudeCalls.length === 1 && stub.assetReads.length === 2);
  const other = await routes.letter({ ...body, seen: ["classic"] });
  assert.equal(other.status, 429);
  assert.equal(other.headers.get("retry-after"), "5");
  release(JSON.stringify({ suggestions: [pick("poster")] }));
  const [a, b] = await Promise.all(running.map(async (item) => answered(await item)));
  assert.deepEqual(a, b);
  assert.deepEqual(await answered(await routes.letter(body)), a);
  assert.equal(stub.claudeCalls.length, 1);
  // A cached answer is no way round the asset check.
  stub.assets.clear();
  assert.equal((await routes.letter(body)).status, 404);
});

test("a missing artwork and one of another organisation look the same", async () => {
  stub.assets.set(`12:${FOREIGN_ASSET}`, await ARTWORK.light());
  const replies = await Promise.all([ASSET, FOREIGN_ASSET].map(async (assetId) => {
    const response = await routes.letter({ policy: policyWith(assetId), assetId, seen: [] });
    return [response.status, await response.text(), response.headers.get("content-type")];
  }));
  assert.equal(replies[0][0], 404);
  assert.deepEqual(replies[0], replies[1]);
  assert.ok(stub.assetReads.every(([, org]) => org === ORG));
  assert.equal(stub.claudeCalls.length, 0);
});

test("the guards turn a request away before the artwork is read", async () => {
  const good = { policy: policyWith(ASSET), assetId: ASSET, seen: [] };
  const status = async (body: unknown, options?: Parameters<typeof routes.letter>[1]) => (await routes.letter(body, options)).status;
  for (const assetId of ["", "abc", "1 OR 1=1", `${ASSET}/..`, `data:image/png;base64,AAAA`, 5, null, [ASSET]]) assert.equal(await status({ ...good, assetId }), 400, String(assetId));
  assert.equal(await status("{ broken"), 400);
  assert.equal(await status("null"), 400);
  assert.equal(await status({ ...good, policy: { policyType: "constructor" } }), 400);
  assert.equal(await status(good, { query: "?orgId=abc" }), 400);
  assert.equal(await status(good, { headers: { origin: "https://elsewhere.example" } }), 403);
  assert.equal(await status(good, { headers: { "content-type": "text/plain" } }), 415);
  const large = { ...good, padding: "é".repeat(600_000) };
  assert.equal(await status(large), 413);
  assert.equal(await status(good, { headers: { "content-length": "2000000" } }), 413);
  stub.role = "manager";
  assert.equal(await status(good), 403, "a manager this organisation is not assigned to");
  stub.signedIn = false;
  assert.equal(await status(good), 401);
  assert.deepEqual(stub.assetReads, []);
  assert.equal(stub.claudeCalls.length, 0);
});

test("artwork that is no picture is reported as such", async () => {
  stub.assets.set(`${ORG}:${ASSET}`, Buffer.from("not a picture"));
  stub.claude = ["{}"];
  const { status, body } = await answered(await routes.letter({ policy: policyWith(ASSET), assetId: ASSET, seen: [] }));
  assert.equal(status, 422);
  assert.match(body.error!, /could not be read/);
});

test("the request body the editor sends leaves pictures out, so it stays small", async () => {
  const policy = policyWith(ASSET);
  policy.company.companyLogo = `data:image/png;base64,${"A".repeat(2_000_000)}`;
  const body = aiCoverLetteringBody(policy, ASSET, ["wide"]);
  assert.ok(body.length < 100_000);
  stub.assets.set(`${ORG}:${ASSET}`, await ARTWORK.light());
  stub.claude = [JSON.stringify({ suggestions: [pick("poster")] })];
  assert.equal((await routes.letter(body)).status, 200);
});
