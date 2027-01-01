import type { CoverElement, CoverTextContent, CoverTextElement, Policy } from "../types";

export type CoverTextColours = {
  letters: string;
  accent: string;
  second: string;
  /** The colour under the title. */
  behind: string;
};

/** In the units `CoverElement` uses: millimetres from the page's top-left corner. */
export type CoverTextBox = { x: number; y: number; width: number; height: number };

export type CoverTextStyleInput = {
  policy: Policy;
  /** The two halves of the title. A one-word title is all in `last`, and `lead` prints nothing. */
  title: { lead: CoverTextContent; last: CoverTextContent };
  colours: CoverTextColours;
  box: CoverTextBox;
  align: CoverTextElement["align"];
};

export type CoverTextStyle = {
  id: string;
  /** What the user sees. */
  name: string;
  /** One line for an AI model: when this style fits. */
  suits: string;
  build(input: CoverTextStyleInput): CoverElement[];
};
