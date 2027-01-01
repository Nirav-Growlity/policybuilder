import type { CoverBinding, CoverBrandNote, CoverComposition, CoverDateFormat, CoverElement, CoverElementRole, CoverGradient, CoverLogoElement, CoverOrigin, CoverOverlay, CoverTextContent, CoverTextElement, Policy } from "./types";
import { getPolicyProfile } from "./constants";
import { SINGLE_WEIGHT_FONT_FAMILIES } from "./document-fonts";
import { cutText, printableText } from "./plain-text";
import { LOGO_PLATE_ID, normalizeGroundColours, normalizeLogoMark, placeLogo } from "./logo-mark";

export const COVER_WIDTH_MM = 210;
export const COVER_HEIGHT_MM = 297;
/** Crop narrow source-image hairlines while leaving editable cover layers in place. */
export const COVER_BACKGROUND_OVERSCAN = 1.02;
export const COVER_MAX_ELEMENTS = 80;
/** Covers that are not authored keep the cap they were saved under. */
const LEGACY_MAX_ELEMENTS = 40;
/** Authored layers may be larger than the page, so shapes can bleed off it. */
export const COVER_MAX_ELEMENT_MM = 420;
export const COVER_MAX_IMAGES = 12;
export const COVER_MAX_TEXT_LENGTH = 5000;
export const COVER_BINDINGS: readonly CoverBinding[] = ["policyTitle", "companyName", "documentNumber", "effectiveDate", "revision", "nextReview"];

/**
 * Fonts that look the same in the browser, Typst and Word. The first five are
 * Office fonts drawn from metric-compatible stand-ins in PDFs; the rest are
 * embedded in the Word file.
 */
export const COVER_FONT_FAMILIES: readonly string[] = [
  "Arial", "Calibri", "Cambria", "Georgia", "Times New Roman",
  "Archivo", "Atkinson Hyperlegible", "IBM Plex Sans", "Inter", "Lato", "Libre Franklin", "Montserrat", "Noto Sans", "Nunito Sans", "Open Sans", "Poppins", "PT Sans", "Public Sans", "Roboto", "Source Sans 3", "Space Grotesk",
  "Cormorant Garamond", "EB Garamond", "Fraunces", "IBM Plex Serif", "Libre Baskerville", "Libre Caslon Text", "Lora", "Merriweather", "Noto Serif", "Playfair Display", "PT Serif", "Source Serif 4",
  "IBM Plex Mono", "JetBrains Mono", "Caveat",
  "Bebas Neue", "Oswald", "Abril Fatface", "DM Serif Display", "Cinzel", "Great Vibes", "Dancing Script", "Pacifico", "Alfa Slab One",
];

/**
 * Fonts whose letters are single clean shapes. In the others, strokes of a
 * letter overlap, and an outline would show those seams in the browser and in
 * the PDF. Joined script fonts have seams between letters.
 */
export const COVER_OUTLINE_FONT_FAMILIES: readonly string[] = [
  "Arial", "Calibri", "Cambria", "Times New Roman",
  "Archivo", "Atkinson Hyperlegible", "IBM Plex Sans", "Lato", "Libre Franklin", "Noto Sans", "Open Sans", "Poppins", "PT Sans", "Public Sans",
  "EB Garamond", "Libre Baskerville", "Lora", "PT Serif", "IBM Plex Mono", "JetBrains Mono",
  "Bebas Neue", "Oswald", "Abril Fatface", "DM Serif Display", "Cinzel", "Alfa Slab One",
];

export const COVER_MAX_OUTLINE_PT = 1.5;
/** A thicker outline than this share of the font size closes up small letters. */
const OUTLINE_PER_SIZE = 1 / 24;

/** Whether `outline` and `hollow` print in this font. */
export function coverFontTakesOutline(fontFamily: string): boolean {
  return COVER_OUTLINE_FONT_FAMILIES.includes(fontFamily);
}

/** Whether the font has a bold face. Without one `bold` is ignored. */
export function coverFontHasBold(fontFamily: string): boolean {
  return !SINGLE_WEIGHT_FONT_FAMILIES.includes(fontFamily);
}

/** The soft shadow behind light text, in CSS pixels, as CSS `text-shadow` layers. */
export const COVER_SOFT_SHADOW = [{ y: 1, blur: 2, opacity: 0.88 }, { y: 0, blur: 7, opacity: 0.55 }] as const;

/** The thin dark edge behind the letters of older AI covers, centred on the outline of each letter. */
export const COVER_TEXT_EDGE = { widthMm: 0.35, color: "rgba(0,0,0,.45)" } as const;

