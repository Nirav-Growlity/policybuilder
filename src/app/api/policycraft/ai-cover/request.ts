import { POLICY_PROFILES } from "@/lib/constants";
import type { Policy } from "@/lib/types";

/** Shared by the AI cover routes; a route file may only export its handlers. */

export function isPolicy(value: unknown): value is Policy {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<Policy>;
  const company = candidate.company;
  const declaration = candidate.declaration;
  return typeof candidate.policyType === "string"
    && Object.prototype.hasOwnProperty.call(POLICY_PROFILES, candidate.policyType)
    && !!company && typeof company === "object"
    && typeof company.name === "string"
    && typeof company.industry === "string"
    && !!declaration && typeof declaration === "object"
    && typeof declaration.declaration === "string"
    && typeof declaration.scope === "string"
    && Array.isArray(candidate.standards)
    && Array.isArray(candidate.focusAreas)
    && Array.isArray(candidate.quantitative);
}

/** The body as text, or null as soon as it is longer than `limit` bytes, whatever its header claims. */
export async function readBodyWithin(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") || 0) > limit) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
}
