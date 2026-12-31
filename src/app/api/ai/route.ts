import { NextRequest, NextResponse } from "next/server";
import { parseInstruction, type AIContext } from "@/lib/ai/prompts";
import { parseBlockFormat, parseEdit } from "@/lib/ai/policy-edit";
import { buildPolicyPrompt } from "@/lib/ai/policy-prompt";
import { dropEmptyRows, parseRowSettings, type SentRow } from "@/lib/ai/topic-prompts";
import { finalizeModelOutput } from "@/lib/ai/finalize-output";
import { POLICY_PROFILES } from "@/lib/constants";
import {
  ClaudeKeyMissingError,
  ClaudeRefusalError,
  createClaudeText,
  hasClaudeKey,
  streamClaudeText,
  type ClaudeRequest,
} from "@/lib/ai/claude";
import {
  getPolicyCraftAuthResult,
  parsePolicyCraftOrganizationSelector,
  policyCraftAuthFailure,
  policyCraftMutationFailure,
} from "@/lib/policycraft-auth";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const mutationFailure = policyCraftMutationFailure(req, "json");
  if (mutationFailure) return mutationFailure;

  const selector = parsePolicyCraftOrganizationSelector(req.nextUrl.searchParams.get("orgId"));
  if (!selector.provided || !selector.valid) {
    return NextResponse.json({ error: "A valid organization is required." }, { status: 400 });
  }

  let access: Awaited<ReturnType<typeof getPolicyCraftAuthResult>>;
  try {
    access = await getPolicyCraftAuthResult({
      organizationId: selector.organizationId,
      documentId: req.nextUrl.searchParams.get("documentId") || undefined,
      operation: "write",
    });
  } catch (error) {
    const failure = policyCraftAuthFailure(error);
    if (failure) return failure;
    throw error;
  }
  if (!access.auth) return access.response || NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!hasClaudeKey()) return NextResponse.json({ error: new ClaudeKeyMissingError().message }, { status: 503 });

  let ctx: AIContext;
  try {
    ctx = await req.json() as AIContext;
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body." }, { status: 400 });
  }
  if (!ctx?.policy || !Object.prototype.hasOwnProperty.call(POLICY_PROFILES, ctx.policy.policyType)) {
    return NextResponse.json({ error: "Unsupported policy type" }, { status: 400 });
  }
  if (ctx.edit !== undefined) {
    const edit = parseEdit(ctx.edit);
    if (!edit) return NextResponse.json({ error: "Unsupported AI edit." }, { status: 400 });
    ctx = { ...ctx, edit };
  }
  ctx = { ...ctx, customPrompt: parseInstruction(ctx.customPrompt), existingContent: dropEmptyRows(ctx.existingContent), rowSettings: parseRowSettings(ctx.rowSettings) };
  if (ctx.edit && Array.isArray(ctx.existingContent)) {
    const rows: Partial<SentRow>[] = ctx.existingContent;
    if (!rows.length || !rows.every((row) => typeof row?.id === "string" && typeof row.text === "string")) {
      return NextResponse.json({ error: "There is no text to edit yet." }, { status: 400 });
    }
  }
  // The section title and block format come from the browser and are put in the prompt, so bound them.
  if (ctx.type === "custom-block") {
    ctx = { ...ctx, areaName: typeof ctx.areaName === "string" ? ctx.areaName.trim().slice(0, 200) : undefined, blockFormat: parseBlockFormat(ctx.blockFormat) };
  }
  const streaming = req.headers.get("accept")?.includes(NDJSON) ?? false;

  if (streaming) return streamGeneration(ctx, req.signal);

  try {
    const { text } = await createClaudeText(toClaudeRequest(ctx), req.signal);
    return NextResponse.json(finalizeModelOutput(text, ctx));
  } catch (e) {
    if (e instanceof ClaudeRefusalError) return NextResponse.json({ error: "This section could not be generated. Try rephrasing the instruction." }, { status: 422 });
    console.error("AI route failed", e);
    return NextResponse.json({ error: "Generation failed. Please try again." }, { status: 502 });
  }
}

const NDJSON = "application/x-ndjson";

/** Generous enough for the longest section (a full quantitative table), short enough to stay fast. */
const POLICY_MAX_TOKENS = 6_000;

function toClaudeRequest(ctx: AIContext): ClaudeRequest {
  const { system, context, user } = buildPolicyPrompt(ctx);
  return { system, cachedContext: context, user, maxTokens: POLICY_MAX_TOKENS, effort: "low" };
}

type StreamEvent = { delta: string } | { done: true; result: unknown } | { error: string };

/**
 * Streams a generation as newline-delimited JSON: `delta` events carry the
 * model's raw JSON text as it arrives, and one `done` event carries the final,
 * normalised result, or one `error` event.
 */
function streamGeneration(ctx: AIContext, signal: AbortSignal) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: StreamEvent) => {
        if (!signal.aborted) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      try {
        await streamFromClaude(ctx, signal, send);
      } catch (error) {
        if (!signal.aborted) {
          console.error("AI stream failed", error);
          send({ error: "Generation failed." });
        }
      } finally {
        try { controller.close(); } catch { /* the client already went away */ }
      }
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": `${NDJSON}; charset=utf-8`,
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

/** A refusal becomes its own message; other failures go to the caller as a generic error event. */
async function streamFromClaude(ctx: AIContext, signal: AbortSignal, send: (event: StreamEvent) => void) {
  try {
    const { text } = await streamClaudeText(toClaudeRequest(ctx), (delta) => send({ delta }), signal);
    send({ done: true, result: finalizeModelOutput(text, ctx) });
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof ClaudeRefusalError) {
      send({ error: "This section could not be generated. Try rephrasing the instruction." });
      return;
    }
    throw error;
  }
}
