import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { getPolicyProfile } from "@/lib/constants";
import {
  AI_COVER_IMAGE_MODEL,
  AI_COVER_IMAGE_SIZE,
  AI_COVER_LETTERING_COUNT,
  aiCoverTitleBox,
  buildAIPolicyCoverDesignPrompt,
  buildAICoverArtworkContext,
  buildAICoverImagePrompt,
  buildAICoverLayoutPrompt,
  createAICoverComposition,
  fallbackAICoverLayout,
  fillAICoverTextPicks,
  fallbackAIPolicyCoverDesign,
  localAICoverTextPicks,
  measurablePolicy,
  normalizeAICoverLayout,
  normalizeAICoverTextPicks,
  normalizeAIPolicyCoverDesign,
} from "@/lib/ai/cover";
import type { AICoverLetteringSuggestion, AICoverTextPick, AIPolicyCoverDesign } from "@/lib/ai/cover";
import { readCoverGround, settleAICover, settleCoverLogo, titleColoursOnArtwork } from "@/lib/ai/cover-contrast";
import { cleanJsonText, createClaudeText, hasClaudeKey } from "@/lib/ai/claude";
import { resolveCoverAssets } from "@/lib/cover-repository";
import type { CoverComposition, Policy } from "@/lib/types";
import { getPolicyCraftAuthResult, parsePolicyCraftOrganizationSelector, policyCraftMutationFailure } from "@/lib/policycraft-auth";
import { isPolicy } from "./request";

export const runtime = "nodejs";

/** Logs the provider's error on the server; the browser only gets the fallback text. */
async function responseError(response: Response, fallback: string): Promise<Error> {
  const body = await response.text().catch(() => "");
  console.error("AI cover image request failed", response.status, body.slice(0, 500));
  return new Error(fallback);
}

/** For reading the artwork and choosing the lettering together. After that the cover gets local lettering: its picture is paid for. */
const MODEL_TIMEOUT_MS = 45_000;

type CoverPreview = { mediaType: "image/jpeg"; data: string };

async function analyzeAICoverLayout(preview: CoverPreview, artworkContext: string, signal: AbortSignal) {
  const fallback = fallbackAICoverLayout();
  const prompt = buildAICoverLayoutPrompt(artworkContext);
  try {
    const { text } = await createClaudeText({
      system: prompt.system,
      user: prompt.user,
      images: [preview],
      maxTokens: 2_000,
      effort: "low",
    }, signal);
    if (!text.trim()) return fallback;
    // With room for the detail lines, so the lettering is designed for the place where the title prints.
    return normalizeAICoverLayout(JSON.parse(cleanJsonText(text)), true);
  } catch (error) {
    console.warn("AI cover layout analysis fell back to the safe default", error instanceof Error ? error.message : error);
    return fallback;
  }
}

type Designed = { design: AIPolicyCoverDesign; /** The lettering the model itself chose; anything else in the design is ours. */ chosen: AICoverTextPick[] };

async function analyzeAICoverDesign(preview: CoverPreview, artworkContext: string, layout: ReturnType<typeof fallbackAICoverLayout>, fallback: AIPolicyCoverDesign, seed: string, signal: AbortSignal): Promise<Designed> {
  const prompt = buildAIPolicyCoverDesignPrompt(artworkContext, layout, seed);
  try {
    const { text } = await createClaudeText({
      system: prompt.system,
      user: prompt.user,
      images: [preview],
      maxTokens: 2_000,
      effort: "low",
    }, signal);
    const answer = JSON.parse(cleanJsonText(text)) as { alternatives?: unknown } | null;
    const alternatives = Array.isArray(answer?.alternatives) ? answer.alternatives : [];
    return { design: normalizeAIPolicyCoverDesign(answer, fallback), chosen: normalizeAICoverTextPicks([answer, ...alternatives], fallback) };
  } catch (error) {
    console.warn("AI cover design analysis fell back to local lettering", error instanceof Error ? error.message : error);
    return { design: fallback, chosen: [] };
  }
}

/** The policy with its logo as a picture instead of a reference to a stored one, so it can be measured. */
async function withLogoPicture(organizationId: number, policy: Policy): Promise<Policy> {
  const { company, policyType } = policy;
  const resolved = await resolveCoverAssets({ company, policyType } as Policy, organizationId).catch(() => null);
  return resolved ? { ...policy, company: resolved.company } : policy;
}

