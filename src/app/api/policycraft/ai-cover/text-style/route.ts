import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { cleanJsonText, createClaudeText, hasClaudeKey } from "@/lib/ai/claude";
import {
  AI_COVER_LETTERING_COUNT,
  aiCoverLettering,
  applyAICoverLettering,
  buildAICoverArtworkContext,
  buildAICoverLetteringPrompt,
  coverTitleBox,
  createAICoverComposition,
  fallbackAICoverLayout,
  fillAICoverTextPicks,
  knownCoverTextStyles,
  localAICoverTextPicks,
  measurableCover,
  measurablePolicy,
  normalizeAICoverTextPicks,
  type AICoverLetteringResponse,
} from "@/lib/ai/cover";
import { calmTitleBox, CoverArtworkUnreadableError, readCoverGround, settleCoverLettering, titleColoursOnArtwork } from "@/lib/ai/cover-contrast";
import {
  buildAICoverTextPrompt,
  fillAICoverLookPicks,
  knownCoverTextLooks,
  looksBesideTitles,
  normalizeAICoverLookPicks,
  readCoverTextTarget,
  type AICoverTextResponse,
  type AICoverTextSuggestion,
} from "@/lib/ai/cover-looks";
import { readCoverPage } from "@/lib/ai/cover-page";
import { toAuthoredCover } from "@/lib/authored-cover";
import { COVER_MAX_TEXT_LENGTH, coverAssetIdFromReference, getActiveCoverComposition, getActiveCoverVariant, normalizeCoverComposition } from "@/lib/cover-composition";
import { getCoverAsset } from "@/lib/cover-repository";
import { coverTextLooksFor } from "@/lib/cover-text-looks";
import { LOOK_FOR_STYLE } from "@/lib/cover-text-looks/looks";
import { coverTextColours } from "@/lib/cover-text-styles";
import { findTitle } from "@/lib/cover-text-styles/title";
import { coverTextPlan, targetTexts, type CoverTextTarget } from "@/lib/cover-text-target";
import { getPolicyCraftAuthResult, parsePolicyCraftOrganizationSelector, policyCraftMutationFailure } from "@/lib/policycraft-auth";
import type { CoverComposition, Policy } from "@/lib/types";
import { isPolicy, readBodyWithin } from "../request";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BODY_BYTES = 1024 * 1024;
const MODEL_TIMEOUT_MS = 30_000;
const CACHE_MS = 60_000;
const CACHE_LIMIT = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Answer = AICoverLetteringResponse | AICoverTextResponse;
/** The running request, or its answer for a short while: one per organisation and artwork, or per organisation and body for a request with a target. */
type Flight = { body: string; done: boolean; expires: number; waiting: number; stop: AbortController; answer: Promise<Answer> };
const flights = new Map<string, Flight>();
/** What each user of an organisation asked last with a target. A newer request takes its place. */
const latest = new Map<string, string>();
class ReplacedError extends Error {}

/** The cover in the policy that shows this artwork, as the editor opens it. */
function coverWithArtwork(policy: Policy, assetId: string): CoverComposition | undefined {
  const covers = [policy.coverComposition, policy.aiCoverComposition];
  if (getActiveCoverVariant(policy) === "ai") covers.reverse();
  const cover = normalizeCoverComposition(covers.find((item) => coverAssetIdFromReference(item?.background?.assetId)?.toLowerCase() === assetId));
  // The title keeps its length here: it decides how much room the title has.
  return cover && toAuthoredCover(policy, measurableCover(policy, cover, COVER_MAX_TEXT_LENGTH));
}

