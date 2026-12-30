import { SDG_DATA, getPolicyProfile } from "./constants";
import { getPolicyDocumentTheme, getResolvedTypography, runningLogoFit, type DocumentSectionRecipe } from "./document-themes";
import { getEnabledSections, sectionHasContent } from "./sections";
import { getCompanySites, type CoverComposition, type CoverElement, type CoverTextElement, type DocumentTextAlignment, type Policy, type PolicyFeatureImage, type PolicySection, type RichTextBlock } from "./types";
import { COVER_DETAILS_GROUP_ID, COVER_HEIGHT_MM, COVER_WIDTH_MM, coverDetailElements, coverDetailLines, coverDetailRowMm, coverTextValue, getActiveCoverComposition, getActiveCoverVariant, getCoverBindingValue, removeLegacyThemeGradient, withCompanyBrand } from "./cover-composition";
import { coverContrast } from "./cover-gallery/palettes";
import { drawnCoverTextRows, estimateCoverTextWidthMm, resolveCoverTextLayout } from "./cover-renderer";
import { withTitleInPlace } from "./stored-cover-title";
import { pageHeaderMarginMm, pageMarginMm } from "./page-geometry";
import { groupQuantitativeTargets } from "./quantitative";
import { visibleQualitativeEntries, visibleQuantitativeAreas } from "./focus-area-catalog";
import { resolveRevisionHistory } from "./revision-history";
import { reviewMechanismText } from "./review-dates";
import { resolvePolicyListFormatting } from "./list-formatting";
import { collapseSpaces, typesetProse } from "./hyphenation";

export type ContentDensity = "short" | "regular" | "dense";
export type DataTreatment = "formal-tables" | "clean-bullets";

export type RunningHeaderBrand =
  | { kind: "logo"; source: string }
  | { kind: "name"; text: string };

/** Transient author-signature data supplied by an authenticated export caller. */
export type AuthorApprovalRenderData = {
  displayName: string;
  date: string;
  signatureDataUrl: string;
};

export function getRunningHeaderBrand(company: Pick<Policy["company"], "name" | "companyLogo">): RunningHeaderBrand {
  const logo = company.companyLogo?.trim();
  return logo
    ? { kind: "logo", source: logo }
    : { kind: "name", text: company.name || "[Company Name]" };
}

function coverTextLayer(
  id: string,
  binding: "companyName" | "policyTitle",
  geometry: Pick<CoverTextElement, "x" | "y" | "width" | "height">,
  typography: ReturnType<typeof getResolvedTypography>,
  color: string,
): CoverTextElement {
  const title = binding === "policyTitle";
  return {
    id,
    type: "text",
    ...geometry,
    rotation: 0,
    opacity: 1,
    zIndex: title ? 100 : 99,
    visible: true,
    locked: false,
    aspectLocked: false,
    content: { kind: "binding", binding },
    fontFamily: title ? typography.headingFontFamily || typography.fontFamily : typography.fontFamily,
    fontSize: title ? 32 : 12,
    color,
    bold: title,
    italic: false,
    underline: false,
    align: "left",
    lineHeight: title ? 1.08 : 1.2,
    letterSpacing: 0,
  };
}

/** Where the standard cover's content starts in the PDF: 48 CSS pixels inside the page margins, which leave room for a logo in the header. */
export function standardCoverInsetMm(theme: ReturnType<typeof getPolicyDocumentTheme>, hasLogo: boolean): { top: number; side: number } {
  const padding = 48 * 25.4 / 96;
  const margin = pageMarginMm(theme.pageBorder);
  return { top: padding + (hasLogo ? pageHeaderMarginMm(theme.pageBorder, runningLogoFit(theme.logoScale).heightMm) : margin), side: padding + margin };
}

type CoverBox = { x: number; y: number; width: number; height: number };