/** What decides how a cover's text is drawn, besides the element itself. */
export type CoverTextSource = Pick<CoverComposition, "sourceTemplateId" | "authored">;

/**
 * What an element's text prints with. Every output draws from this, so effects
 * that do not go together are settled here: hollow letters have no gradient,
 * only solid letters have a shadow, and the offset shadow replaces the soft one.
 * The thin edge gives way to an outline too, which is drawn in the same place.
 * Authored covers carry their own soft shadow; others made by AI always get it
 * as a contrast aid.
 */
export function getCoverTextPresentation(element: CoverTextElement, source: CoverTextSource) {
  const effects = source.authored ? element : undefined;
  const outline = effects?.outline && coverFontTakesOutline(element.fontFamily)
    ? { color: effects.outline.color, width: Math.min(effects.outline.width, element.fontSize * OUTLINE_PER_SIZE) }
    : undefined;
  const hollow = Boolean(outline && effects?.hollow);
  const gradient = hollow ? undefined : effects?.gradient;
  const solid = !hollow && !gradient;
  const offsetShadow = solid ? effects?.offsetShadow : undefined;
  const hasShadow = source.authored ? element.shadow === true && solid && !offsetShadow : source.sourceTemplateId === "ai-generated";
  return {
    color: element.color,
    fontFamily: element.fontFamily,
    fontSize: element.fontSize,
    bold: element.bold && coverFontHasBold(element.fontFamily),
    letterSpacing: element.letterSpacing,
    gradient,
    outline,
    hollow,
    offsetShadow,
    highlight: effects?.highlight,
    edge: source.authored ? element.shadow === "edge" && solid && !offsetShadow && !outline : source.sourceTemplateId === "ai-generated",
    textShadow: hasShadow ? "0 1px 2px rgba(0,0,0,.88), 0 0 7px rgba(0,0,0,.55)" : undefined,
  };
}

export type CoverVariant = "manual" | "ai";

const HEX = /^#[0-9A-F]{6}$/i;
const DEFAULT_FONT = "Arial";

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  return Math.min(max, Math.max(min, finite(value, fallback)));
}

function safeId(value: unknown, fallback: string): string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value) ? value : fallback;
}

function hexColor(value: unknown): string | undefined {
  return typeof value === "string" && HEX.test(value) ? value.toUpperCase() : undefined;
}

function normalizeGradient(value: unknown): CoverGradient | undefined {
  if (!value || typeof value !== "object") return undefined;
  const input = value as Partial<CoverGradient>;
  const from = hexColor(input.from);
  const to = hexColor(input.to);
  return from && to ? { from, to, angle: clamp(input.angle, 0, 360, 180) } : undefined;
}

function normalizeOverlay(value: unknown): CoverOverlay | undefined {
  if (!value || typeof value !== "object") return undefined;
  const input = value as Partial<CoverOverlay>;
  const color = hexColor(input.color);
  return color ? { color, opacity: clamp(input.opacity, 0, 1, 0.4), from: input.from === "top" || input.from === "bottom" ? input.from : "full" } : undefined;
}

const ROLES: readonly CoverElementRole[] = ["title", "titleLead", "titleLast", "titleAccent"];

/** What the line breaks of a text depend on. */
export function coverTextFit(value: string, { width, fontFamily, fontSize, bold, italic, letterSpacing }: Pick<CoverTextElement, "width" | "fontFamily" | "fontSize" | "bold" | "italic" | "letterSpacing">): string {
  return [width, fontFamily, fontSize, bold, italic, letterSpacing, value].join("|");
}

function normalizeKeptLines(value: unknown): Pick<CoverTextElement, "keptLines"> {
  const { lines, fit } = (value && typeof value === "object" ? value : {}) as { lines?: unknown; fit?: unknown };
  if (typeof fit !== "string" || fit.length > COVER_MAX_TEXT_LENGTH + 300 || !Array.isArray(lines) || !lines.length || lines.length > 40 || !lines.every((line) => typeof line === "string" && line.length <= COVER_MAX_TEXT_LENGTH)) return {};
  return { keptLines: { lines: [...lines], fit } };
}