/** The model's suggestions as they came, or null when there is no usable answer. */
async function askModel(jpeg: Buffer, prompt: { system: string; user: string }, signal: AbortSignal): Promise<unknown> {
  try {
    const { text } = await createClaudeText({
      system: prompt.system,
      user: prompt.user,
      images: [{ mediaType: "image/jpeg", data: jpeg.toString("base64") }],
      maxTokens: 2_000,
      effort: "low",
    }, AbortSignal.any([signal, AbortSignal.timeout(MODEL_TIMEOUT_MS)]));
    return (JSON.parse(cleanJsonText(text)) as { suggestions?: unknown } | null)?.suggestions;
  } catch (error) {
    // Nobody is waiting any more, so there is nothing to fall back for.
    signal.throwIfAborted();
    console.warn("AI cover lettering fell back to local picks", error instanceof Error ? error.message : error);
    return null;
  }
}

/** The styles to offer the model: those not seen yet, while enough are left. */
function unseen(ids: string[], seen: readonly string[]): string[] {
  const fresh = ids.filter((id) => !seen.includes(id));
  return fresh.length >= AI_COVER_LETTERING_COUNT ? fresh : ids.slice(0, AI_COVER_LETTERING_COUNT);
}

function answerOf<Suggestion extends { source: "ai" | "local" }>(suggestions: Suggestion[], hasKey: boolean): { source: "ai" | "local"; reason?: "no-key" | "failed"; suggestions: Suggestion[] } {
  if (suggestions.some((item) => item.source === "ai")) return { source: "ai", suggestions };
  return { source: "local", reason: hasKey ? "failed" : "no-key", suggestions };
}

async function suggestLettering(given: Policy, assetId: string, artwork: Buffer, seen: string[], signal: AbortSignal): Promise<AICoverLetteringResponse> {
  const policy = measurablePolicy(given);
  const existing = coverWithArtwork(policy, assetId);
  const cover = measurableCover(policy, existing ?? createAICoverComposition(policy, assetId, fallbackAICoverLayout()));
  const { ground, jpeg } = await readCoverGround(policy, cover.background, artwork);
  signal.throwIfAborted();
  const box = (existing && coverTitleBox(policy, existing)) ?? calmTitleBox(ground);
  const seed = `${assetId}|${seen.length}`;
  const colours = titleColoursOnArtwork(policy, ground, cover, box);
  const local = localAICoverTextPicks(policy, seed, seen, colours);
  const ids = unseen(local.map((pick) => pick.textStyle), seen);
  const hasKey = hasClaudeKey();
  const asked = hasKey ? normalizeAICoverTextPicks(await askModel(jpeg, buildAICoverLetteringPrompt(buildAICoverArtworkContext(given), box, ids, seed), signal), local[0], ids) : [];
  const suggestions = await settleCoverLettering(policy, ground, fillAICoverTextPicks(asked, local), AI_COVER_LETTERING_COUNT, box, colours, (lettering) => applyAICoverLettering(policy, cover, lettering), signal);
  return answerOf(suggestions, hasKey);
}

/** The cover the policy shows, as the editor has it, with texts short enough to measure. */
function shownCover(policy: Policy): CoverComposition | null {
  const cover = normalizeCoverComposition(getActiveCoverComposition(policy));
  return cover ? toAuthoredCover(policy, measurableCover(policy, cover, COVER_MAX_TEXT_LENGTH)) : null;
}