/** The upright box around an element that may be rotated about its centre. */
function coverBounds({ x, y, width, height, rotation }: CoverBox & { rotation: number }): CoverBox {
  const angle = rotation * Math.PI / 180;
  const boundsWidth = Math.abs(width * Math.cos(angle)) + Math.abs(height * Math.sin(angle));
  const boundsHeight = Math.abs(width * Math.sin(angle)) + Math.abs(height * Math.cos(angle));
  return { x: x + (width - boundsWidth) / 2, y: y + (height - boundsHeight) / 2, width: boundsWidth, height: boundsHeight };
}

const DETAIL_GAP_MM = 5;
const DETAIL_CLEARANCE_MM = 3;
const DETAIL_LINE_HEIGHT = 1.35;
/** Reads well on nearly every saved cover, where the brand colour often does not. */
const DETAIL_INK = "#14181B";
/** Brand text this far from near-black (a luminance of about 0.5) was made light for dark artwork, so the lines follow it. */
const LIGHT_TEXT_CONTRAST = 9;

/**
 * The effective date and revision lines for a cover the user has not authored:
 * directly under the title, or in the nearest spot that is clear of the title,
 * the brand and the page margins.
 */
function projectedCoverDetails(policy: Policy, source: CoverComposition, title: CoverTextElement, brand: CoverElement, companyText: CoverTextElement | undefined, typography: ReturnType<typeof getResolvedTypography>, theme: ReturnType<typeof getPolicyDocumentTheme>): CoverTextElement[] {
  const titleLayout = resolveCoverTextLayout(coverTextValue(policy, title), title, source);
  const brandText = brand.type === "text" ? brand : companyText;
  // Newer AI covers carry the two lines where the artwork leaves room for them. Older ones have
  // layers with the same ids that never printed, so only the group tells them apart.
  const saved = source.elements.filter((element): element is CoverTextElement => element.type === "text" && element.groupId === COVER_DETAILS_GROUP_ID).sort((a, b) => a.y - b.y)[0];
  const fontSize = saved?.fontSize ?? Math.max(9, Math.min(brandText?.fontSize ?? 14, 14, titleLayout.presentation.fontSize * 0.45));
  const lines = coverDetailLines(policy).map(({ text }) => text);
  const needed = Math.max(...[...lines, "Effective date: 00-00-0000"].map((text) => estimateCoverTextWidthMm(text, fontSize))) + 1;

  // A title already placed outside the usual margin keeps the lines lined up with it.
  const margin = pageMarginMm(theme.pageBorder);
  const left = Math.max(0, Math.min(margin, title.x));
  const right = Math.min(COVER_WIDTH_MM, Math.max(COVER_WIDTH_MM - margin, title.x + title.width));
  const width = Math.min(right - left, Math.max(70, needed));
  const height = coverDetailRowMm(fontSize, DETAIL_LINE_HEIGHT) * 2;
  const lastX = right - width;
  const lastY = COVER_HEIGHT_MM - margin - height;

  // An upright title only occupies its lines, not the whole box saved for it.
  const drawn = drawnCoverTextRows(title, titleLayout);
  const titleBounds = title.rotation ? coverBounds(title) : { ...title, height: Math.min(title.height, drawn.lines.length * drawn.rowMm) };
  const taken = [titleBounds, coverBounds(brand)];
  const isClear = (x: number, y: number) => taken.every((box) => x >= box.x + box.width + DETAIL_CLEARANCE_MM || x + width <= box.x - DETAIL_CLEARANCE_MM
    || y >= box.y + box.height + DETAIL_CLEARANCE_MM || y + height <= box.y - DETAIL_CLEARANCE_MM);

  const alignedX = title.align === "right" ? title.x + title.width - width : title.align === "center" ? title.x + (title.width - width) / 2 : title.x;
  const wanted = { x: Math.min(lastX, Math.max(left, alignedX)), y: saved?.y ?? titleBounds.y + titleBounds.height + DETAIL_GAP_MM };
  let spot = { x: wanted.x, y: Math.min(wanted.y, lastY) };
  if (wanted.y > lastY || !isClear(wanted.x, wanted.y)) {
    let nearest = Infinity;
    for (const x of new Set([wanted.x, left, (left + lastX) / 2, lastX])) {
      for (let y = margin; y <= lastY; y += 1) {
        const distance = Math.hypot(x - wanted.x, y - wanted.y);
        if (distance < nearest && isClear(x, y)) {
          nearest = distance;
          spot = { x, y };
        }
      }
    }
  }

  return coverDetailElements(policy, {
    ...spot,
    width,
    fontFamily: saved?.fontFamily ?? brandText?.fontFamily ?? typography.fontFamily,
    fontSize,
    color: saved?.color ?? (brandText && coverContrast(brandText.color, DETAIL_INK) >= LIGHT_TEXT_CONTRAST ? brandText.color : DETAIL_INK),
    align: title.align,
    lineHeight: DETAIL_LINE_HEIGHT,
    zIndex: title.zIndex + 1,
  });
}

