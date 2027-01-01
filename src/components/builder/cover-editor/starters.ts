import { COVER_BACKGROUND_OVERSCAN, COVER_HEIGHT_MM, COVER_WIDTH_MM, coverDetailElements, coverDetailRowMm } from "@/lib/cover-composition";
import { getPolicyDocumentTheme, getResolvedTypography } from "@/lib/document-themes";
import { pageMarginMm } from "@/lib/page-geometry";
import type { CoverBinding, CoverComposition, CoverElement, CoverImageElement, CoverLogoElement, CoverOverlay, CoverShapeElement, CoverShapeKind, CoverTextContent, CoverTextElement, Policy } from "@/lib/types";
import { roundTo } from "./geometry";
import { newLayerId, without } from "./layers";
import { withPrintedHeight } from "./text-fit";

/** New layers, styled to match the cover they are added to. */

export type TextStarter = "heading" | "subheading" | "body";

const GEOMETRY = { rotation: 0, opacity: 1, zIndex: 0, visible: true, locked: false } as const;
const STARTER_TEXT: Record<TextStarter, string> = { heading: "Add a heading", subheading: "Add a subheading", body: "Add a line of text" };
const MM_PER_PT = 25.4 / 72;

/** Existing title and body text set the tone; the theme is the fallback. */
function voice(composition: CoverComposition, policy: Policy) {
  const { colors } = getPolicyDocumentTheme(policy);
  const typography = getResolvedTypography(policy);
  const texts = composition.elements.filter((element): element is CoverTextElement => element.type === "text" && element.visible);
  const title = texts.find((element) => element.content.kind === "binding" && element.content.binding === "policyTitle") ?? [...texts].sort((a, b) => b.fontSize - a.fontSize)[0];
  const small = texts.filter((element) => element !== title).sort((a, b) => a.fontSize - b.fontSize)[0];
  return {
    margin: pageMarginMm(getPolicyDocumentTheme(policy).pageBorder),
    accent: colors.primary,
    headingFont: title?.fontFamily ?? (typography.headingFontFamily || typography.fontFamily),
    headingColor: title?.color ?? colors.primary,
    bodyFont: small?.fontFamily ?? typography.fontFamily,
    bodyColor: small?.color ?? title?.color ?? colors.ink,
    align: title?.align ?? "left",
    left: title && !title.rotation ? title.x : undefined,
    width: title && !title.rotation ? title.width : undefined,
    shadow: title?.shadow,
    title,
  };
}

/** Nudges a new layer down and across until it no longer sits exactly on another one. */
function clearOf<T extends CoverElement>(composition: CoverComposition, element: T): T {
  let { x, y } = element;
  for (let tries = 0; tries < 20; tries += 1) {
    if (!composition.elements.some((other) => Math.abs(other.x - x) < 1 && Math.abs(other.y - y) < 1)) break;
    x += 5;
    y += 5;
  }
  return { ...element, x: roundTo(x), y: roundTo(y) };
}

function textLayer(policy: Policy, composition: CoverComposition, kind: TextStarter, content: CoverTextContent): CoverTextElement {
  const style = voice(composition, policy);
  const heading = kind !== "body";
  const fontSize = kind === "heading" ? 32 : kind === "subheading" ? 18 : 12;
  const width = Math.min(style.width ?? COVER_WIDTH_MM - style.margin * 2, COVER_WIDTH_MM - style.margin * 2);
  const element: CoverTextElement = {
    ...GEOMETRY,
    id: newLayerId("text"),
    type: "text",
    aspectLocked: false,
    content,
    x: style.left ?? style.margin,
    y: COVER_HEIGHT_MM / 2 - fontSize * MM_PER_PT,
    width,
    height: 1,
    fontFamily: heading ? style.headingFont : style.bodyFont,
    fontSize,
    color: heading ? style.headingColor : style.bodyColor,
    bold: heading,
    italic: false,
    underline: false,
    align: style.align,
    lineHeight: heading ? 1.15 : 1.4,
    letterSpacing: 0,
    ...(style.shadow ? { shadow: style.shadow } : {}),
  };
  return withPrintedHeight(policy, clearOf(composition, element));
}

