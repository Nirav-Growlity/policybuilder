import { COVER_HEIGHT_MM, COVER_WIDTH_MM, STANDARD_COVER_DETAILS, coverDetailElements, coverTextFit, coverTextValue, getCoverBindingValue, normalizeCoverComposition, withCompanyBrand } from "./cover-composition";
import { drawnCoverTextRows, measureCoverTextMm, resolveCoverTextLayout } from "./cover-renderer";
import { buildDocumentRenderModel, getRunningHeaderBrand, projectLegacyCover, standardCoverInsetMm } from "./document-render-model";
import { coverTitleWidthMm } from "./cover-title-width";
import { knownLogoSize } from "./logo-artwork";
import { withTitleInPlace } from "./stored-cover-title";
import type { CoverComposition, CoverElement, CoverTextElement, Policy } from "./types";

const PX = 25.4 / 96;
const round = (value: number) => Math.round(value * 100) / 100;

/** Layers old covers were generated with and never printed. Bringing them back would only clutter the layer list. */
const GENERATED_METADATA_ID = /^(?:ai-)?cover-(?:metadata|document-?number|effective-?date|revision|next-?review)(?:-?(?:label|rule|divider|backdrop))?$/i;

/**
 * The one conversion to an authored cover, which prints exactly what it holds.
 * - no composition: the standard cover, laid out as absolute layers
 * - an AI or older cover: what it prints today, with layers it dropped kept as hidden ones,
 *   the thin edge behind AI lettering, and no page border, which its picture has always hidden
 * - an authored cover: itself, normalised; one that is still as generated gets the current brand,
 *   and a title made for other words gets the size that fits these
 */
export function toAuthoredCover(policy: Policy, composition?: CoverComposition): CoverComposition {
  const source = normalizeCoverComposition(composition);
  if (!source) return standardCover(policy);
  if (source.authored) return withTitleInPlace(policy, withCompanyBrand(policy, source));

  const projected = projectLegacyCover(policy, source);
  const isAI = source.sourceTemplateId === "ai-generated";
  const printed = projected.elements.map((element): CoverElement => {
    if (element.type === "text") return authoredText(policy, element, source);
    if (element.type !== "logo" || element.assetId !== policy.company.companyLogo) return element;
    // The projection copied the company logo in. Without the copy the layer keeps following it.
    return { ...element, assetId: undefined };
  });
  const printedIds = new Set(printed.map((element) => element.id));
  const hidden = source.elements.flatMap((element): CoverElement[] => {
    if (GENERATED_METADATA_ID.test(element.id)) return [];
    const layer = element.type === "text" ? authoredText(policy, element, source) : element;
    if (!printedIds.has(element.id)) return [{ ...layer, visible: false }];
    // Printing links the title and brand to the policy. Wording typed over them is kept beside them.
    const replacement = printed.find((item) => item.id === element.id);
    if (element.type !== "text" || element.content.kind !== "literal" || replacement?.type !== "text" || replacement.content.kind !== "binding") return [];
    const typed = element.content.text.trim();
    if (!typed || typed === getCoverBindingValue(policy, replacement.content.binding)) return [];
    return [{ ...layer, id: `${element.id.slice(0, 70)}-original`, visible: false }];
  });

  return authored({
    ...projected,
    pageBorder: false,
    elements: [...printed, ...hidden].map((element) => isAI && element.type === "text" ? { ...element, shadow: "edge" } : element),
  });
}

function authored(composition: CoverComposition): CoverComposition {
  return normalizeCoverComposition({ ...composition, authored: true })!;
}

/** Authored text never shrinks, so the size the old cover shrank to is written down. */
function authoredText(policy: Policy, element: CoverTextElement, source: CoverComposition): CoverTextElement {
  const layout = resolveCoverTextLayout(coverTextValue(policy, element), element, source);
  const fontSize = layout.presentation.fontSize < element.fontSize ? Math.floor(layout.presentation.fontSize * 100) / 100 : element.fontSize;
  // The projection can push a tall title box off the page, where an authored layer may not have its centre.
  const height = element.rotation ? element.height : Math.min(element.height, Math.max(layout.contentHeightMm, (COVER_HEIGHT_MM - element.y) * 2));
  const { bold, fontSize: size, letterSpacing } = layout.presentation;
  const { lines } = drawnCoverTextRows(element, layout, printedWidth({ ...element, bold, fontSize: size, letterSpacing }));
  return withPrintedLines(policy, { ...element, fontSize, height }, lines);
}

/** How wide the PDF draws a text of this element. Titles are kerned there, which can fit one in a line that is too narrow by the letters alone. */
const printedWidth = (element: CoverTextElement) => (text: string) =>
  coverTitleWidthMm(text, element, element.fontSize) ?? measureCoverTextMm(text, element, element.fontSize, element.letterSpacing);

/** The element breaking where it prints. No width gives two short lines in a row, such as "Rights" above "Policy", so those are written down. */
function withPrintedLines(policy: Policy, element: CoverTextElement, lines: string[]): CoverTextElement {
  const opened = withLines(policy, element, lines);
  return hasLines(policy, opened, lines) ? opened : { ...opened, keptLines: { lines, fit: coverTextFit(coverTextValue(policy, opened), opened) } };
}

const hasLines = (policy: Policy, element: CoverTextElement, lines: string[]) =>
  resolveCoverTextLayout(coverTextValue(policy, element), element, { sourceTemplateId: "", authored: true }).lines.join("\n") === lines.join("\n");