/** The lettering effects of authored text, with their keys always in the same order. */
function normalizeEffects(input: Partial<CoverTextElement>): Partial<CoverTextElement> {
  const color = (value: unknown) => value && typeof value === "object" ? hexColor((value as { color?: unknown }).color) : undefined;
  const from = hexColor(input.gradient?.from);
  const to = hexColor(input.gradient?.to);
  const outline = color(input.outline);
  const offsetShadow = color(input.offsetShadow);
  const highlight = color(input.highlight);
  return {
    ...(from && to ? { gradient: { from, to } } : {}),
    ...(outline ? { outline: { color: outline, width: clamp(input.outline?.width, 0.25, COVER_MAX_OUTLINE_PT, 1) } } : {}),
    ...(input.hollow === true ? { hollow: true } : {}),
    ...(offsetShadow ? { offsetShadow: { color: offsetShadow, x: clamp(input.offsetShadow?.x, -5, 5, 0.8), y: clamp(input.offsetShadow?.y, -5, 5, 0.8) } } : {}),
    ...(highlight ? { highlight: { color: highlight, padding: clamp(input.highlight?.padding, 0, 20, 1.5), radius: clamp(input.highlight?.radius, 0, 50, 0) } } : {}),
  };
}

function normalizeTextContent(value: unknown, authored: boolean): CoverTextContent {
  const content = (value && typeof value === "object" ? value : {}) as { kind?: unknown; text?: unknown; binding?: unknown; prefix?: unknown; dateFormat?: unknown; part?: unknown };
  const binding = content.binding as CoverBinding;
  if (content.kind !== "binding" || !COVER_BINDINGS.includes(binding)) {
    return { kind: "literal", text: cutText(String(content.text ?? ""), COVER_MAX_TEXT_LENGTH) };
  }
  const dateFormat = isDateBinding(binding) && COVER_DATE_FORMATS.includes(content.dateFormat as CoverDateFormat) ? content.dateFormat as CoverDateFormat : undefined;
  return {
    kind: "binding",
    binding,
    ...(typeof content.prefix === "string" && content.prefix ? { prefix: cutText(content.prefix, 80) } : {}),
    ...(dateFormat ? { dateFormat } : {}),
    ...(authored && binding === "policyTitle" && (content.part === "lead" || content.part === "last") ? { part: content.part } : {}),
  };
}

function geometry(input: Partial<CoverElement>, index: number, authored: boolean) {
  const width = clamp(input.width, 1, authored ? COVER_MAX_ELEMENT_MM : COVER_WIDTH_MM, 50);
  const height = clamp(input.height, 1, authored ? COVER_MAX_ELEMENT_MM : COVER_HEIGHT_MM, 30);
  const name = typeof input.name === "string" ? cutText(input.name.trim(), 80) : "";
  const groupId = safeId(input.groupId, "");
  return {
    ...(name ? { name } : {}),
    ...(groupId ? { groupId } : {}),
    // An authored layer may hang over the edge as long as its centre is on the page.
    x: authored ? clamp(input.x, -width / 2, COVER_WIDTH_MM - width / 2, 20) : clamp(input.x, 0, COVER_WIDTH_MM - width, 20),
    y: authored ? clamp(input.y, -height / 2, COVER_HEIGHT_MM - height / 2, 20) : clamp(input.y, 0, COVER_HEIGHT_MM - height, 20),
    width,
    height,
    aspectLocked: typeof input.aspectLocked === "boolean" ? input.aspectLocked : input.type === "image" || input.type === "logo",
    rotation: clamp(input.rotation, -180, 180, 0),
    opacity: clamp(input.opacity, 0, 1, 1),
    zIndex: Math.round(clamp(input.zIndex, 0, 9999, index)),
    visible: input.visible !== false,
    locked: input.locked === true,
    ...(authored && ROLES.includes(input.role as CoverElementRole) ? { role: input.role } : {}),
  };
}