/** Styles for the texts of a target, on any cover. Its pictures come from this organisation's own library only. */
async function suggestText(given: Policy, policy: Policy, cover: CoverComposition, target: CoverTextTarget, seen: unknown, organizationId: number, signal: AbortSignal): Promise<AICoverTextResponse> {
  const { titled, ids } = coverTextPlan(cover, target);
  const { texts: titleTexts, accents } = findTitle(cover);
  const texts = targetTexts(cover, target).filter((text) => ids.includes(text.id));
  const old = new Set(titled ? accents : []);
  const { ground, jpeg } = await readCoverPage(policy, { ...cover, elements: cover.elements.filter((element) => !old.has(element)) }, [...texts, ...(titled ? titleTexts : [])],
    async (id) => (await getCoverAsset(organizationId, id))?.content ?? null, signal);
  const looks = coverTextLooksFor(policy, cover, ids).map((look) => look.id);
  const seed = createHash("sha256").update(JSON.stringify([cover.background, target, Array.isArray(seen) ? seen.length : 0])).digest("hex");
  const hasKey = hasClaudeKey();
  const ask = (question: Pick<Parameters<typeof buildAICoverTextPrompt>[0], "looks" | "title">) => hasKey
    ? askModel(jpeg, buildAICoverTextPrompt({ policy, brief: buildAICoverArtworkContext(given), texts, seed, ...question }), signal) : null;

  if (!titled) {
    const known = knownCoverTextLooks(seen);
    const offered = unseen([...looks.filter((id) => !known.includes(id)), ...known.filter((id) => looks.includes(id))], known);
    const chosen = normalizeAICoverLookPicks(await ask({ looks: offered }), offered);
    return answerOf(fillAICoverLookPicks(chosen, looks, known, seed), hasKey);
  }

  const known = knownCoverTextStyles(seen);
  const box = coverTitleBox(policy, cover) ?? (ground ? calmTitleBox(ground) : { x: 22, y: 66, width: 126, height: 64 });
  const colours = ground ? titleColoursOnArtwork(policy, ground, cover, box) : coverTextColours(policy, cover);
  const local = localAICoverTextPicks(policy, seed, known, colours);
  const styles = unseen(local.map((pick) => pick.textStyle), known);
  const answer = await ask({ looks, title: { box, styles } });
  const picks = fillAICoverTextPicks(normalizeAICoverTextPicks(answer, local[0], styles), local);
  // Without the real page a style holds its colours against what the old title says about it.
  const lettering = ground
    ? await settleCoverLettering(policy, ground, picks, AI_COVER_LETTERING_COUNT, box, colours, (item) => applyAICoverLettering(policy, cover, item), signal)
    : picks.slice(0, AI_COVER_LETTERING_COUNT).map((pick) => ({ ...aiCoverLettering(pick, box, colours.behind), source: pick.source }));
  const beside = looksBesideTitles(answer, looks);
  return answerOf(lettering.map(({ source, ...item }): AICoverTextSuggestion => ({
    lettering: item, source,
    ...(ids.length ? { lookId: beside.get(item.styleId) ?? LOOK_FOR_STYLE[item.styleId], colours: { letters: item.colours.letters, accent: item.colours.accent, second: item.colours.second } } : {}),
  })), hasKey);
}

function startFlight(key: string, body: string, run: (signal: AbortSignal) => Promise<Answer>): Flight {
  const now = Date.now();
  for (const [other, flight] of flights) if (flight.done && (flight.expires <= now || flights.size >= CACHE_LIMIT)) flights.delete(other);
  const stop = new AbortController();
  const flight: Flight = { body, done: false, expires: Infinity, waiting: 0, stop, answer: run(stop.signal) };
  flights.set(key, flight);
  const forget = () => { if (flights.get(key) === flight) flights.delete(key); };
  flight.answer.then((answer) => {
    flight.done = true;
    flight.expires = Date.now() + CACHE_MS;
    // Only an AI answer is worth keeping. After a failure the next click asks again.
    if (answer.source === "local") forget();
  }, forget);
  return flight;
}

/** Waits for the answer. The work stops when the last one waiting for it has gone. */
function join(flight: Flight, signal: AbortSignal): Promise<Answer> {
  flight.waiting += 1;
  return new Promise((resolve, reject) => {
    const leave = () => {
      flight.waiting -= 1;
      if (!flight.waiting && !flight.done) flight.stop.abort();
      reject(signal.reason);
    };
    if (signal.aborted) return leave();
    signal.addEventListener("abort", leave, { once: true });
    flight.answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", leave));
  });
}

/**
 * New lettering for the title over artwork that is already stored: at most one
 * call to the text model, none to the image model, and nothing is saved.
 * Body: `aiCoverLetteringBody(policy, assetId, seen)`. Answers with
 * `AICoverLetteringResponse`; apply a suggestion with `applyAICoverLettering`.
 *
 * With a target it is about any text on any cover: `aiCoverTextBody(policy,
 * composition, target, seen)`, answered with `AICoverTextResponse`; apply a
 * suggestion with `applyAICoverText`.
 */
