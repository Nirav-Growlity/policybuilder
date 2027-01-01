import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { prepareRunningLogo } from "./running-logo";

const block = (width: number, height: number, background: string) => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();

async function onBackground(background: string, artwork: string) {
  return sharp({ create: { width: 400, height: 200, channels: 3, background } })
    .composite([{ input: await block(200, 60, artwork), left: 100, top: 70 }]).png().toBuffer();
}

test("white margins are cropped, a coloured plate keeps its padding", async () => {
  const white = await prepareRunningLogo({ mime: "image/png", content: await onBackground("#ffffff", "#103060") });
  assert.deepEqual([white.widthPx, white.heightPx], [200, 60]);
  const plate = await prepareRunningLogo({ mime: "image/png", content: await onBackground("#103060", "#ffffff") });
  assert.deepEqual([plate.widthPx, plate.heightPx], [400, 200]);
});

test("a JPEG turned by EXIF is stored upright with matching proportions", async () => {
  const content = await sharp(await onBackground("#103060", "#ffffff")).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const logo = await prepareRunningLogo({ mime: "image/jpeg", content });
  const stored = await sharp(logo.content).metadata();
  assert.deepEqual([logo.widthPx, logo.heightPx], [200, 400]);
  assert.deepEqual([stored.width, stored.height, stored.orientation ?? 1], [200, 400, 1]);
});

test("pale artwork on white is not cropped away", async () => {
  const content = await sharp({ create: { width: 400, height: 200, channels: 3, background: "#ffffff" } })
    .composite([{ input: await block(200, 60, "#103060"), left: 100, top: 40 }, { input: await block(200, 20, "#e6e6e6"), left: 100, top: 120 }]).png().toBuffer();
  for (const source of [{ mime: "image/png", content }, { mime: "image/jpeg", content: await sharp(content).jpeg({ quality: 85 }).toBuffer() }]) {
    const logo = await prepareRunningLogo(source);
    assert.ok(Math.abs(logo.heightPx - 100) <= 4 && Math.abs(logo.widthPx - 200) <= 4, `${source.mime} ${logo.widthPx}x${logo.heightPx}`);
  }
});