function normalizeElement(input: unknown, index: number, authored: boolean): CoverElement | null {
  if (!input || typeof input !== "object") return null;
  const candidate = input as Partial<CoverElement>;
  const id = safeId(candidate.id, `cover-element-${index + 1}`);
  const base = geometry(candidate, index, authored);
  if (candidate.type === "text") {
    return {
      ...base, id, type: "text", content: normalizeTextContent(candidate.content, authored),
      fontFamily: typeof candidate.fontFamily === "string" && candidate.fontFamily.length <= 120 ? candidate.fontFamily : DEFAULT_FONT,
      fontSize: clamp(candidate.fontSize, 4, 96, 16),
      color: typeof candidate.color === "string" && HEX.test(candidate.color) ? candidate.color.toUpperCase() : "#1D2822",
      bold: candidate.bold === true, italic: candidate.italic === true, underline: candidate.underline === true,
      align: candidate.align === "center" || candidate.align === "right" ? candidate.align : "left",
      lineHeight: clamp(candidate.lineHeight, 0.8, 3, 1.2), letterSpacing: clamp(candidate.letterSpacing, -2, 20, 0),
      ...(candidate.uppercase === true ? { uppercase: true } : {}),
      ...(candidate.verticalAlign === "middle" || candidate.verticalAlign === "bottom" ? { verticalAlign: candidate.verticalAlign } : {}),
      ...(candidate.shadow === true || (authored && candidate.shadow === "edge") ? { shadow: candidate.shadow } : {}),
      ...(authored ? { ...normalizeEffects(candidate), ...normalizeKeptLines(candidate.keptLines) } : {}),
    };
  }
  if (candidate.type === "image") {
    if (typeof candidate.assetId !== "string" || !candidate.assetId) return null;
    return {
      ...base, id, type: "image", assetId: candidate.assetId,
      fit: candidate.fit === "cover" ? "cover" : "contain",
      focalPoint: { x: clamp(candidate.focalPoint?.x, 0, 100, 50), y: clamp(candidate.focalPoint?.y, 0, 100, 50) },
      altText: typeof candidate.altText === "string" ? cutText(candidate.altText, 180) : "Cover image",
      ...(finite(candidate.cornerRadius, 0) > 0 ? { cornerRadius: clamp(candidate.cornerRadius, 0, COVER_WIDTH_MM, 0) } : {}),
    };
  }
  if (candidate.type === "shape") {
    const shape = candidate.shape === "ellipse" || candidate.shape === "triangle" || candidate.shape === "line" ? candidate.shape : "rectangle";
    const gradient = normalizeGradient(candidate.gradient);
    return {
      ...base, id, type: "shape", shape,
      fill: candidate.fill === null ? null : hexColor(candidate.fill) ?? "#D9DEE5",
      ...(gradient ? { gradient } : {}),
      // A line is nothing but its stroke, so it always has one.
      stroke: hexColor(candidate.stroke) ?? (shape === "line" ? "#1D2822" : null),
      strokeWidth: clamp(candidate.strokeWidth, 0, 72, 1),
      cornerRadius: shape === "rectangle" ? clamp(candidate.cornerRadius, 0, COVER_WIDTH_MM, 0) : 0,
    };
  }
  if (candidate.type === "logo") {
    return {
      ...base, id, type: "logo", fit: "contain",
      ...(typeof candidate.assetId === "string" && candidate.assetId ? { assetId: candidate.assetId } : {}),
      focalPoint: { x: clamp(candidate.focalPoint?.x, 0, 100, 50), y: clamp(candidate.focalPoint?.y, 0, 100, 50) },
      altText: typeof candidate.altText === "string" ? cutText(candidate.altText, 180) : "Company logo",
      ...(candidate.trim === true ? { trim: true } : {}),
    };
  }
  return null;
}

function normalizeBrandNote(value: unknown): { brand?: CoverBrandNote } {
  if (!value || typeof value !== "object") return {};
  const { box, align, name, hidesLight, hidesDark, ground: given, logo } = value as Partial<CoverBrandNote>;
  const color = hexColor(name?.color);
  if (!color || !box || ![box.x, box.y, box.width, box.height].every((side) => typeof side === "number" && Number.isFinite(side))) return {};
  const width = clamp(box.width, 1, COVER_WIDTH_MM, 1);
  const height = clamp(box.height, 1, COVER_HEIGHT_MM, 1);
  const band = hexColor(name?.band);
  const mark = normalizeLogoMark(logo);
  const ground = normalizeGroundColours(given);
  return { brand: {
    box: { x: clamp(box.x, 0, COVER_WIDTH_MM - width, 0), y: clamp(box.y, 0, COVER_HEIGHT_MM - height, 0), width, height },
    align: align === "center" || align === "right" ? align : "left",
    name: { color, ...(name?.shadow === true ? { shadow: true } : {}), ...(band ? { band } : {}) },
    hidesLight: hidesLight === true,
    hidesDark: hidesDark === true,
    ...(ground ? { ground } : {}),
    ...(mark ? { logo: mark } : {}),
  } };
}

function normalizeOrigin(value: unknown): { madeFrom?: CoverOrigin } {
  if (!value || typeof value !== "object") return {};
  const { look, picture } = value as Partial<CoverOrigin>;
  if (typeof look !== "string" || !/^[a-z0-9]{1,40}$/.test(look)) return {};
  return { madeFrom: { look, ...(typeof picture === "string" && picture && picture.length <= 200 ? { picture } : {}) } };
}

/** Gives every layer an id of its own: gradients, pictures and the selection in the editor are found by it. */
function withOwnIds(elements: CoverElement[]): CoverElement[] {
  const taken = new Set(elements.map((element) => element.id));
  const seen = new Set<string>();
  return elements.map((element) => {
    let { id } = element;
    for (let copy = 2; seen.has(id); copy += 1) {
      const next = `${element.id.slice(0, 74)}-${copy}`;
      if (!taken.has(next)) id = next;
    }
    seen.add(id);
    taken.add(id);
    return id === element.id ? element : { ...element, id };
  });
}

