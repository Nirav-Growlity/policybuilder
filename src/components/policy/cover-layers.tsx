import { useId, type CSSProperties, type SyntheticEvent } from "react";
import { COVER_BACKGROUND_OVERSCAN, COVER_HEIGHT_MM, COVER_SOFT_SHADOW, COVER_TEXT_EDGE, COVER_WIDTH_MM, coverAssetIdFromReference, coverTextValue, type getCoverTextPresentation } from "@/lib/cover-composition";
import { coverFallbackFont, coverGradientLine, coverHighlightBands, coverLineGradientEm, coverShapeGeometry, resolveCoverTextLayout } from "@/lib/cover-renderer";
import { trimLogoImage, trimmedLogoSource } from "@/lib/logo-artwork";
import type { PolicyCraftWorkspaceScope } from "@/lib/policycraft-access-types";
import { policyCraftScopedUrl } from "@/lib/policycraft-scope-utils";
import type { CoverComposition, CoverElement, CoverGradient, CoverImageElement, CoverLogoElement, CoverOverlay, CoverShapeElement, CoverTextElement, Policy } from "@/lib/types";

/**
 * Draws covers for the preview, the thumbnails and the editor canvas. Every
 * style is inline, so it looks the same with or without the preview stylesheet.
 * Sizes are in `cqw`: the page must set `container-type: inline-size`.
 */

type CoverAssetProps = { assetScope?: PolicyCraftWorkspaceScope | null; thumbnail?: boolean };

/** The URL that shows a cover asset id, asset endpoint URL, public path or data URL. */
export function coverAssetSource(reference: string | undefined, scope?: PolicyCraftWorkspaceScope | null, thumbnail = false): string | undefined {
  if (!reference) return undefined;
  const assetId = coverAssetIdFromReference(reference);
  if (!assetId || assetId.startsWith("data:")) return assetId;
  if (/^(?:https?:)?\/\//i.test(reference)) return reference;
  if (reference.startsWith("/") && !reference.startsWith("/api/policycraft/cover-assets/")) return thumbnail ? thumbnailUrl(reference) : reference;
  const path = `/api/policycraft/cover-assets/${encodeURIComponent(assetId)}`;
  const source = !scope ? (reference.startsWith("/") ? reference : path) : policyCraftScopedUrl(path, scope.organizationId);
  return thumbnail ? thumbnailUrl(source) : source;
}

function thumbnailUrl(source: string): string {
  if (!source.startsWith("/api/policycraft/")) return source;
  const url = new URL(source, "https://policycraft.invalid");
  url.searchParams.set("thumb", "1");
  return `${url.pathname}${url.search}`;
}

/** A picture that cannot be loaded shows nothing, instead of the browser's broken image. */
const hideBroken = (event: SyntheticEvent<HTMLImageElement>) => { event.currentTarget.style.visibility = "hidden"; };

const mm = (value: number) => `${value / COVER_WIDTH_MM * 100}cqw`;
const pt = (value: number) => mm(value * (25.4 / 72));

/** Unquoted names such as Source Sans 3 are invalid CSS, because a word starts with a digit. */
function cssFontFamily(family: string): string {
  return family.split(" ").every((word) => /^[a-z_-][\w-]*$/i.test(word)) ? family : JSON.stringify(family.replaceAll('"', ""));
}

/** The `font-family` of authored cover text: its font, then the one that has the characters it lacks. */
export function coverFontStack(family: string): string {
  return `${cssFontFamily(family)}, ${coverFallbackFont(family)}`;
}

/** The soft shadow at the scale of the page, so a small canvas does not make it look stronger. */
const SOFT_SHADOW = COVER_SOFT_SHADOW.map(({ y, blur, opacity }) => `0 ${mm(y * 25.4 / 96)} ${mm(blur * 25.4 / 96)} rgba(0,0,0,${opacity})`).join(", ");

/**
 * Position, size, rotation, opacity and stacking of an element's wrapper, in
 * percentages of the page. Pass `contentHeightMm` for authored text, whose box
 * grows with its lines.
 */
export function coverElementBoxStyle(element: CoverElement, contentHeightMm = 0): CSSProperties {
  return {
    position: "absolute",
    left: `${element.x / COVER_WIDTH_MM * 100}%`,
    top: `${element.y / COVER_HEIGHT_MM * 100}%`,
    width: `${element.width / COVER_WIDTH_MM * 100}%`,
    height: `${Math.max(element.height, contentHeightMm) / COVER_HEIGHT_MM * 100}%`,
    boxSizing: "border-box",
    overflow: "visible",
    opacity: element.opacity,
    zIndex: element.zIndex,
    transform: `rotate(${element.rotation}deg)`,
    transformOrigin: "center",
  };
}

/** The height to pass to `coverElementBoxStyle`. Undefined when the box does not grow. */
export function coverElementContentHeightMm(element: CoverElement, policy: Policy, composition: CoverComposition): number | undefined {
  return element.type === "text" && composition.authored
    ? resolveCoverTextLayout(coverTextValue(policy, element), element, composition).contentHeightMm
    : undefined;
}

function gradientCss({ angle, from, to }: CoverGradient): string {
  return `linear-gradient(${angle}deg, ${from}, ${to})`;
}

function overlayCss({ color, opacity, from }: CoverOverlay): string {
  const [red, green, blue] = [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16));
  const tint = (alpha: number) => `rgba(${red}, ${green}, ${blue}, ${alpha})`;
  return from === "full" ? tint(opacity) : `linear-gradient(to ${from === "top" ? "bottom" : "top"}, ${tint(opacity)}, ${tint(0)} 70%)`;
}