/** Returns a display-only cover projection; the persisted composition stays unchanged. */
function projectCoverComposition(composition: CoverComposition, policy: Policy, typography: ReturnType<typeof getResolvedTypography>, theme: ReturnType<typeof getPolicyDocumentTheme>): CoverComposition {
  const visible = composition.elements.filter((element) => element.visible);
  const textLayers = visible.filter((element): element is CoverTextElement => element.type === "text");
  const logoLayers = visible.filter((element) => element.type === "logo");
  const isMetadataFurniture = (element: CoverElement) => element.type === "image"
    && /metadata[-_ ]?(?:rule|divider|backdrop)|document[-_ ]?control/i.test(`${element.id} ${element.altText}`);
  const artwork = visible.filter((element) => element.type !== "text" && element.type !== "logo" && !isMetadataFurniture(element));

  const titleSource = textLayers.find((element) => element.content.kind === "binding" && element.content.binding === "policyTitle")
    || textLayers.find((element) => /title/i.test(element.id));
  const title = titleSource
    ? { ...titleSource, content: { kind: "binding" as const, binding: "policyTitle" as const }, color: theme.colors.primary }
    : coverTextLayer("policy-title", "policyTitle", { x: 24, y: 78, width: 162, height: 64 }, typography, theme.colors.primary);

  const companySource = textLayers.find((element) => element.content.kind === "binding" && element.content.binding === "companyName")
    || textLayers.find((element) => /company|brand/i.test(element.id));
  const logoSource = logoLayers.find((element) => element.assetId || policy.company.companyLogo);
  const hasLogo = Boolean(policy.company.companyLogo || logoSource?.assetId);
  let brand: CoverElement;
  if (hasLogo) {
    const source = logoSource || companySource;
    brand = source && source.type === "logo"
      ? { ...source, assetId: policy.company.companyLogo || source.assetId }
      : {
          id: "company-logo",
          type: "logo",
          x: source?.x ?? 24,
          y: source?.y ?? 24,
          width: source?.width ?? 80,
          height: Math.max(24, source?.height ?? 24),
          rotation: source?.rotation ?? 0,
          opacity: source?.opacity ?? 1,
          zIndex: 99,
          visible: true,
          locked: false,
          aspectLocked: true,
          fit: "contain",
          focalPoint: { x: 50, y: 50 },
          altText: "Company logo",
        };
  } else {
    const nameGeometry = companySource;
    brand = companySource
      ? { ...companySource, content: { kind: "binding" as const, binding: "companyName" as const } }
      : coverTextLayer("company-name", "companyName", {
          x: 24,
          y: 24,
          width: 162,
          height: 18,
        }, typography, theme.colors.muted);
    if (nameGeometry && brand.type === "text") {
      brand = { ...brand, x: nameGeometry.x, y: nameGeometry.y, width: nameGeometry.width, height: Math.max(18, nameGeometry.height) };
    }
  }

  const titleTop = Math.min(233, Math.max(title.y, brand.y + brand.height + 10));
  const overlayZ = Math.max(99, ...artwork.map((element) => element.zIndex + 1));
  const projectedTitle = { ...title, y: titleTop, zIndex: overlayZ + 1 };
  const projectedBrand = { ...brand, zIndex: overlayZ };
  const details = projectedCoverDetails(policy, composition, projectedTitle, projectedBrand, companySource, typography, theme);
  return { ...composition, elements: [...artwork, projectedBrand, projectedTitle, ...details].sort((left, right) => left.zIndex - right.zIndex) };
}

