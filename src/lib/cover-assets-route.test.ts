import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { crc32 } from "node:zlib";
import { after, before, beforeEach, mock, test } from "node:test";
import type { Pool } from "mysql2/promise";
import sharp from "sharp";

// The real upload handler with real image bytes. The session and the storage are
// stand-ins, and the address below leads nowhere, so no database is touched.
process.env.DATABASE_URL = "mysql://test:test@127.0.0.1:1/policycraft_test";
const require = createRequire(import.meta.url);

type Stored = { mimeType: string; width: number; height: number; byteSize: number; content: Buffer };
let stored: Stored[] = [];
let unexpected: string[] = [];
let POST: (request: Request) => Promise<Response>;
let origin: string;
const restore: (() => void)[] = [];

before(async () => {
  const cookies = mock.method(require("next/headers"), "cookies", async () => ({ toString: (): string => "fixture=session" }));
  const [{ auth, policyCraftTrustedOrigins }, { policyCraftPool }, route] = await Promise.all([import("./auth"), import("./db"), import("../app/api/policycraft/cover-assets/route")]);
  const session = mock.method(auth.api, "getSession", async () => ({ user: { id: "7" } }));
  const execute = policyCraftPool.execute;
  policyCraftPool.execute = (async (sql: string, values: unknown[] = []) => {
    if (sql.includes("FROM users")) return [[{ id: 7, name: "Admin", email: "admin@example.test", org_id: "", active: 1, is_deleted: 0 }], []];
    if (sql.includes("FROM policycraft_user_access")) return [[{ role: "admin", status: "active" }], []];
    if (sql.includes("policycraft_organization_migration_state")) return [[{ marker: "initial_esg_seed_complete" }], []];
    if (sql.includes("FROM policycraft_organizations")) return [[{ id: 11, source: "esg", esg_org_id: 3, lock_version: 1, profile_json: null, org_code: "NORTH", company_name: "Northstar", is_deleted: 0, expiry_date: null }], []];
    if (sql.includes("SUM(byte_size)")) return [[{ total: 0 }], []];
    if (sql.startsWith("SELECT") && sql.includes("FROM policycraft_cover_assets")) return [[], []];
    if (sql.startsWith("INSERT INTO policycraft_cover_assets")) {
      const [, , , mimeType, width, height, byteSize, , content] = values as [string, number, number, string, number, number, number, string, Buffer];
      stored.push({ mimeType, width, height, byteSize, content });
      return [{ affectedRows: 1 }, []];
    }
    unexpected.push(sql);
    throw new Error(`Unexpected SQL: ${sql}`);
  }) as unknown as Pool["execute"];
  restore.push(() => cookies.mock.restore(), () => session.mock.restore(), () => { policyCraftPool.execute = execute; });
  POST = route.POST;
  origin = policyCraftTrustedOrigins.find(Boolean)!;
});
after(() => restore.forEach((undo) => undo()));
beforeEach(() => { stored = []; unexpected = []; });

const upload = async (content: Buffer, type: string) => {
  const body = new FormData();
  body.append("file", new File([new Uint8Array(content)], "picture", { type }));
  const response = await POST(new Request(`${origin}/api/policycraft/cover-assets?orgId=11`, { method: "POST", headers: { origin }, body }));
  const payload = await response.json();
  assert.deepEqual(unexpected, []);
  return { status: response.status, payload };
};
/** Noise does not compress, so it behaves like a detailed photo. */
const noise = (width: number, height: number, channels: 3 | 4) => sharp(randomBytes(width * height * channels), { raw: { width, height, channels } });
const flat = (alpha: number) => sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 65, g: 134, b: 243, alpha } } });

async function storedAs(format: "jpeg" | "png", width: number, height: number) {
  assert.equal(stored.length, 1);
  const [asset] = stored;
  const found = await sharp(asset.content).metadata();
  assert.equal(found.format, format, "the stored bytes");
  assert.equal(asset.mimeType, `image/${format}`, "the stored type");
  assert.deepEqual([found.width, found.height, asset.width, asset.height], [width, height, width, height]);
  assert.equal(asset.byteSize, asset.content.byteLength);
  return found;
}

test("an opaque photo saved as PNG is stored as a much smaller JPEG", async () => {
  const input = await noise(900, 700, 3).png().toBuffer();
  const { status, payload } = await upload(input, "image/png");
  assert.equal(status, 201);
  assert.equal(payload.asset.mimeType, "image/jpeg");
  await storedAs("jpeg", 900, 700);
  assert.ok(stored[0].byteSize < input.byteLength * 0.7, `${stored[0].byteSize} of ${input.byteLength}`);
});