/** The finished cover and other lettering for it. The picture is paid for, so nothing here may lose it. */
async function letterArtwork(organizationId: number, given: Policy, artwork: Buffer, imageDataUrl: string, artworkContext: string, left: AbortSignal): Promise<{ composition: CoverComposition; layout: ReturnType<typeof fallbackAICoverLayout>; suggestions: AICoverLetteringSuggestion[] }> {
  // The cover holds links to the policy, not its texts, so long ones need not be measured in full.
  const policy = measurablePolicy(given);
  const seed = createHash("sha256").update(artwork).digest("hex");
  const fallback = fallbackAIPolicyCoverDesign(policy, seed);
  const { background } = createAICoverComposition(policy, "artwork", fallbackAICoverLayout(), fallback);
  const page = await readCoverGround(policy, background, artwork).catch(() => null);
  const preview: CoverPreview | null = page && hasClaudeKey() ? { mediaType: "image/jpeg", data: page.jpeg.toString("base64") } : null;
  const signal = AbortSignal.any([left, AbortSignal.timeout(MODEL_TIMEOUT_MS)]);
  const layout = preview ? await analyzeAICoverLayout(preview, artworkContext, signal) : fallbackAICoverLayout();
  left.throwIfAborted();
  const { design, chosen } = preview ? await analyzeAICoverDesign(preview, artworkContext, layout, fallback, seed, signal) : { design: fallback, chosen: [] };
  left.throwIfAborted();
  const composition = createAICoverComposition(policy, imageDataUrl, layout, design);
  if (!page) return { composition, layout, suggestions: [] };
  try {
    const box = aiCoverTitleBox(layout);
    const picks = fillAICoverTextPicks(chosen, localAICoverTextPicks(policy, seed, [], titleColoursOnArtwork(policy, page.ground, composition, box)));
    const settled = await settleAICover(policy, composition, page.ground, box, picks, AI_COVER_LETTERING_COUNT, left);
    return { composition: await settleCoverLogo(await withLogoPicture(organizationId, policy), settled.composition, page.ground), layout, suggestions: settled.others };
  } catch (error) {
    left.throwIfAborted();
    console.error("AI cover contrast check failed", error);
    return { composition, layout, suggestions: [] };
  }
}

export async function POST(request: Request) {
  const invalid = policyCraftMutationFailure(request);
  if (invalid) return invalid;
  const selector = parsePolicyCraftOrganizationSelector(new URL(request.url).searchParams.get("orgId"));
  if (selector.provided && !selector.valid) return NextResponse.json({ error: "orgId must be a positive integer." }, { status: 400 });
  const { auth, response } = await getPolicyCraftAuthResult({ ...(selector.provided ? { organizationId: selector.organizationId } : {}), operation: "write" });
  if (!auth) return response || NextResponse.json({ error: "Organization access denied." }, { status: 403 });
  const body = await request.json().catch(() => null) as { policy?: unknown } | null;
  if (!isPolicy(body?.policy)) return NextResponse.json({ error: "A valid policy is required." }, { status: 400 });

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "OpenAI API key is not configured." }, { status: 503 });

  const policy = body.policy;
  const artworkContext = buildAICoverArtworkContext(policy);

  try {
    const imageResponse = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: AI_COVER_IMAGE_MODEL,
        prompt: buildAICoverImagePrompt(artworkContext),
        n: 1,
        size: AI_COVER_IMAGE_SIZE,
        quality: "high",
        background: "auto",
        output_format: "png",
      }),
    });
    if (!imageResponse.ok) throw await responseError(imageResponse, "The AI cover artwork could not be generated.");
    const imageData = await imageResponse.json() as { data?: Array<{ b64_json?: unknown; revised_prompt?: unknown }> };
    const encoded = imageData.data?.[0]?.b64_json;
    if (typeof encoded !== "string" || !encoded) throw new Error("The image service returned no artwork.");
    const metadata = await sharp(Buffer.from(encoded, "base64")).metadata();
    if (metadata.format !== "png" || !metadata.width || !metadata.height || metadata.width >= metadata.height) throw new Error("The image service returned artwork with invalid A4 portrait dimensions.");
    const imageDataUrl = `data:image/png;base64,${encoded}`;
    const { composition, layout, suggestions } = await letterArtwork(auth.organization.id, policy, Buffer.from(encoded, "base64"), imageDataUrl, artworkContext, request.signal);
    const revisedPrompt = typeof imageData.data?.[0]?.revised_prompt === "string" ? imageData.data[0].revised_prompt : undefined;
    return NextResponse.json({
      composition,
      suggestions,
      layout,
      revisedPrompt,
      policyLabel: getPolicyProfile(policy.policyType).label,
    });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    console.error("AI cover generation failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "AI cover generation failed." }, { status: 502 });
  }
}
