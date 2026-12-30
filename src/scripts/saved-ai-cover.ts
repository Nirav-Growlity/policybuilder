import type { CoverComposition } from "../lib/types";

/**
 * An AI cover as it was saved before AI covers had text styles, for tests and
 * the output check. Covers like this are in the database and must go on
 * printing the same, so do not build this one with the current code.
 */
export function savedAICover(assetId: string, { logo = false, titleColor = "#FFFFFF", titleFont = "Fraunces" } = {}): CoverComposition {
  const layer = { rotation: 0, opacity: 1, visible: true, locked: false, aspectLocked: false } as const;
  const words = { ...layer, type: "text", color: "#FFFFFF", bold: false, italic: false, underline: false, align: "left", letterSpacing: 0 } as const;
  const detail = { ...words, groupId: "cover-details", x: 24, width: 126, height: 5.73, fontFamily: "Public Sans", fontSize: 12, lineHeight: 1.35 };
  return {
    schemaVersion: 1, sourceTemplateId: "ai-generated",
    background: { color: "#FFFFFF", assetId, fit: "contain", focalPoint: { x: 50, y: 50 } },
    elements: [
      { ...words, id: "ai-cover-policyTitle", x: 24, y: 78, width: 126, height: 64, zIndex: 13, content: { kind: "binding", binding: "policyTitle" }, fontFamily: titleFont, fontSize: 32, color: titleColor, bold: true, lineHeight: 1.08 },
      { ...detail, id: "cover-effective-date", y: 95.19200000000001, zIndex: 14, content: { kind: "binding", binding: "effectiveDate", prefix: "Effective date: ", dateFormat: "short" } },
      { ...detail, id: "cover-revision", y: 100.92200000000001, zIndex: 15, content: { kind: "binding", binding: "revision", prefix: "Revision no.: " } },
      logo
        ? { ...layer, id: "ai-cover-logo", type: "logo", x: 24, y: 24, width: 112, height: 25, zIndex: 12, aspectLocked: true, fit: "contain", focalPoint: { x: 50, y: 50 }, altText: "Company logo" }
        : { ...words, id: "ai-cover-companyName", x: 24, y: 24, width: 112, height: 25, zIndex: 15, content: { kind: "binding", binding: "companyName" }, fontFamily: "Public Sans", fontSize: 12, bold: true, lineHeight: 1.2 },
    ],
  };
}
