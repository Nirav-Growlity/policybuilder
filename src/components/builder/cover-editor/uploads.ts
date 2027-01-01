import type { PolicyCraftWorkspaceScope } from "@/lib/policycraft-access-types";
import { policyCraftUrl } from "@/lib/policycraft-client-scope";
import type { PlacedAsset } from "./starters";

const MAX_BYTES = 10 * 1024 * 1024;
/** Sent as it is up to here: the host turns down requests over 4.5 MB before the app sees them. */
export const SEND_BYTES = 4 * 1024 * 1024;
/** Longest side and quality of the copies tried for a larger file. The server keeps 3000 px at most. */
const SMALLER_COPIES = [[3000, 0.9], [3000, 0.8], [2400, 0.8], [1600, 0.8]] as const;
const FALLBACK_EDGE_PX = 1600;
export const IMAGE_TYPES = "image/png,image/jpeg,image/webp";

export function imageProblem(file: File): string | null {
  if (!IMAGE_TYPES.split(",").includes(file.type)) return `${file.name || "This file"} is not a PNG, JPEG or WebP image.`;
  if (file.size > MAX_BYTES) return `${file.name || "This image"} is larger than 10 MB.`;
  return null;
}

/** The upload endpoint could not be reached, as opposed to turning the file down. */
class UploadUnavailable extends Error {}

async function store(file: File, scope: PolicyCraftWorkspaceScope | null): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  let response: Response;
  try {
    response = await fetch(policyCraftUrl("/api/policycraft/cover-assets", scope), { method: "POST", body: form, cache: "no-store" });
  } catch {
    throw new UploadUnavailable();
  }
  if ([404, 502, 503, 504].includes(response.status)) throw new UploadUnavailable();
  const body = await response.json().catch(() => ({})) as { asset?: { id?: string }; error?: string };
  if (!response.ok || !body.asset?.id) throw new Error(body.error || "The image could not be uploaded.");
  return body.asset.id;
}

function draw(bitmap: ImageBitmap, edge: number): HTMLCanvasElement {
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The image could not be read.");
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** The file itself, or a copy of a large one that is small enough to send. */
export async function sendableImage(file: File, bitmap: ImageBitmap): Promise<File> {
  if (file.size <= SEND_BYTES) return file;
  // WebP keeps see-through parts. A browser that cannot write it gives a PNG instead.
  const type = file.type === "image/jpeg" ? "image/jpeg" : "image/webp";
  for (const [edge, quality] of SMALLER_COPIES) {
    const canvas = draw(bitmap, edge);
    const copy = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    if (copy && copy.size <= SEND_BYTES) return new File([copy], file.name, { type: copy.type });
  }
  throw new Error(`${file.name || "This image"} is too large to upload. Save it smaller and try again.`);
}

/** A smaller copy that can live inside the policy itself. A photo as PNG is ten times larger, and two of them are more than a policy can be saved with. */
export function embed(bitmap: ImageBitmap, type: string): string {
  const canvas = draw(bitmap, FALLBACK_EDGE_PX);
  const opaque = type === "image/jpeg" || canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data.every((value, index) => index % 4 !== 3 || value === 255);
  return opaque ? canvas.toDataURL("image/jpeg", 0.85) : canvas.toDataURL("image/png");
}

/** Stores an image as a cover asset. Without a server it is kept in the policy, scaled down. */
export async function uploadCoverImage(file: File, scope: PolicyCraftWorkspaceScope | null): Promise<PlacedAsset & { embedded: boolean }> {
  const problem = imageProblem(file);
  if (problem) throw new Error(problem);
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error(`${file.name || "This image"} could not be read.`);
  const asset = { name: file.name || "Image", width: bitmap.width, height: bitmap.height };
  try {
    return { ...asset, assetId: await store(await sendableImage(file, bitmap), scope), embedded: false };
  } catch (cause) {
    if (!(cause instanceof UploadUnavailable)) throw cause;
    return { ...asset, assetId: embed(bitmap, file.type), embedded: true };
  } finally {
    bitmap.close();
  }
}
