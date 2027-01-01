import { NextResponse } from "next/server";
import sharp from "sharp";
import { getPolicyCraftAuthResult, parsePolicyCraftOrganizationSelector, policyCraftMutationFailure } from "@/lib/policycraft-auth";
import { createCoverAsset } from "@/lib/cover-repository";

const ALLOWED = new Set(["image/png", "image/jpeg", "image/webp"]);

/** An opaque PNG above this size is a photo; drawings compress well and keep their sharp edges as PNG. */
const PHOTO_PNG_BYTES = 600 * 1024;

/** More than any phone camera takes. A small file can hold a picture that needs gigabytes once it is unpacked. */
const MAX_PIXELS = 120_000_000;

class CoverImageTooLargeError extends Error {}

/** Photos are many times smaller as JPEG. Anything see-through stays PNG. */
async function prepareCoverImage(input: Buffer, type: string) {
  const { width = 0, height = 0 } = await sharp(input, { limitInputPixels: false }).metadata();
  if (width * height > MAX_PIXELS) throw new CoverImageTooLargeError();
  // Unpacked once: everything after this works on the small picture.
  const { data, info } = await sharp(input, { limitInputPixels: MAX_PIXELS }).rotate().resize({ width: 3000, height: 3000, fit: "inside", withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  const image = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
  const opaque = info.channels % 2 === 1 || isOpaque(data, info.channels);
  const png = opaque && type !== "image/png" ? null : await image.clone().png().toBuffer({ resolveWithObject: true });
  if (png && (!opaque || png.data.byteLength < PHOTO_PNG_BYTES)) return { ...png, mimeType: "image/png" };
  return { ...await image.clone().jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true }), mimeType: "image/jpeg" };
}

/** Alpha is the last channel. */
function isOpaque(data: Buffer, channels: number): boolean {
  for (let index = channels - 1; index < data.length; index += channels) if (data[index] !== 255) return false;
  return true;
}

export async function POST(request: Request) {
  const invalid = policyCraftMutationFailure(request, "multipart");
  if (invalid) return invalid;
  const selector = parsePolicyCraftOrganizationSelector(new URL(request.url).searchParams.get("orgId"));
  if (selector.provided && !selector.valid) return NextResponse.json({ error: "orgId must be a positive integer." }, { status: 400 });
  const { auth, response } = await getPolicyCraftAuthResult({ ...(selector.provided ? { organizationId: selector.organizationId } : {}), operation: "write" });
  if (!auth) return response || NextResponse.json({ error: "Organization access denied." }, { status: 403 });
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File) || !ALLOWED.has(file.type) || file.size > 10 * 1024 * 1024) return NextResponse.json({ error: "Use a PNG, JPEG, or WebP image smaller than 10 MB." }, { status: 400 });
  try {
    const { data, info, mimeType } = await prepareCoverImage(Buffer.from(await file.arrayBuffer()), file.type);
    const asset = await createCoverAsset(auth, data, mimeType, info.width || 1, info.height || 1);
    return NextResponse.json({ asset }, { status: 201 });
  } catch (error) {
    if (error instanceof CoverImageTooLargeError) return NextResponse.json({ error: "The image has too many pixels. Use one with at most 120 megapixels." }, { status: 400 });
    console.error("Cover asset processing failed", error);
    return NextResponse.json({ error: "The image could not be processed." }, { status: 400 });
  }
}