test("an opaque drawing keeps its sharp edges as PNG", async () => {
  assert.equal((await upload(await flat(1).png().toBuffer(), "image/png")).status, 201);
  await storedAs("png", 400, 300);
});

test("a see-through PNG stays PNG and see-through, however large", async () => {
  const input = await noise(900, 700, 4).png().toBuffer();
  assert.ok(input.byteLength > 600 * 1024);
  const { status, payload } = await upload(input, "image/png");
  assert.equal(status, 201);
  assert.equal(payload.asset.mimeType, "image/png");
  assert.equal((await storedAs("png", 900, 700)).hasAlpha, true);
  assert.equal((await sharp(stored[0].content).stats()).isOpaque, false);
});

test("a JPEG stays JPEG, upright and at most 3000 px", async () => {
  const input = await sharp({ create: { width: 4000, height: 2000, channels: 3, background: "#4186f3" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  assert.equal((await upload(input, "image/jpeg")).status, 201);
  await storedAs("jpeg", 1500, 3000);
});

test("WebP becomes a format every export can read", async (context) => {
  await context.test("opaque as JPEG", async () => {
    assert.equal((await upload(await noise(300, 200, 3).webp().toBuffer(), "image/webp")).status, 201);
    await storedAs("jpeg", 300, 200);
  });
  stored = [];
  await context.test("see-through as PNG", async () => {
    assert.equal((await upload(await flat(0.5).webp().toBuffer(), "image/webp")).status, 201);
    assert.equal((await storedAs("png", 400, 300)).hasAlpha, true);
  });
});

test("a file over 10 MB is refused with the limit, and nothing is stored", async () => {
  const { status, payload } = await upload(Buffer.alloc(10 * 1024 * 1024 + 1), "image/png");
  assert.equal(status, 400);
  assert.match(payload.error, /smaller than 10 MB/);
  assert.equal(stored.length, 0);
});

test("a small file with a gigantic picture is refused before it is unpacked", async () => {
  // Only the size in the header is changed, so unpacking it would fail with the other message.
  const huge = Buffer.from(await flat(0.5).png().toBuffer());
  huge.writeUInt32BE(15_000, 16);
  huge.writeUInt32BE(15_000, 20);
  huge.writeUInt32BE(crc32(huge.subarray(12, 29)), 29);
  const { status, payload } = await upload(huge, "image/png");
  assert.equal(status, 400);
  assert.match(payload.error, /120 megapixels/);
  assert.equal(stored.length, 0);
});

test("a large picture is unpacked only once", async () => {
  const input = await sharp({ create: { width: 5000, height: 4000, channels: 4, background: { r: 65, g: 134, b: 243, alpha: 0.5 } } }).png().toBuffer();
  const start = performance.now();
  await sharp(input).resize(3000).raw().toBuffer();
  const once = performance.now() - start;
  assert.equal((await upload(input, "image/png")).status, 201);
  const took = performance.now() - start - once;
  assert.equal((await storedAs("png", 3000, 2400)).hasAlpha, true);
  assert.ok(took < once * 4 + 1500, `${took.toFixed(0)} ms, ${once.toFixed(0)} ms for unpacking`);
});

test("a broken or mislabelled file is refused, and nothing is stored", async () => {
  const log = mock.method(console, "error", () => undefined);
  try {
    const whole = await noise(300, 200, 3).png().toBuffer();
    for (const content of [whole.subarray(0, whole.byteLength / 2), Buffer.from("not a picture")]) {
      const { status, payload } = await upload(content, "image/png");
      assert.equal(status, 400);
      assert.equal(payload.error, "The image could not be processed.");
    }
    const { status, payload } = await upload(Buffer.from("notes"), "text/plain");
    assert.equal(status, 400);
    assert.match(payload.error, /PNG, JPEG, or WebP/);
  } finally {
    log.mock.restore();
  }
  assert.equal(stored.length, 0);
});

test("an upload from another site is refused", async () => {
  const body = new FormData();
  body.append("file", new File(["x"], "picture", { type: "image/png" }));
  const response = await POST(new Request(`${origin}/api/policycraft/cover-assets`, { method: "POST", headers: { origin: "https://elsewhere.example" }, body }));
  assert.equal(response.status, 403);
});