export function newText(policy: Policy, composition: CoverComposition, kind: TextStarter, text = STARTER_TEXT[kind]): CoverTextElement {
  return textLayer(policy, composition, kind, { kind: "literal", text });
}

const LINKED_PREFIX: Partial<Record<CoverBinding, string>> = {
  documentNumber: "Document no.: ",
  effectiveDate: "Effective date: ",
  revision: "Revision no.: ",
  nextReview: "Next review: ",
};

export function linkedContent(binding: CoverBinding): Extract<CoverTextContent, { kind: "binding" }> {
  const prefix = LINKED_PREFIX[binding];
  return { kind: "binding", binding, ...(prefix ? { prefix } : {}), ...(binding === "effectiveDate" || binding === "nextReview" ? { dateFormat: "short" as const } : {}) };
}

export function newLinkedText(policy: Policy, composition: CoverComposition, binding: CoverBinding): CoverTextElement {
  const kind = binding === "policyTitle" ? "heading" : binding === "companyName" ? "subheading" : "body";
  return textLayer(policy, composition, kind, linkedContent(binding));
}

/** Where a block of detail lines goes: under the title when there is one, else above the bottom margin. */
function detailsStyle(policy: Policy, composition: CoverComposition, rows: number) {
  const style = voice(composition, policy);
  const fontSize = 10.5;
  const lineHeight = 1.5;
  const height = coverDetailRowMm(fontSize, lineHeight) * rows;
  const under = style.title && !style.title.rotation ? style.title.y + style.title.height + 6 : undefined;
  const lowest = COVER_HEIGHT_MM - style.margin - height;
  return {
    x: style.left ?? style.margin,
    y: under !== undefined && under < lowest ? under : lowest,
    width: style.width ?? COVER_WIDTH_MM - style.margin * 2,
    fontFamily: style.bodyFont,
    fontSize,
    lineHeight,
    color: style.bodyColor,
    align: style.align,
    ...(style.shadow ? { shadow: style.shadow } : {}),
  };
}

const showsBinding = (composition: CoverComposition, binding: CoverBinding) =>
  composition.elements.some((element) => element.visible && element.type === "text" && element.content.kind === "binding" && element.content.binding === binding);

/** The effective date and revision number lines this cover does not show yet. */
export function missingDetails(policy: Policy, composition: CoverComposition): CoverTextElement[] {
  const wanted = coverDetailElements(policy, detailsStyle(policy, composition, 2))
    .filter((element) => element.content.kind === "binding" && !showsBinding(composition, element.content.binding));
  const taken = new Set(composition.elements.map((element) => element.id));
  const groupId = wanted.length > 1 ? newLayerId("group") : undefined;
  return wanted.map((element) => ({ ...(groupId ? { ...element, groupId } : without(element, "groupId")), id: taken.has(element.id) ? newLayerId("text") : element.id }));
}

/** Document number, effective date, revision and next review, one per line. */
export function newDetailsBlock(policy: Policy, composition: CoverComposition): CoverTextElement[] {
  const bindings: CoverBinding[] = ["documentNumber", "effectiveDate", "revision", "nextReview"];
  const style = detailsStyle(policy, composition, bindings.length);
  const [template] = coverDetailElements(policy, style);
  const groupId = newLayerId("group");
  const row = coverDetailRowMm(style.fontSize, style.lineHeight);
  const { x, y } = clearOf(composition, { ...template });
  return bindings.map((binding, index) => ({ ...template, id: newLayerId("text"), groupId, x, y: y + row * index, content: linkedContent(binding) }));
}