export function normalizeCoverComposition(input: unknown): CoverComposition | undefined {
  if (!input || typeof input !== "object") return undefined;
  const candidate = input as Partial<CoverComposition>;
  const sourceTemplateId = typeof candidate.sourceTemplateId === "string" ? candidate.sourceTemplateId : "custom";
  if (candidate.schemaVersion !== 1) return undefined;
  const authored = candidate.authored === true;
  let imageCount = 0;
  const elements = Array.isArray(candidate.elements)
    ? candidate.elements.slice(0, authored ? COVER_MAX_ELEMENTS : LEGACY_MAX_ELEMENTS).map((item, index) => normalizeElement(item, index, authored)).filter((item): item is CoverElement => {
      if (!item) return false;
      if (sourceTemplateId === "ai-generated" && item.id === "ai-cover-metadata-backdrop") return false;
      // Template covers no longer carry decorative motif artwork; drop the one
      // older compositions were seeded with.
      if (item.type === "image" && item.id === "cover-template-art") return false;
      if (item.type === "image") { imageCount += 1; return imageCount <= COVER_MAX_IMAGES; }
      return true;
    })
    : [];
  const background = (candidate.background && typeof candidate.background === "object" ? candidate.background : {}) as Partial<CoverComposition["background"]>;
  const gradient = normalizeGradient(background.gradient);
  const overlay = normalizeOverlay(background.overlay);
  return {
    schemaVersion: 1,
    sourceTemplateId,
    ...(authored ? { authored: true } : {}),
    ...(authored && candidate.generated === true ? { generated: true, ...normalizeBrandNote(candidate.brand) } : {}),
    ...(authored ? normalizeOrigin(candidate.madeFrom) : {}),
    ...(authored && typeof candidate.titled === "string" ? { titled: candidate.titled.slice(0, 200) } : {}),
    ...(authored && candidate.pageBorder === false ? { pageBorder: false } : {}),
    background: {
      color: typeof background.color === "string" && HEX.test(background.color) ? background.color.toUpperCase() : "#FFFFFF",
      ...(typeof background.assetId === "string" && background.assetId ? { assetId: background.assetId } : {}),
      fit: background.fit === "contain" ? "contain" : "cover",
      focalPoint: { x: clamp(background.focalPoint?.x, 0, 100, 50), y: clamp(background.focalPoint?.y, 0, 100, 50) },
      ...(gradient ? { gradient } : {}),
      ...(overlay ? { overlay } : {}),
    },
    elements: (authored ? withOwnIds(elements) : elements).sort((a, b) => a.zIndex - b.zIndex),
  };
}

/** Always text: imported and older documents can hold a number, such as revision 7. */
export function getCoverBindingValue(policy: Policy, binding: CoverBinding): string {
  const profileLabel = getPolicyProfile(policy.policyType).label;
  switch (binding) {
    case "policyTitle": return profileLabel;
    case "companyName": return String(policy.company.name || "[Company Name]");
    case "documentNumber": return String(policy.company.docNum ?? "");
    case "effectiveDate": return String(policy.company.effectiveDate ?? "");
    case "revision": return String(policy.company.revNum ?? "");
    case "nextReview": return String(policy.company.reviewDate ?? "");
  }
}

const COVER_DATE_FORMATS: readonly CoverDateFormat[] = ["iso", "short", "long"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function isDateBinding(binding: CoverBinding): boolean {
  return binding === "effectiveDate" || binding === "nextReview";
}

/** A date that is not a real yyyy-mm-dd prints as typed. */
export function formatCoverDate(value: string, format: CoverDateFormat = "iso"): string {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value.trim());
  if (!match || format === "iso") return value;
  const [year, month, day] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return value;
  return format === "long"
    ? `${day} ${MONTHS[month - 1]} ${match[1]}`
    : `${String(day).padStart(2, "0")}-${String(month).padStart(2, "0")}-${match[1]}`;
}

/** The text an element prints. Every renderer uses this, so they cannot disagree. */
export function coverTextValue(policy: Policy, element: Pick<CoverTextElement, "content" | "uppercase">): string {
  const { content } = element;
  let text: string;
  if (content.kind === "literal") text = content.text;
  else {
    const value = getCoverBindingValue(policy, content.binding);
    text = isDateBinding(content.binding) ? formatCoverDate(value, content.dateFormat) : value;
    if (content.part) {
      const words = text.trim().split(/\s+/);
      const last = words.pop() ?? "";
      text = content.part === "last" ? last : words.join(" ");
    }
    if (text.trim() && content.prefix) text = content.prefix + text;
  }
  text = printableText(text);
  return element.uppercase ? text.toUpperCase() : text;
}