/** What a cover that is not authored prints today, including detail lines that are still empty. */
export function projectLegacyCover(policy: Policy, composition: CoverComposition): CoverComposition {
  const theme = getPolicyDocumentTheme(policy);
  const cleaned = theme.background.kind === "solid" && composition.sourceTemplateId !== "custom" ? removeLegacyThemeGradient(composition) : composition;
  return projectCoverComposition(cleaned, policy, getResolvedTypography(policy), theme);
}

/** The layers that print: an authored cover as saved (a generated one with the current brand, a title made for other words in the size that fits these), any other cover as its projection. */
function printedCover(policy: Policy, composition: CoverComposition): CoverComposition {
  if (composition.authored) {
    const branded = withTitleInPlace(policy, withCompanyBrand(policy, composition));
    return { ...branded, elements: branded.elements.filter((element) => element.visible) };
  }
  const projected = projectLegacyCover(policy, composition);
  return { ...projected, elements: projected.elements.filter((element) => element.type !== "text" || element.groupId !== COVER_DETAILS_GROUP_ID || coverTextValue(policy, element).trim()) };
}

export type DocumentSectionContent =
  | { type: "narrative"; text: string; sites?: ReturnType<typeof getCompanySites> }
  | { type: "focus"; areas: string[] }
  | { type: "qualitative"; groups: { area: string; items: string[] }[] }
  | { type: "quantitative"; areas: Policy["quantitative"] }
  | { type: "sdg"; goals: { number: number; label: string; color: string }[] }
  | { type: "responsibilities"; entries: Policy["responsibilities"] }
  | { type: "revision"; entries: NonNullable<Policy["revisionHistory"]> }
  | { type: "custom"; blocks: RichTextBlock[] };

export type DocumentRenderSection = {
  id: string;
  kind: PolicySection["kind"];
  title: string;
  index: number;
  density: ContentDensity;
  recipe: DocumentSectionRecipe;
  content: DocumentSectionContent;
};

export type DocumentRenderModel = {
  theme: ReturnType<typeof getPolicyDocumentTheme>;
  typography: ReturnType<typeof getResolvedTypography>;
  dataTreatment: DataTreatment;
  listFormatting: ReturnType<typeof resolvePolicyListFormatting>;
  featureImage?: PolicyFeatureImage;
  cover: {
    variant: "manual" | "ai";
    policyLabel: string;
    companyName: string;
    logo?: string;
    metadata: { label: string; value: string }[];
    /** Effective date and revision, as printed under the title of the standard cover. Empty values are left out. */
    details: { id: string; text: string }[];
    composition?: CoverComposition;
  };
  tocEntries: { id: string; index: number; title: string }[];
  sections: DocumentRenderSection[];
  acknowledgement?: {
    title: string;
    statement: string;
    fields: { label: string; value?: string }[];
    authorApproval?: AuthorApprovalRenderData;
  };
  footer: {
    documentNumber: string;
    effectiveDate: string;
    reviewDate: string;
    revision: string;
  };
};

function formatAcknowledgementDate(value?: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (!match) return trimmed;
  const [, year, month, day] = match;
  return `${day.padStart(2, "0")}-${month.padStart(2, "0")}-${year}`;
}