export async function POST(request: Request) {
  const invalid = policyCraftMutationFailure(request);
  if (invalid) return invalid;
  const selector = parsePolicyCraftOrganizationSelector(new URL(request.url).searchParams.get("orgId"));
  if (selector.provided && !selector.valid) return NextResponse.json({ error: "orgId must be a positive integer." }, { status: 400 });
  const { auth, response } = await getPolicyCraftAuthResult({ ...(selector.provided ? { organizationId: selector.organizationId } : {}), operation: "write" });
  if (!auth) return response || NextResponse.json({ error: "Organization access denied." }, { status: 403 });

  try {
    const raw = await readBodyWithin(request, MAX_BODY_BYTES);
    if (raw === null) return NextResponse.json({ error: "The policy is too large to send." }, { status: 413 });
    let body: { policy?: unknown; assetId?: unknown; seen?: unknown; target?: unknown } | null;
    try {
      body = JSON.parse(raw) as typeof body;
    } catch {
      return NextResponse.json({ error: "Invalid JSON request body." }, { status: 400 });
    }
    const policy = body?.policy;
    if (!isPolicy(policy)) return NextResponse.json({ error: "A valid policy is required." }, { status: 400 });
    const fingerprint = createHash("sha256").update(raw).digest("hex");
    const headers = { "Cache-Control": "private, no-store" };
    if (body?.target !== undefined) {
      const short = measurablePolicy(policy);
      const cover = shownCover(short);
      const target = cover && readCoverTextTarget(cover, body.target);
      if (!cover || !target) return NextResponse.json({ error: "This text is not on the cover." }, { status: 400 });
      const { titled, ids } = coverTextPlan(cover, target);
      if (!titled && !ids.length) return NextResponse.json({ error: "This text is locked." }, { status: 400 });
      const user = `${auth.organization.id}:user:${auth.user.id}`;
      const key = `${auth.organization.id}:body:${fingerprint}`;
      const before = flights.get(latest.get(user) ?? "");
      if (before && !before.done && before.body !== fingerprint && before.waiting <= 1) before.stop.abort(new ReplacedError());
      let flight = flights.get(key);
      if (!flight || flight.stop.signal.aborted || flight.expires <= Date.now()) {
        flight = startFlight(key, fingerprint, (signal) => suggestText(policy, short, cover, target, body.seen, auth.organization.id, signal));
      }
      latest.set(user, key);
      const own = flight;
      return NextResponse.json(await join(own, request.signal).finally(() => { if (latest.get(user) === key) latest.delete(user); }), { headers });
    }

    if (typeof body?.assetId !== "string" || !UUID.test(body.assetId)) return NextResponse.json({ error: "A valid cover artwork is required." }, { status: 400 });
    const assetId = body.assetId.toLowerCase();
    const seen = knownCoverTextStyles(body.seen);

    const asset = await getCoverAsset(auth.organization.id, assetId);
    if (!asset) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const key = `${auth.organization.id}:${assetId}`;
    let flight = flights.get(key);
    if (flight && !flight.done && !flight.stop.signal.aborted && flight.body !== fingerprint) {
      return NextResponse.json({ error: "New lettering for this cover is already being made. Try again in a moment." }, { status: 429, headers: { "Retry-After": "5" } });
    }
    if (!flight || flight.stop.signal.aborted || flight.body !== fingerprint || flight.expires <= Date.now()) {
      flight = startFlight(key, fingerprint, (signal) => suggestLettering(policy, assetId, asset.content, seen, signal));
    }
    return NextResponse.json(await join(flight, request.signal), { headers });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof ReplacedError) return NextResponse.json({ error: "A newer request took the place of this one." }, { status: 409 });
    if (error instanceof CoverArtworkUnreadableError) return NextResponse.json({ error: error.message }, { status: 422 });
    console.error("AI cover lettering failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "New lettering could not be made. Please try again." }, { status: 500 });
  }
}