export const COVER_DETAILS_GROUP_ID = "cover-details";

/** The two document details every cover prints: one source for their wording and order. */
const COVER_DETAILS: readonly { id: string; content: Extract<CoverTextContent, { kind: "binding" }> }[] = [
  { id: "cover-effective-date", content: { kind: "binding", binding: "effectiveDate", prefix: "Effective date: ", dateFormat: "short" } },
  { id: "cover-revision", content: { kind: "binding", binding: "revision", prefix: "Revision no.: " } },
];

/** How the standard cover sets those lines, in CSS pixels, under its title. */
export const STANDARD_COVER_DETAILS = { marginTopPx: 18, fontSizePx: 14, lineHeight: 1.5 } as const;

/** The detail lines with a value, as printed. */
export function coverDetailLines(policy: Policy): { id: string; text: string }[] {
  return COVER_DETAILS
    .map(({ id, content }) => ({ id, text: coverTextValue(policy, { content }) }))
    .filter(({ text }) => text.trim());
}

export type CoverDetailsStyle = Pick<CoverTextElement, "x" | "y" | "width" | "fontFamily" | "fontSize" | "color" | "align" | "lineHeight"> & Partial<Pick<CoverTextElement, "zIndex" | "shadow" | "bold">>;

/** Height of one detail line, with a hair to spare so rounding never makes it look too tall for its box. */
export function coverDetailRowMm(fontSize: number, lineHeight: number): number {
  return Math.ceil(fontSize * (25.4 / 72) * lineHeight * 100 + 1) / 100;
}

/**
 * The two detail lines as linked, grouped layers stacked from `y`. A line whose
 * value is still empty goes last, so it leaves no gap above the other.
 */
export function coverDetailElements(policy: Policy, style: CoverDetailsStyle): CoverTextElement[] {
  const filled = new Set(coverDetailLines(policy).map(({ id }) => id));
  const row = coverDetailRowMm(style.fontSize, style.lineHeight);
  return [...COVER_DETAILS].sort((a, b) => Number(filled.has(b.id)) - Number(filled.has(a.id))).map(({ id, content }, index) => ({
    id,
    type: "text",
    groupId: COVER_DETAILS_GROUP_ID,
    x: style.x,
    y: style.y + row * index,
    width: style.width,
    height: row,
    aspectLocked: false,
    rotation: 0,
    opacity: 1,
    zIndex: (style.zIndex ?? 0) + index,
    visible: true,
    locked: false,
    content: { ...content },
    fontFamily: style.fontFamily,
    fontSize: style.fontSize,
    color: style.color,
    bold: style.bold ?? false,
    italic: false,
    underline: false,
    align: style.align,
    lineHeight: style.lineHeight,
    letterSpacing: 0,
    ...(style.shadow ? { shadow: style.shadow } : {}),
  }));
}

/**
 * A generated cover made while the company had a logo shows the name once the
 * logo is gone, and the other way round. Its note about the artwork says how
 * the name reads there and whether another logo needs a plate; a cover or a
 * logo without such notes keeps what it has. An edited cover prints as saved.
 */
export function withCompanyBrand(policy: Policy, composition: CoverComposition): CoverComposition {
  if (!composition.generated) return composition;
  const isLogo = (element: CoverElement): element is CoverLogoElement => element.type === "logo" && !element.assetId;
  const isName = (element: CoverElement): element is CoverTextElement => element.type === "text" && element.content.kind === "binding" && element.content.binding === "companyName";
  const hasLogo = Boolean(policy.company.companyLogo);
  const note = composition.brand;
  const mark = hasLogo ? normalizeLogoMark(policy.company.logoPalette?.mark) : undefined;
  const branded = (logo: CoverLogoElement, replaced: CoverElement) => {
    const placed = note && mark && placeLogo(logo, note, mark);
    return placed && { ...composition, elements: composition.elements.filter((element) => element.id !== LOGO_PLATE_ID).flatMap((element) => element === replaced ? placed : [element]) };
  };
  const shown = composition.elements.find(isLogo);
  if (hasLogo && shown) return branded(shown, shown) ?? composition;
  const old = composition.elements.find(hasLogo ? isName : isLogo);
  if (!old || composition.elements.some(hasLogo ? isLogo : isName)) return composition;
  if (hasLogo) {
    const withLogo = branded(logoInPlaceOf(old as CoverTextElement), old);
    if (withLogo) return withLogo;
  }
  // The plate is for the logo only. It starts at the margin, with the logo moved in, so the name takes its place.
  const plate = hasLogo ? undefined : composition.elements.find((element) => element.id === LOGO_PLATE_ID);
  const brand = hasLogo ? logoInPlaceOf(old as CoverTextElement) : nameInPlaceOf(note ? { ...old, ...note.box } : plate ? { ...old, x: plate.x, width: plate.width } : old, composition);
  return { ...composition, elements: composition.elements.filter((element) => element !== plate).map((element) => element === old ? brand : element) };
}