/** Colour, gradient, image and overlay. The page around it must be positioned and clip its overflow. */
export function CoverBackgroundLayer({ composition, assetScope, thumbnail = false }: CoverAssetProps & { composition: CoverComposition }) {
  const { background } = composition;
  const source = coverAssetSource(background.assetId, assetScope, thumbnail);
  const layer: CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%", zIndex: 0, pointerEvents: "none" };
  return <>
    <div aria-hidden="true" style={{ ...layer, backgroundColor: background.color, backgroundImage: background.gradient ? gradientCss(background.gradient) : undefined }} />
    {source ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        key={source}
        src={source}
        onError={hideBroken}
        alt=""
        draggable={false}
        className="policy-custom-cover-background"
        style={{
          ...layer,
          // Older covers have always had their image above layers at z-index 0.
          zIndex: composition.authored ? 0 : 1,
          display: "block",
          maxWidth: "none",
          objectFit: background.fit,
          objectPosition: `${background.focalPoint.x}% ${background.focalPoint.y}%`,
          transform: `scale(${COVER_BACKGROUND_OVERSCAN})`,
          transformOrigin: "center",
        }}
      />
    ) : null}
    {background.overlay ? <div aria-hidden="true" style={{ ...layer, zIndex: composition.authored ? 0 : 1, background: overlayCss(background.overlay) }} /> : null}
  </>;
}

/** What is inside one element's box. The wrapper (`coverElementBoxStyle`) places, rotates and fades it. */
export function CoverLayerContent({ element, policy, composition, assetScope, thumbnail = false }: CoverAssetProps & { element: CoverElement; policy: Policy; composition: CoverComposition }) {
  if (element.type === "text") return <TextContent element={element} policy={policy} composition={composition} />;
  if (element.type === "shape") return <ShapeContent element={element} />;
  return <ImageContent element={element} policy={policy} assetScope={assetScope} thumbnail={thumbnail} />;
}