/** Where measuring the font would move a line break, the box gets the width that keeps it, if there is one. */
function withLines(policy: Policy, element: CoverTextElement, lines: string[]): CoverTextElement {
  if (hasLines(policy, element, lines)) return element;
  const longest = Math.max(...lines.map((line) => measureCoverTextMm(line, element, element.fontSize, element.letterSpacing)));
  const width = Math.min(COVER_WIDTH_MM, Math.ceil(longest * 100 + 1) / 100);
  const shift = (element.width - width) * (element.align === "right" ? 1 : element.align === "center" ? 0.5 : 0);
  // A turned box would swing round its new centre, so it moves with its text.
  const swing = (element.width - width) / 2 - shift;
  const angle = element.rotation * Math.PI / 180;
  const resized = { ...element, width, x: round(element.x + shift + swing * (1 - Math.cos(angle))), y: round(element.y - swing * Math.sin(angle)) };
  return hasLines(policy, resized, lines) ? resized : element;
}

/** The lines of a heading under `text-wrap: balance`: no more lines than needed, evened out. */
function balancedLines(policy: Policy, element: CoverTextElement): string[] {
  const value = coverTextValue(policy, element);
  const layout = resolveCoverTextLayout(value, element, { sourceTemplateId: "", authored: true });
  const widthOf = printedWidth(element);
  const linesAt = (width: number) => drawnCoverTextRows({ ...element, width }, { ...layout, lines: [value] }, widthOf).lines;
  const lines = linesAt(element.width);
  // Narrower than its longest word, the box would split that word without adding a line.
  let low = Math.max(...value.split(/\s+/).map(widthOf)) + 0.01;
  if (lines.length < 2 || low >= element.width) return lines;
  let high = element.width;
  if (linesAt(low).length === lines.length) return linesAt(low);
  while (high - low > 0.1) {
    const middle = (low + high) / 2;
    if (linesAt(middle).length > lines.length) low = middle;
    else high = middle;
  }
  return linesAt(high);
}

/** The standard cover (`.policy-cover-simplified`) as absolute layers, placed where the PDF prints them. */
function standardCover(policy: Policy): CoverComposition {
  const { theme, typography, featureImage } = buildDocumentRenderModel({ ...policy, coverComposition: undefined, aiCoverComposition: undefined });
  const hasLogo = getRunningHeaderBrand(policy.company).kind === "logo";
  const { top, side: inset } = standardCoverInsetMm(theme, hasLogo);
  const width = COVER_WIDTH_MM - inset * 2;
  const layer = { rotation: 0, opacity: 1, visible: true, locked: false };
  const text = { ...layer, italic: false, underline: false, align: "left" as const, letterSpacing: 0 };
  const elements: CoverElement[] = [];
  let y = top;

  if (featureImage?.placement === "cover") {
    const opacity = { "full-bleed-cover": 0.42, "section-led": 0.17 }[theme.layout.imageTreatment as string] ?? 0.22;
    elements.push({ ...layer, id: "cover-feature-image", type: "image", assetId: featureImage.dataUrl, x: inset, y, width, height: 52, opacity, zIndex: 0, fit: "cover", focalPoint: { ...featureImage.focalPosition }, altText: featureImage.altText });
    y += 62;
  }

  // The title follows the logo as it is drawn: at most 38% wide and 64 px tall, never enlarged.
  const logo = hasLogo ? knownLogoSize(policy.company.companyLogo) : undefined;
  const logoScale = logo ? Math.min(1, width * 0.38 / (logo.width * PX), 64 / logo.height) : 1;
  const logoWidth = logo ? logo.width * PX * logoScale : width * 0.38;
  const logoHeight = (logo ? logo.height * logoScale : 64) * PX;
  const brandHeight = hasLogo ? Math.max(34 * PX, logoHeight) : 34 * PX;
  elements.push(hasLogo
    ? { ...layer, id: "cover-logo", type: "logo", x: inset, y, width: round(logoWidth), height: round(logoHeight), zIndex: 1, fit: "contain", focalPoint: { x: 0, y: 0 }, altText: "Company logo", trim: true }
    : { ...text, id: "cover-company-name", type: "text", x: inset, y, width, height: round(brandHeight), zIndex: 1, content: { kind: "binding", binding: "companyName" }, fontFamily: typography.fontFamily, fontSize: 10.5, color: theme.colors.primary, bold: true, lineHeight: typography.lineSpacing });
  y += brandHeight + 42 * PX;

  let title: CoverTextElement = { ...text, id: "cover-policy-title", type: "text", x: inset, y, width, height: 1, zIndex: 2, content: { kind: "binding", binding: "policyTitle" }, fontFamily: typography.headingFontFamily || typography.fontFamily, fontSize: Math.min(96, round(typography.headingSize * 2.65)), color: theme.colors.primary, bold: true, lineHeight: 1.04 };
  title = withPrintedLines(policy, title, balancedLines(policy, title));
  title.height = round(resolveCoverTextLayout(coverTextValue(policy, title), title, { sourceTemplateId: theme.id, authored: true }).contentHeightMm);
  elements.push(title);
  y += title.height + STANDARD_COVER_DETAILS.marginTopPx * PX;

  elements.push(...coverDetailElements(policy, {
    x: inset, y, width, zIndex: 3, align: "left",
    fontFamily: typography.fontFamily, fontSize: STANDARD_COVER_DETAILS.fontSizePx * 0.75, lineHeight: STANDARD_COVER_DETAILS.lineHeight, color: theme.colors.muted,
  }));

  return authored({
    schemaVersion: 1,
    sourceTemplateId: theme.id,
    background: { color: theme.colors.paper, fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: elements.map((element) => ({ ...element, x: round(element.x), y: round(element.y), width: round(element.width) })),
  });
}