export function newShape(policy: Policy, composition: CoverComposition, shape: CoverShapeKind): CoverShapeElement {
  const { accent } = voice(composition, policy);
  const size = shape === "line" ? { width: 80, height: 4 } : shape === "ellipse" ? { width: 50, height: 50 } : { width: 70, height: 45 };
  return clearOf(composition, {
    ...GEOMETRY,
    ...size,
    id: newLayerId("shape"),
    type: "shape",
    aspectLocked: false,
    shape,
    x: (COVER_WIDTH_MM - size.width) / 2,
    y: (COVER_HEIGHT_MM - size.height) / 2,
    fill: shape === "line" ? null : accent,
    stroke: shape === "line" ? accent : null,
    strokeWidth: shape === "line" ? 2 : 0,
    cornerRadius: 0,
  });
}

export function newLogo(policy: Policy, composition: CoverComposition): CoverLogoElement {
  const { margin } = voice(composition, policy);
  return clearOf(composition, {
    ...GEOMETRY, id: newLayerId("logo"), type: "logo", aspectLocked: true, x: margin, y: margin, width: 60, height: 20, fit: "contain", focalPoint: { x: 0, y: 50 }, altText: "Company logo",
  });
}

export type PlacedAsset = { assetId: string; name: string; width: number; height: number };

/** Places a picture at a comfortable size, centred on the page or on the given point. */
export function newImage(composition: CoverComposition, asset: PlacedAsset, at?: { x: number; y: number }): CoverImageElement {
  const scale = Math.min(120 / asset.width, 120 / asset.height);
  const width = Math.max(5, roundTo(asset.width * scale));
  const height = Math.max(5, roundTo(asset.height * scale));
  const centre = at ?? { x: COVER_WIDTH_MM / 2, y: COVER_HEIGHT_MM / 2 };
  return clearOf(composition, {
    ...GEOMETRY, id: newLayerId("image"), type: "image", aspectLocked: true, assetId: asset.assetId,
    x: centre.x - width / 2, y: centre.y - height / 2, width, height,
    fit: "cover", focalPoint: { x: 50, y: 50 }, altText: asset.name.replace(/\.[a-z]+$/i, "").slice(0, 180),
  });
}

/** Where the background picture is drawn: a hair larger than the page. */
const PAGE_PICTURE = {
  x: roundTo(-COVER_WIDTH_MM * (COVER_BACKGROUND_OVERSCAN - 1) / 2, 3),
  y: roundTo(-COVER_HEIGHT_MM * (COVER_BACKGROUND_OVERSCAN - 1) / 2, 3),
  width: roundTo(COVER_WIDTH_MM * COVER_BACKGROUND_OVERSCAN, 3),
  height: roundTo(COVER_HEIGHT_MM * COVER_BACKGROUND_OVERSCAN, 3),
};

/** The background picture as a layer that looks the same. */
export function pictureLayer({ assetId, fit, focalPoint }: CoverComposition["background"]): CoverImageElement | null {
  return assetId ? { ...GEOMETRY, ...PAGE_PICTURE, id: newLayerId("image"), type: "image", aspectLocked: true, assetId, fit, focalPoint: { ...focalPoint }, altText: "Cover picture" } : null;
}

/** An even tint over the whole page. Locked, so clicks reach the picture under it. */
export function pageTint({ color, opacity }: CoverOverlay): CoverShapeElement {
  return { ...GEOMETRY, id: newLayerId("shape"), name: "Tint", type: "shape", shape: "rectangle", aspectLocked: false, x: 0, y: 0, width: COVER_WIDTH_MM, height: COVER_HEIGHT_MM, opacity, locked: true, fill: color, stroke: null, strokeWidth: 0, cornerRadius: 0 };
}

export function fillsPage({ x, y, width, height, rotation }: CoverImageElement): boolean {
  return !rotation && x <= 0.1 && y <= 0.1 && x + width >= COVER_WIDTH_MM - 0.1 && y + height >= COVER_HEIGHT_MM - 0.1;
}