function TextContent({ element, policy, composition }: { element: CoverTextElement; policy: Policy; composition: CoverComposition }) {
  const layout = resolveCoverTextLayout(coverTextValue(policy, element), element, composition);
  const { presentation, lines, offsetMm } = layout;
  const { gradient, outline, hollow, offsetShadow, highlight } = presentation;
  const softShadow = composition.authored && presentation.textShadow ? SOFT_SHADOW : presentation.textShadow;
  const style: CSSProperties = {
    boxSizing: "border-box",
    width: "100%",
    height: "100%",
    paddingTop: offsetMm ? mm(offsetMm) : 0,
    // Authored lines are final: the browser must not wrap or clip them again.
    overflow: composition.authored ? "visible" : "hidden",
    whiteSpace: composition.authored ? "pre" : "pre-line",
    overflowWrap: "anywhere",
    // An underline takes this colour, also where the letters themselves are see-through.
    color: gradient?.to ?? (hollow ? outline?.color : presentation.color),
    // Left as it was on older covers, where a name CSS rejects prints in the body font.
    fontFamily: composition.authored ? coverFontStack(presentation.fontFamily) : presentation.fontFamily,
    fontSize: pt(presentation.fontSize),
    fontWeight: presentation.bold ? 700 : 400,
    fontStyle: element.italic ? "italic" : "normal",
    textDecoration: element.underline ? "underline" : "none",
    textAlign: element.align,
    lineHeight: element.lineHeight,
    letterSpacing: pt(presentation.letterSpacing),
    textShadow: softShadow,
    // Older covers have always had a soft shadow here instead.
    ...(composition.authored && presentation.edge ? { WebkitTextStroke: `${mm(COVER_TEXT_EDGE.widthMm)} ${COVER_TEXT_EDGE.color}`, paintOrder: "stroke fill" } : {}),
  };
  if (!gradient && !outline && !offsetShadow && !highlight) return <div style={style}>{lines.join("\n")}</div>;

  const hardShadow = offsetShadow ? `${mm(offsetShadow.x)} ${mm(offsetShadow.y)} 0 ${offsetShadow.color}` : undefined;
  // CSS paints the shadow of an outline over the letters themselves, so outlined text casts it from a copy underneath.
  const castsFromCopy = Boolean(outline && (offsetShadow || softShadow));
  return <div style={{ ...style, position: "relative", textShadow: castsFromCopy ? undefined : hardShadow ?? softShadow }}>
    {coverHighlightBands(element, layout).map((band, index) => (
      <div key={index} aria-hidden="true" style={{ position: "absolute", left: mm(band.x), top: mm(band.y), width: mm(band.width), height: mm(band.height), borderRadius: mm(band.radius), backgroundColor: highlight?.color }} />
    ))}
    {castsFromCopy ? (
      <div aria-hidden="true" data-cover-text-copy="" style={{ position: "absolute", left: mm(offsetShadow?.x ?? 0), top: mm(offsetMm + (offsetShadow?.y ?? 0)), width: "100%", userSelect: "none", color: offsetShadow?.color, textShadow: offsetShadow ? undefined : softShadow, WebkitTextStroke: `${pt(outline!.width)} ${offsetShadow?.color ?? outline!.color}` }}>{lines.join("\n")}</div>
    ) : null}
    <div style={{ position: "relative" }}>
      {lines.map((line, index) => <TextLine key={index} element={element} presentation={presentation}>{line}</TextLine>)}
    </div>
  </div>;
}

