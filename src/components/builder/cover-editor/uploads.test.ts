import assert from "node:assert/strict";
import test from "node:test";
import { SEND_BYTES, embed, sendableImage } from "./uploads";

/** A canvas whose copies weigh `bytesPerPixel`, whatever is drawn. */
function fakeCanvas(t: { after: (done: () => void) => void }, bytesPerPixel: number, written = (type: string) => type) {
  const drawn: { width: number; height: number; type: string }[] = [];
  const globals = globalThis as { document?: unknown };
  const before = globals.document;
  globals.document = { createElement: () => {
    const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: () => undefined }), toBlob: (done: (blob: Blob) => void, type: string, quality: number) => {
      drawn.push({ width: canvas.width, height: canvas.height, type });
      done(new Blob([new Uint8Array(Math.round(canvas.width * canvas.height * bytesPerPixel * quality))], { type: written(type) }));
    } };
    return canvas;
  } };
  t.after(() => { globals.document = before; });
  return drawn;
}
const bitmap = { width: 6000, height: 4000 } as ImageBitmap;
const image = (bytes: number, type: string) => new File([new Uint8Array(bytes)], "hills", { type });

test("an image the host lets through is sent as it is", async (t) => {
  const drawn = fakeCanvas(t, 1);
  const file = image(SEND_BYTES, "image/png");
  assert.equal(await sendableImage(file, bitmap), file);
  assert.equal(drawn.length, 0);
});

test("a larger one goes as a copy at the size the server keeps, and stays see-through if it can be", async (t) => {
  const drawn = fakeCanvas(t, 0.2);
  const photo = await sendableImage(image(SEND_BYTES + 1, "image/jpeg"), bitmap);
  assert.deepEqual([photo.name, photo.type], ["hills", "image/jpeg"]);
  const drawing = await sendableImage(image(9_000_000, "image/png"), bitmap);
  assert.equal(drawing.type, "image/webp");
  assert.deepEqual(drawn, [{ width: 3000, height: 2000, type: "image/jpeg" }, { width: 3000, height: 2000, type: "image/webp" }]);
});

test("a copy that is still too heavy is made smaller, and the type is what the browser wrote", async (t) => {
  const drawn = fakeCanvas(t, 1.2, () => "image/png");
  const copy = await sendableImage(image(9_000_000, "image/webp"), bitmap);
  assert.ok(copy.size <= SEND_BYTES);
  assert.equal(copy.type, "image/png");
  assert.equal(drawn.at(-1)?.width, 2400);
});

test("an image that stays too heavy is turned down in words", async (t) => {
  fakeCanvas(t, 9);
  await assert.rejects(sendableImage(image(9_000_000, "image/png"), bitmap), /hills is too large to upload/);
});

test("a copy kept in the policy is a small JPEG, unless something of it is see-through", (t) => {
  const globals = globalThis as { document?: unknown };
  const before = globals.document;
  t.after(() => { globals.document = before; });
  let alpha = 255;
  globals.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage: () => undefined, getImageData: () => ({ data: new Uint8ClampedArray([9, 9, 9, 255, 9, 9, 9, alpha]) }) }), toDataURL: (type: string) => type }) };
  assert.deepEqual([embed(bitmap, "image/jpeg"), embed(bitmap, "image/png"), embed(bitmap, "image/webp")], ["image/jpeg", "image/jpeg", "image/jpeg"]);
  alpha = 254;
  assert.equal(embed(bitmap, "image/png"), "image/png");
});
