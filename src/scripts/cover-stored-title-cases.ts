import { settledComposition } from "../components/builder/cover-editor-state";
import { createAICoverComposition, fallbackAICoverLayout } from "../lib/ai/cover";
import { applyCoverTextStyle, coverTextStyles } from "../lib/cover-text-styles";
import { buildDocumentRenderModel } from "../lib/document-render-model";
import { makeSamplePolicyForType } from "../lib/sample-policies";
import type { CoverComposition, Policy, PolicyType } from "../lib/types";

const TYPES: PolicyType[] = ["environmental", "labour-human-rights", "living-wage", "ethics", "sustainable-procurement"];
const INK = "#17241D";

/** An AI cover saved in one policy and used in another. `before` is how it printed when only its box was kept. */
export type StoredCoverPair = { style: string; from: PolicyType; to: PolicyType; policy: Policy; before: CoverComposition; after: CoverComposition };

export function savedCover(policy: Policy, style: string, assetId = "picture-1"): CoverComposition {
  const layout = fallbackAICoverLayout();
  const elements = layout.elements.map((element) => element.role === "policyTitle" ? { ...element, x: 20, y: 78, width: 128, height: 54 } : element);
  return settledComposition(applyCoverTextStyle(policy, createAICoverComposition(policy, assetId, { ...layout, elements }), style, { colours: { letters: INK, accent: INK, second: INK, behind: "#F5F5F5" } }));
}

export function storedCoverPairs(): StoredCoverPair[] {
  return coverTextStyles.flatMap(({ id }) => TYPES.flatMap((from) => {
    const before = savedCover(makeSamplePolicyForType(from), id);
    return TYPES.filter((to) => to !== from).map((to) => {
      const policy = makeSamplePolicyForType(to);
      return { style: id, from, to, policy, before, after: buildDocumentRenderModel({ ...policy, aiCoverComposition: before, activeCoverVariant: "ai" }).cover.composition! };
    });
  }));
}
