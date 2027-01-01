import { toAuthoredCover } from "@/lib/authored-cover";
import { getCoverBindingValue } from "@/lib/cover-composition";
import type { CoverComposition, Policy } from "@/lib/types";
import type { CoverDoc, CoverSlot } from "../cover-editor-state";
import { withPrintedHeight } from "./text-fit";

/** Text frames as tall as the text prints, so what is selected is what is seen. From here on the layout is the user's, for this title. */
export function withPrintedText(policy: Policy, cover: CoverComposition): CoverComposition {
  return { ...cover, titled: getCoverBindingValue(policy, "policyTitle"), elements: cover.elements.map((element) => withPrintedHeight(policy, element)) };
}

/** The cover the template draws. Nothing is saved for it, except in the place of an AI cover: that never touches the user's own cover. */
export function standardDoc(policy: Policy, slot: CoverSlot = "manual"): CoverDoc {
  return { slot, standard: slot === "manual", composition: withPrintedText(policy, toAuthoredCover(policy)) };
}