function logoInPlaceOf(name: CoverTextElement): CoverLogoElement {
  // A line of text is too low for a logo. It grows upwards, away from the title below it.
  const height = Math.max(16, name.height);
  const { id, x, rotation, opacity, zIndex, visible, locked } = name;
  return {
    id, x, y: Math.max(0, name.y + name.height - height), width: name.width, height, aspectLocked: true, rotation, opacity, zIndex, visible, locked,
    type: "logo", fit: "contain", focalPoint: { x: name.align === "left" ? 0 : name.align === "right" ? 100 : 50, y: 50 }, altText: "Company logo",
  };
}

function nameInPlaceOf(logo: CoverElement, composition: CoverComposition): CoverTextElement {
  const texts = composition.elements.filter((element): element is CoverTextElement => element.type === "text");
  // The small print has the colour that was chosen to be readable on this artwork.
  const like = texts.find((element) => element.groupId === COVER_DETAILS_GROUP_ID) ?? texts[0];
  const note = composition.brand;
  const centre = logo.x + logo.width / 2;
  const align = note?.align ?? (Math.abs(centre - COVER_WIDTH_MM / 2) < 20 ? "center" : centre < COVER_WIDTH_MM / 2 ? "left" : "right");
  // Saved with the cover: the artwork may be dark here and light under the detail lines.
  const look = note
    ? { color: note.name.color, ...(note.name.shadow ? { shadow: true } : {}), ...(note.name.band ? { highlight: { color: note.name.band, padding: 1, radius: 0.6 } } : {}) }
    : { color: like?.color ?? "#1D2822", ...(like?.shadow ? { shadow: like.shadow } : {}), ...(like?.highlight ? { highlight: { ...like.highlight } } : {}) };
  // A logo box is often too narrow for a name, so it widens within the page margins.
  const margin = Math.max(0, Math.min(15, align === "left" ? logo.x : COVER_WIDTH_MM - logo.x - logo.width));
  const room = align === "center" ? Math.min(centre, COVER_WIDTH_MM - centre) * 2 - margin * 2 : align === "left" ? COVER_WIDTH_MM - margin - logo.x : logo.x + logo.width - margin;
  const width = Math.max(logo.width, Math.min(120, room));
  const { id, y, height, rotation, opacity, zIndex, visible, locked } = logo;
  return {
    id, x: align === "left" ? logo.x : align === "right" ? logo.x + logo.width - width : centre - width / 2, y, width, height, aspectLocked: false, rotation, opacity, zIndex, visible, locked,
    type: "text", content: { kind: "binding", binding: "companyName" },
    fontFamily: like?.fontFamily ?? DEFAULT_FONT, fontSize: 14, bold: true, italic: false, underline: false,
    align, lineHeight: 1.2, letterSpacing: 0, verticalAlign: "middle", ...look,
  };
}

export function cloneCoverComposition(composition: CoverComposition): CoverComposition {
  return structuredClone(composition);
}

export function isLegacyThemeGradientAsset(assetId?: string): boolean {
  if (!assetId?.startsWith("data:image/svg+xml;base64,")) return false;
  try {
    return atob(assetId.slice("data:image/svg+xml;base64,".length)).includes('id="page-wash"');
  } catch {
    return false;
  }
}

export function removeLegacyThemeGradient(composition: CoverComposition): CoverComposition {
  if (composition.authored || !isLegacyThemeGradientAsset(composition.background.assetId)) return composition;
  return normalizeCoverComposition({ ...composition, background: { ...composition.background, assetId: undefined } }) || composition;
}

/** How many edited AI covers a policy keeps besides the one in use. The oldest go first. */
export const KEPT_AI_COVERS = 20;
/** How many AI covers a policy remembers as made for it. The oldest go first. */
export const MADE_AI_COVERS = 50;

/** The policy as it is sent to exports and to the AI, which only need the covers in use. */
export function withoutKeptCovers(policy: Policy): Policy {
  const { editedAICovers, madeAICovers, ...rest } = policy;
  void editedAICovers;
  void madeAICovers;
  return rest;
}