/** One line of text with effects. A gradient runs down each line, so every line needs its own box. */
function TextLine({ element, presentation, children }: { element: CoverTextElement; presentation: ReturnType<typeof getCoverTextPresentation>; children: string }) {
  const { gradient, outline, hollow } = presentation;
  const { start, end } = coverLineGradientEm(element);
  // The background is only painted inside its box. The extra room keeps accents, tails and swashes in it.
  const room = 1;
  return <div style={{ display: "flow-root", height: `${element.lineHeight}em` }}>
    <div style={{
      padding: `${room}em`,
      margin: `-${room}em`,
      WebkitTextStroke: outline ? `${pt(outline.width)} ${outline.color}` : undefined,
      ...(gradient ? { backgroundImage: `linear-gradient(to bottom, ${gradient.from} ${room + start}em, ${gradient.to} ${room + end}em)`, backgroundClip: "text", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent" } : {}),
      ...(hollow ? { WebkitTextFillColor: "transparent" } : {}),
    }}>{children}</div>
  </div>;
}

function ImageContent({ element, policy, assetScope, thumbnail }: CoverAssetProps & { element: CoverImageElement | CoverLogoElement; policy: Policy }) {
  const source = coverAssetSource(element.type === "logo" ? element.assetId || policy.company.companyLogo : element.assetId, assetScope, thumbnail);
  if (!source) return null;
  const radius = element.type === "image" ? element.cornerRadius : undefined;
  const style: CSSProperties = { display: "block", width: "100%", height: "100%", maxWidth: "none", objectFit: element.fit, objectPosition: `${element.focalPoint.x}% ${element.focalPoint.y}%` };
  return <div style={{ width: "100%", height: "100%", overflow: "hidden", borderRadius: radius ? mm(radius) : undefined }}>
    {element.type === "logo" && element.trim
      ? <TrimmedLogo source={source} alt={element.altText} style={style} />
      // eslint-disable-next-line @next/next/no-img-element
      : <img key={source} src={source} onError={hideBroken} alt={element.altText} draggable={false} style={style} />}
  </div>;
}

/** A logo without its blank padding, as the PDF and Word print it. */
export function TrimmedLogo({ source, alt, className, style }: { source: string | undefined; alt: string; className?: string; style?: CSSProperties }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img key={source} ref={(image) => { void trimLogoImage(image, source); }} src={source && trimmedLogoSource(source)} data-trim-logo="" alt={alt} draggable={false} className={className} style={style} />;
}

function ShapeContent({ element }: { element: CoverShapeElement }) {
  // The same element id can be on the page several times, in thumbnails with other colours.
  const gradientId = `cover-gradient-${useId().replace(/[^\w-]/g, "")}`;
  const geometry = coverShapeGeometry(element);
  const paint = {
    fill: element.shape === "line" ? "none" : element.gradient ? `url(#${gradientId})` : element.fill ?? "none",
    stroke: geometry.strokeMm && element.stroke ? element.stroke : "none",
    strokeWidth: geometry.strokeMm,
    strokeMiterlimit: 20,
  };
  return <svg aria-hidden="true" viewBox={`0 0 ${element.width} ${element.height}`} preserveAspectRatio="none" style={{ display: "block", width: "100%", height: "100%", maxWidth: "none", overflow: "visible" }}>
    {element.gradient && element.shape !== "line" ? (
      <defs>
        <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" {...coverGradientLine(element.gradient, element.width, element.height)}>
          <stop offset="0" stopColor={element.gradient.from} />
          <stop offset="1" stopColor={element.gradient.to} />
        </linearGradient>
      </defs>
    ) : null}
    {geometry.kind === "rect" ? <rect x={geometry.x} y={geometry.y} width={geometry.width} height={geometry.height} rx={geometry.radius} {...paint} /> : null}
    {geometry.kind === "ellipse" ? <ellipse cx={geometry.cx} cy={geometry.cy} rx={geometry.rx} ry={geometry.ry} {...paint} /> : null}
    {geometry.kind === "polygon" ? <polygon points={geometry.points.map((point) => point.join(",")).join(" ")} {...paint} /> : null}
    {geometry.kind === "line" ? <line x1={geometry.x1} y1={geometry.y1} x2={geometry.x2} y2={geometry.y2} {...paint} /> : null}
  </svg>;
}

/** Background and visible layers in stacking order, for a page element that is positioned, clipped and a size container. */
export function CoverLayers({ composition, policy, assetScope, thumbnail = false, showText = true }: CoverAssetProps & { composition: CoverComposition; policy: Policy; showText?: boolean }) {
  return <>
    <CoverBackgroundLayer composition={composition} assetScope={assetScope} thumbnail={thumbnail} />
    {composition.elements
      .filter((element) => element.visible && (showText || element.type !== "text"))
      .sort((left, right) => left.zIndex - right.zIndex)
      .map((element) => (
        <div key={element.id} className={`policy-custom-cover-${element.type === "logo" ? "image" : element.type}`} style={coverElementBoxStyle(element, coverElementContentHeightMm(element, policy, composition))}>
          <CoverLayerContent element={element} policy={policy} composition={composition} assetScope={assetScope} thumbnail={thumbnail} />
        </div>
      ))}
  </>;
}

/** The plain words of an authored cover on an A4 sheet, to lie under a picture of it, so its PDF can still be searched and copied from. */
export function CoverLiveText({ composition, policy }: { composition: CoverComposition; policy: Policy }) {
  return <div style={{ position: "relative", width: `${COVER_WIDTH_MM}mm`, height: `${COVER_HEIGHT_MM}mm`, overflow: "hidden", containerType: "inline-size" }}>
    {composition.elements
      .filter((element): element is CoverTextElement => element.type === "text" && element.visible)
      .sort((left, right) => left.y - right.y)
      .map((element) => {
        const plain: CoverTextElement = { ...element, opacity: 1, shadow: undefined, gradient: undefined, outline: undefined, hollow: undefined, offsetShadow: undefined, highlight: undefined };
        return <div key={element.id} style={coverElementBoxStyle(plain, coverElementContentHeightMm(plain, policy, composition))}><TextContent element={plain} policy={policy} composition={composition} /></div>;
      })}
  </div>;
}

/** A whole static page as wide as its container. Convert saved covers with `toAuthoredCover` first. */
export function CoverPage({ composition, policy, assetScope, thumbnail = false, className }: CoverAssetProps & { composition: CoverComposition; policy: Policy; className?: string }) {
  return <div className={className} style={{ position: "relative", width: "100%", aspectRatio: `${COVER_WIDTH_MM} / ${COVER_HEIGHT_MM}`, overflow: "hidden", isolation: "isolate", containerType: "inline-size" }}>
    <CoverLayers composition={composition} policy={policy} assetScope={assetScope} thumbnail={thumbnail} />
  </div>;
}
