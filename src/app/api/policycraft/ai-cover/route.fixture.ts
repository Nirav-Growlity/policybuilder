import { createRequire } from "node:module";
import { mock } from "node:test";
import type { Pool } from "mysql2/promise";
import sharp from "sharp";

/**
 * Stand-ins for everything the AI cover routes reach: session, database, image
 * service and Claude. Any other request fails, so a test can never cost money.
 */

export const ORG = 11;
export const ASSET = "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f";
export const FOREIGN_ASSET = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

const svg = (markup: string, attributes = "") => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1456" viewBox="0 0 1024 1456" ${attributes}>${markup}</svg>`)).png().toBuffer();

/** The same numbers every time, spread like chance. */
const scatter = (count: number, draw: (random: () => number) => string) => {
  let state = 7;
  const random = () => { state = (state * 16807) % 2147483647; return state / 2147483647; };
  return Array.from({ length: count }, () => draw(random)).join("");
};

export const ARTWORK = {
  light: () => svg('<defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="#f8f4e9"/><stop offset="1" stop-color="#d5e6dd"/></linearGradient></defs><rect width="1024" height="1456" fill="url(#s)"/><circle cx="800" cy="900" r="130" fill="#e9b44c"/><path d="M0 1180 300 900l240 240 200-180 284 300v216H0z" fill="#3f7d63"/><path d="M0 1300q300-150 560-40t464-50v256H0z" fill="#1f4d3d"/>'),
  dark: () => svg('<defs><radialGradient id="s" cx=".7" cy=".75" r=".9"><stop stop-color="#1d5a73"/><stop offset="1" stop-color="#071521"/></radialGradient></defs><rect width="1024" height="1456" fill="url(#s)"/><g fill="none" stroke="#4fc3d9" stroke-width="3" opacity=".7"><circle cx="760" cy="1080" r="120"/><circle cx="760" cy="1080" r="200"/><circle cx="760" cy="1080" r="290"/></g><circle cx="760" cy="1080" r="60" fill="#f0a03c"/>'),
  busy: () => svg(`<rect width="1024" height="1456" fill="#6f8f7c"/>${scatter(1400, (random) => `<ellipse cx="${(random() * 1024).toFixed()}" cy="${(random() * 1456).toFixed()}" rx="${(14 + random() * 46).toFixed()}" ry="${(8 + random() * 20).toFixed()}" transform="rotate(${(random() * 180).toFixed()} 512 728)" fill="${["#10301f", "#2f6b45", "#8fbf6a", "#eef3d4", "#d9a441", "#f7f7f0"][Math.floor(random() * 6)]}"/>`)}`),
  transparent: () => svg('<path d="M1024 760v696H180q60-420 420-520t424-176z" fill="#0f766e" fill-opacity=".9"/><path d="M1024 980v476H420q60-260 300-330t304-146z" fill="#f2c14e" fill-opacity=".8"/><circle cx="250" cy="1240" r="70" fill="#e4572e" fill-opacity=".6"/>'),
  white: () => svg('<rect width="1024" height="1456" fill="#fff"/>'),
} as const;

type ClaudeCall = { system: string; user: string; images: string[]; signal?: AbortSignal };
type ClaudeAnswer = string | { refusal: true } | Error | ((call: ClaudeCall) => string | Promise<string>);

export const stub = {
  role: "admin" as "admin" | "manager",
  signedIn: true,
  /** Assets by organisation and id. */
  assets: new Map<string, Buffer>(),
  /** Answers for Claude, in turn. The last one repeats. */
  claude: [] as ClaudeAnswer[],
  claudeCalls: [] as ClaudeCall[],
  image: null as Buffer | null,
  imageCalls: [] as { prompt: string }[],
  assetReads: [] as unknown[][],
  unexpected: [] as string[],
  reset() {
    Object.assign(stub, { role: "admin", signedIn: true, assets: new Map(), claude: [], claudeCalls: [], image: null, imageCalls: [], assetReads: [], unexpected: [] });
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.OPENAI_API_KEY = "test-key";
  },
};

export async function openRoutes() {
  process.env.DATABASE_URL = "mysql://test:test@127.0.0.1:1/policycraft_test";
  stub.reset();
  const load = createRequire(import.meta.url);
  const cookies = mock.method(load("next/headers"), "cookies", async () => ({ toString: (): string => stub.signedIn ? "fixture=session" : "" }));
  const fetching = mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://api.openai.com/v1/images/generations" && stub.image) {
      stub.imageCalls.push(JSON.parse(String(init?.body)) as { prompt: string });
      return Response.json({ data: [{ b64_json: stub.image.toString("base64") }] });
    }
    stub.unexpected.push(url);
    throw new Error(`Unexpected request: ${url}`);
  });
  const [{ auth, policyCraftTrustedOrigins }, { policyCraftPool }, { getClaudeClient }, cover, textStyle] = await Promise.all([
    import("@/lib/auth"), import("@/lib/db"), import("@/lib/ai/claude"), import("./route"), import("./text-style/route"),
  ]);
  const session = mock.method(auth.api, "getSession", async () => ({ user: { id: "7" } }));
  const execute = policyCraftPool.execute;
  policyCraftPool.execute = (async (sql: string, values: unknown[] = []) => {
    if (sql.includes("FROM users")) return [[{ id: 7, name: "Admin", email: "admin@example.test", org_id: "", active: 1, is_deleted: 0 }], []];
    if (sql.includes("FROM policycraft_user_access")) return [[{ role: stub.role, status: "active" }], []];
    if (sql.includes("FROM policycraft_manager_organizations")) return [[], []];
    if (sql.includes("policycraft_organization_migration_state")) return [[{ marker: "initial_esg_seed_complete" }], []];
    if (sql.includes("FROM policycraft_organizations")) return [[{ id: ORG, source: "esg", esg_org_id: 3, lock_version: 1, profile_json: null, org_code: "NORTH", company_name: "Northstar", is_deleted: 0, expiry_date: null }], []];
    if (sql.startsWith("SELECT") && sql.includes("FROM policycraft_cover_assets")) {
      stub.assetReads.push(values);
      const content = stub.assets.get(`${values[1]}:${values[0]}`);
      return [content ? [{ mime_type: "image/png", width: 1024, height: 1456, content }] : [], []];
    }
    stub.unexpected.push(sql);
    throw new Error(`Unexpected SQL: ${sql}`);
  }) as unknown as Pool["execute"];

  const messages = mock.method(getClaudeClient()!.messages, "create", (async (params: { system: { text: string }[]; messages: { content: { type: string; text?: string; source?: { data: string } }[] }[] }, options?: { signal?: AbortSignal }) => {
    const { content } = params.messages[0];
    const call: ClaudeCall = { system: params.system[0].text, user: content.find((block) => block.type === "text")!.text!, images: content.flatMap((block) => block.source?.data ?? []), signal: options?.signal };
    stub.claudeCalls.push(call);
    const answer = stub.claude.length > 1 ? stub.claude.shift()! : stub.claude[0];
    if (answer === undefined) throw new Error("No answer was prepared for Claude.");
    if (answer instanceof Error) throw answer;
    const usage = { input_tokens: 1, output_tokens: 1 };
    if (typeof answer === "object") return { stop_reason: "refusal", stop_details: { category: "other" }, content: [], usage };
    return { stop_reason: "end_turn", content: [{ type: "text", text: typeof answer === "string" ? answer : await answer(call) }], usage };
  }) as never);

  const origin = policyCraftTrustedOrigins.find(Boolean)!;
  const send = (post: (request: Request) => Promise<Response>, path: string) => (body: unknown, options: { signal?: AbortSignal; headers?: Record<string, string>; query?: string } = {}) => post(new Request(`${origin}/api/policycraft/${path}${options.query ?? `?orgId=${ORG}`}`, {
    method: "POST",
    headers: { origin, "content-type": "application/json", ...options.headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal: options.signal,
  }));
  return {
    generate: send(cover.POST, "ai-cover"),
    letter: send(textStyle.POST, "ai-cover/text-style"),
    close() {
      for (const item of [cookies, fetching, session, messages]) item.mock.restore();
      policyCraftPool.execute = execute;
    },
  };
}

/** Never answers, and gives up when told to, like the real client. */
export const hanging = ({ signal }: ClaudeCall) => new Promise<string>((_, reject) => {
  const stop = () => reject(signal!.reason);
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
});