export function normalizePolicyCovers(policy: Policy): Policy {
  const coverComposition = normalizeCoverComposition(policy.coverComposition);
  const aiCoverComposition = normalizeCoverComposition(policy.aiCoverComposition);
  const kept = Array.isArray(policy.editedAICovers) ? policy.editedAICovers.slice(0, KEPT_AI_COVERS).flatMap((cover) => normalizeCoverComposition(cover) ?? []) : [];
  // An empty list stays: it says that no cover was made for this policy, whichever ones it holds.
  const made = Array.isArray(policy.madeAICovers) ? [...new Set(policy.madeAICovers.filter((id) => typeof id === "string" && id && !id.startsWith("data:")))].slice(0, MADE_AI_COVERS) : undefined;
  return {
    ...policy,
    coverComposition,
    aiCoverComposition,
    ...("editedAICovers" in policy ? { editedAICovers: kept.length ? kept : undefined } : {}),
    ...("madeAICovers" in policy ? { madeAICovers: made } : {}),
    activeCoverVariant: policy.activeCoverVariant === "ai" && aiCoverComposition ? "ai" : "manual",
  };
}

export function getActiveCoverVariant(policy: Pick<Policy, "activeCoverVariant" | "aiCoverComposition">): CoverVariant {
  return policy.activeCoverVariant === "ai" && normalizeCoverComposition(policy.aiCoverComposition) ? "ai" : "manual";
}

export function getActiveCoverComposition(policy: Pick<Policy, "coverComposition" | "aiCoverComposition" | "activeCoverVariant">): CoverComposition | undefined {
  return getActiveCoverVariant(policy) === "ai"
    ? normalizeCoverComposition(policy.aiCoverComposition)
    : normalizeCoverComposition(policy.coverComposition);
}

/**
 * Cover assets can be persisted as an opaque asset id or observed in the
 * browser as the authenticated asset endpoint URL. Exporters need the
 * underlying id so they can load the bytes server-side instead of passing an
 * authenticated URL to an image library.
 */
export function coverAssetIdFromReference(assetId?: string): string | undefined {
  if (!assetId || assetId.startsWith("data:")) return assetId;
  const match = assetId.match(/^\/api\/policycraft\/cover-assets\/([^/?#]+)(?:\?[^#]*)?(?:#.*)?$/);
  return match ? decodeURIComponent(match[1]) : assetId;
}

function isExternalCoverAsset(assetId?: string): boolean {
  const normalized = coverAssetIdFromReference(assetId);
  return Boolean(normalized && !normalized.startsWith("data:") && !normalized.startsWith("/"));
}

export function hasExternalCoverAssets(policy: Policy): boolean {
  const composition = getActiveCoverComposition(policy);
  if (isExternalCoverAsset(policy.company.companyLogo)) return true;
  if (!composition) return false;
  if (isExternalCoverAsset(composition.background.assetId)) return true;
  if (composition.elements.some((element) => (element.type === "image" || element.type === "logo") && isExternalCoverAsset(element.assetId))) return true;
  return composition.elements.some((element) => element.type === "logo") && isExternalCoverAsset(policy.company.companyLogo);
}

/**
 * Local/demo exports can still render the document when a saved private asset
 * cannot be resolved because there is no session. Never turn those IDs into
 * URLs in the export copy, and never mutate the persisted policy.
 */
export function stripExternalActiveCoverAssets(policy: Policy): Policy {
  const composition = getActiveCoverComposition(policy);
  if (!composition) {
    return {
      ...policy,
      company: { ...policy.company, ...(isExternalCoverAsset(policy.company.companyLogo) ? { companyLogo: undefined } : {}) },
    };
  }
  const elements = composition.elements.filter((element) => {
    if (element.type === "image") return !isExternalCoverAsset(element.assetId);
    // A generated cover without its company logo prints the name there, so that layer has to stay.
    if (element.type === "logo") return (composition.generated && !element.assetId) || !isExternalCoverAsset(element.assetId || policy.company.companyLogo);
    return true;
  });
  const background = isExternalCoverAsset(composition.background.assetId)
    ? { ...composition.background, assetId: undefined }
    : composition.background;
  const active = normalizeCoverComposition({ ...composition, background, elements }) || composition;
  return {
    ...policy,
    company: { ...policy.company, ...(isExternalCoverAsset(policy.company.companyLogo) ? { companyLogo: undefined } : {}) },
    ...(getActiveCoverVariant(policy) === "ai" ? { aiCoverComposition: active } : { coverComposition: active }),
  };
}