export function buildDocumentRenderModel(policy: Policy, authorApproval?: AuthorApprovalRenderData): DocumentRenderModel {
  const theme = getPolicyDocumentTheme(policy);
  const typography = getResolvedTypography(policy);
  const profile = getPolicyProfile(policy.policyType);
  const enabledSections = getEnabledSections(policy).filter(
    (section) => section.kind === "preface" || sectionHasContent(policy, section),
  );
  const sections = enabledSections.map((section, zeroIndex) => ({
    id: section.id,
    kind: section.kind,
    title: section.title,
    index: zeroIndex + 1,
    density: estimateSectionDensity(policy, section),
    recipe: theme.layout.sectionRecipes[section.kind],
    content: typesetSectionContent(getSectionContent(policy, section), theme.textAlignment),
  }));
  const companyName = policy.company.name || "[Company Name]";

  return {
    theme,
    typography,
    // The design selects the document's structural language; this explicit
    // customization selects how policy data is presented within that design.
    dataTreatment: policy.visualStyle === "corporate" ? "formal-tables" : "clean-bullets",
    listFormatting: resolvePolicyListFormatting(policy),
    featureImage: policy.featureImage && theme.imageSupport.includes(policy.featureImage.placement)
      ? structuredClone(policy.featureImage)
      : undefined,
    cover: {
      policyLabel: profile.label,
      companyName,
      logo: policy.company.companyLogo,
      metadata: [
        { label: "Document No.", value: getCoverBindingValue(policy, "documentNumber") },
        { label: "Effective Date", value: getCoverBindingValue(policy, "effectiveDate") },
        { label: "Revision", value: getCoverBindingValue(policy, "revision") },
        { label: "Next Review", value: getCoverBindingValue(policy, "nextReview") },
      ],
      details: coverDetailLines(policy),
      variant: getActiveCoverVariant(policy),
      composition: (() => {
        const composition = getActiveCoverComposition(policy);
        return composition ? printedCover(policy, composition) : undefined;
      })(),
    },
    tocEntries: sections.map(({ id, index, title }) => ({ id, index, title })),
    sections,
    acknowledgement: policy.showAcknowledgement
      ? {
          title: "Employee Acknowledgement Form",
          statement: `I acknowledge that I have read and understood the ${profile.label} of ${companyName} and agree to uphold its commitments in my work.`,
          fields: (() => {
            const values = policy.employeeAcknowledgement;
            return [
              { label: "Employee Name", value: values?.employeeName?.trim() || undefined },
              { label: "Employee ID", value: values?.employeeId?.trim() || undefined },
              { label: "Department", value: values?.department?.trim() || undefined },
              { label: "Date", value: formatAcknowledgementDate(values?.date) },
              { label: "Signature" },
            ];
          })(),
          authorApproval,
        }
      : undefined,
    footer: {
      documentNumber: getCoverBindingValue(policy, "documentNumber"),
      effectiveDate: getCoverBindingValue(policy, "effectiveDate"),
      reviewDate: getCoverBindingValue(policy, "nextReview"),
      revision: getCoverBindingValue(policy, "revision"),
    },
  };
}

export function estimateSectionDensity(policy: Policy, section: PolicySection): ContentDensity {
  const { characters, items, cells } = getSectionMetrics(policy, section);
  if (characters >= 1400 || items >= 12 || cells >= 48) return "dense";
  if (characters <= 360 && items <= 4 && cells <= 12) return "short";
  return "regular";
}

function getSectionContent(policy: Policy, section: PolicySection): DocumentSectionContent {
  switch (section.kind) {
    case "preface": return { type: "narrative", text: policy.declaration.preface };
    case "declaration": return { type: "narrative", text: policy.declaration.declaration };
    case "scope": return { type: "narrative", text: policy.declaration.scope, sites: getCompanySites(policy.company) };
    case "definitions": return { type: "narrative", text: policy.definitions?.content || "" };
    case "focus": return { type: "focus", areas: policy.focusAreas.filter(Boolean) };
    case "qualitative": return {
      type: "qualitative",
      groups: visibleQualitativeEntries(policy)
        .filter(([, items]) => items.length > 0)
        .map(([area, items]) => ({ area, items })),
    };
    case "quantitative": return {
      type: "quantitative",
      areas: visibleQuantitativeAreas(policy).filter((area) => area.targets.some((target) => target.target)),
    };
    case "sdg": return {
      type: "sdg",
      goals: policy.sdgs.map((number) => {
        const goal = SDG_DATA.find((item) => item.n === number);
        return { number, label: goal?.label || `Goal ${number}`, color: goal?.c || "#666666" };
      }),
    };
    case "responsibilities": return { type: "responsibilities", entries: policy.responsibilities };
    case "monitoring": return { type: "narrative", text: policy.monitoring };
    case "review": return { type: "narrative", text: reviewMechanismText(policy) };
    case "revision": return {
      type: "revision",
      entries: resolveRevisionHistory(policy.revisionHistory, policy.company.effectiveDate, policy.company.lastReviewDate, policy.company.reviewFrequency),
    };
    case "custom": return { type: "custom", blocks: section.blocks || [] };
  }
}

// Running prose is spaced and, when justified, hyphenated. Labels such as
// roles, card titles and table headers only lose stray double spaces.
// Quantitative targets are typeset by the renderers after
// formatQuantitativeTargetSentence, whose patterns need the plain words.
function typesetSectionContent(content: DocumentSectionContent, alignment: DocumentTextAlignment): DocumentSectionContent {
  const prose = (text: string) => typesetProse(text, alignment);
  switch (content.type) {
    case "narrative": return { ...content, text: prose(content.text) };
    case "focus": return { ...content, areas: content.areas.map((area) => {
      const [title, ...rest] = area.split("\n");
      return [collapseSpaces(title), ...rest.map(prose)].join("\n");
    }) };
    case "qualitative": return { ...content, groups: content.groups.map((group) => ({ ...group, items: group.items.map(prose) })) };
    case "responsibilities": return { ...content, entries: content.entries.map((entry) => ({ ...entry, role: collapseSpaces(entry.role), duty: prose(entry.duty) })) };
    case "revision": return { ...content, entries: content.entries.map((entry) => ({ ...entry, description: prose(entry.description) })) };
    case "custom": return { ...content, blocks: content.blocks.map((block) => block.type === "table"
      ? { ...block, columns: block.columns?.map(collapseSpaces), rows: block.rows?.map((row) => row.map(prose)) }
      : { ...block, text: prose(block.text) }) };
    default: return content;
  }
}

function getSectionMetrics(policy: Policy, section: PolicySection) {
  const content = getSectionContent(policy, section);
  switch (content.type) {
    case "narrative": {
      const siteCharacters = (content.sites || []).reduce(
        (total, site) => total + `${site.location}${site.address}${site.primaryFunction}`.length,
        0,
      );
      return { characters: content.text.length + siteCharacters, items: content.sites?.length || 1, cells: (content.sites?.length || 0) * 3 };
    }
    case "focus": return { characters: content.areas.join(" ").length, items: content.areas.length, cells: 0 };
    case "qualitative": return {
      characters: content.groups.reduce((total, group) => total + group.area.length + group.items.join(" ").length, 0),
      items: content.groups.reduce((total, group) => total + group.items.length, content.groups.length),
      cells: 0,
    };
    case "quantitative": {
      const groups = groupQuantitativeTargets(content.areas);
      const targets = groups.flatMap((group) => group.targets);
      return {
        characters: targets.reduce((total, target) => total + `${target.target}${target.baseline}${target.deadline}`.length, 0),
        items: targets.length,
        cells: groups.length * 3,
      };
    }
    case "sdg": return { characters: content.goals.reduce((total, goal) => total + goal.label.length, 0), items: content.goals.length, cells: 0 };
    case "responsibilities": return {
      characters: content.entries.reduce((total, entry) => total + entry.role.length + entry.duty.length, 0),
      items: content.entries.length,
      cells: content.entries.length * 2,
    };
    case "revision": return {
      characters: content.entries.reduce((total, entry) => total + entry.revisionNo.length + entry.date.length + entry.description.length, 0),
      items: content.entries.length,
      cells: content.entries.length * 3,
    };
    case "custom": return {
      characters: content.blocks.reduce((total, block) => total + block.text.length + (block.columns || []).join(" ").length + (block.rows || []).flat().join(" ").length, 0),
      items: content.blocks.length,
      cells: content.blocks.reduce((total, block) => total + (block.rows || []).length * (block.columns || []).length, 0),
    };
  }
}
