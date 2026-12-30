import {
  AlignmentType,
  Bookmark,
  BorderStyle,
  Document,
  Footer,
  FrameAnchorType,
  FrameWrap,
  Header,
  HeightRule,
  HorizontalPositionAlign,
  HorizontalPositionRelativeFrom,
  ImageRun,
  InternalHyperlink,
  LevelFormat,
  LineRuleType,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  SectionType,
  ShadingType,
  TabStopType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextDirection,
  TextRun,
  TextWrappingType,
  type TableVerticalAlign,
  VerticalAlign,
  VerticalPositionAlign,
  VerticalPositionRelativeFrom,
  WidthType,
  type ParagraphChild,
  ImportedXmlComponent,
  docPropertiesUniqueNumericIdGen,
} from "docx";
import { AsyncLocalStorage } from "node:async_hooks";
import { A4, pageBorderSpaceMm, pageFooterDistanceMm, pageHeaderLogoTopMm, pageMarginMm } from "../page-geometry";
import { getPolicyDocumentTheme, logoScaleFactor, runningLogoFit } from "../document-themes";
import { decodeLogoDataUrl, fitRunningLogo, prepareRunningLogo, withTrimmedCoverLogos } from "../running-logo";
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { buildDocumentRenderModel, getRunningHeaderBrand, type AuthorApprovalRenderData, type DocumentRenderModel, type DocumentRenderSection } from "../document-render-model";
import { documentHex, tableLabelAlignment, tableLineColor, type DocumentThemeDefinition, type ResolvedDocumentThemeDefinition } from "../document-themes";
import { formatQuantitativeTargetSentence, groupQuantitativeTargets, normalizePolicyQuantitative, type QuantitativeTargetGroup } from "../quantitative";
import { typesetProse } from "../hyphenation";
import { escapeXml, printableData } from "../plain-text";
import { convertSoftHyphens } from "./soft-hyphens";
import { COVER_DETAILS_GROUP_ID, COVER_HEIGHT_MM, STANDARD_COVER_DETAILS, coverTextValue, getCoverTextPresentation, type CoverTextSource } from "../cover-composition";
import type { CoverElement, DocumentTextAlignment, Policy, QuantitativeArea, RichTextBlock } from "../types";
import { DEFAULT_TYPOGRAPHY } from "../typography";
import { embedDocumentFontStyles, embeddedDocumentFonts } from "./document-fonts";
import { TALL_LINE, coverFallbackFont, coverFontRuns, coverLetterMetrics, drawnCoverTextRows, hasTallMarks, measureCoverTextMm, resolveCoverTextLayout } from "../cover-renderer";
import { renderCoverLayers, renderCoverRaster } from "../cover-raster";
import { coverWordEffects, coverWordFont, embedCoverFonts } from "./cover-fonts";
import { cssLineMetrics, typstFontFamily } from "../typst/fonts";
import { listMarkerText } from "../list-formatting";
import { fontLineMetrics } from "../typst/fonts";

type Typography = NonNullable<Policy["typography"]>;
type DocBlock = Paragraph | Table;
type LogoImage = { data: Uint8Array; type: "png" | "jpg"; width: number; height: number; /** Vector artwork, which may be drawn larger than its pixels. */ scalable?: boolean } | null;

/** The page each contents target (section id, "acknowledgement") is on, as laid out by Typst. */
export type DocxPageNumbers = { anchors: Record<string, number> };
export type DocxOptions = { pages?: DocxPageNumbers };

const PAGE_WIDTH = 11906;
const PAGE_HEIGHT = 16838;
// docx ImageRun transformations are expressed in pixels, while the page
// dimensions above are Word twips. Use the 96-DPI A4 pixel canvas so a
// custom cover reaches the page edges in Word just as it does in preview.
const A4_WIDTH_PX = Math.round(A4.widthMm / 25.4 * 96);
const A4_HEIGHT_PX = Math.round(A4.heightMm / 25.4 * 96);
const COVER_MM_TO_PX = 96 / 25.4;
const COVER_MM_TO_EMU = 36000;
const geometry = new AsyncLocalStorage<number>();
const docPropertyIds = new AsyncLocalStorage<() => number>();
const pageMargin = () => geometry.getStore() ?? 1000;
const contentWidth = () => PAGE_WIDTH - pageMargin() * 2;
const CELL_MARGIN = 120;
const QUANTITATIVE_NUMBER_WIDTH = 1000;

function docxContentAlignment(value: DocumentTextAlignment = "justify"): typeof AlignmentType[keyof typeof AlignmentType] {
  return value === "center" ? AlignmentType.CENTER : value === "right" ? AlignmentType.RIGHT : value === "left" ? AlignmentType.LEFT : AlignmentType.JUSTIFIED;
}

// Table cell paragraphs otherwise inherit the document's justified default.
function docxTableLabelAlignment(value: DocumentTextAlignment) {
  return docxContentAlignment(tableLabelAlignment(value));
}

/**
 * Word works the contents page numbers out for itself (see `contentsPageHeader`);
 * `options.pages` is what viewers that never update fields show instead.
 */
export async function generateDocx(policy: Policy, approval?: AuthorApprovalRenderData, options: DocxOptions = {}): Promise<Buffer> {
  // The docx package writes control characters as they are, and Word then refuses the file. Cleaned here, no text can get around it.
  const inputPolicy = printableData(policy);
  const authorApproval = printableData(approval);
  const theme = getPolicyDocumentTheme(inputPolicy);
  const margin = theme.collection === "professional" || theme.pageBorder.enabled ? Math.round(pageMarginMm(theme.pageBorder) * A4.pointsPerMm * 20) : 1000;
  return geometry.run(margin, () => docPropertyIds.run(docPropertiesUniqueNumericIdGen(), () => generateDocxDocument(inputPolicy, authorApproval, options.pages)));
}

const bookmarkNames = new WeakMap<object, Map<string, string>>();

/**
 * A section's Word bookmark. PAGEREF only resolves names that start with a
 * letter and hold letters, digits and underscores (40 at most), which section
 * ids ("standard-focus") do not; names stay unique within a document.
 */
function wordBookmark(model: DocumentRenderModel, id: string): string {
  let names = bookmarkNames.get(model);
  if (!names) bookmarkNames.set(model, names = new Map());
  let name = names.get(id);
  if (!name) {
    const clean = id.replace(/[^A-Za-z0-9_]/g, "_");
    const base = /^[A-Za-z]/.test(clean) ? clean : `a_${clean}`;
    const taken = new Set(names.values());
    name = base.slice(0, 40);
    for (let copy = 2; taken.has(name); copy++) name = `${base.slice(0, 40 - String(copy).length - 1)}_${copy}`;
    names.set(id, name);
  }
  return name;
}

function drawingAltText(name: string, description = name) {
  const nextId = docPropertyIds.getStore();
  if (!nextId) throw new Error("Word drawing properties must be created during DOCX generation.");
  return { id: String(nextId()), title: name, description, name };
}
async function generateDocxDocument(inputPolicy: Policy, authorApproval?: AuthorApprovalRenderData, pages?: DocxPageNumbers): Promise<Buffer> {
  const policy = await withTrimmedCoverLogos(normalizePolicyQuantitative(inputPolicy));
  const model = buildDocumentRenderModel(policy, authorApproval);
  const { theme, typography } = model;
  const spacingScale = densityScale(theme.density);
  const logoImage = await logoFromDataUrl(policy.company.companyLogo);
  // Both the running header and the standard cover draw the logo cropped to its artwork. A
  // vector logo has nothing to crop, and its header copy is 4x size, so the cover keeps its own.
  const headerLogo = await runningLogoFromDataUrl(policy.company.companyLogo);
  const coverLogo = headerLogo?.scalable ? logoImage : headerLogo;
  const featureImage = await logoFromDataUrl(model.featureImage?.dataUrl);
  const logoAlignment = policy.logoPosition === "right" ? AlignmentType.RIGHT : policy.logoPosition === "center" ? AlignmentType.CENTER : AlignmentType.LEFT;
  const sdgImages = policy.sdgDisplay === "tiles" ? await loadSdgImages(policy.sdgs) : new Map<number, Uint8Array>();
  const children: DocBlock[] = [];

  // Keep artwork as a full-page image and emit every visible composition
  // layer as a separate editable Word object.
  const customCover = model.cover.composition
    ? await customCoverImage(policy, model, false, false)
    : null;
  const customCoverElements = customCover ? await buildEditableCustomCoverElements(policy, model) : [];
  if (!customCover) {
    // Keep the cover clean. The logo is supplied by the default running header.
    children.push(...buildCover(model, coverLogo, logoAlignment));
  }
  if (model.featureImage?.placement === "cover" && featureImage) {
    children.push(imageParagraph(featureImage, AlignmentType.CENTER, 520, 220, 120, model.featureImage.altText));
  }
  // The contents pages are Word sections of their own, because their header carries the page numbers.
  const contents = policy.showTableOfContents && theme.collection === "professional" ? contentsLayout(model, headerLogo, pages) : [];
  const coverChildren = contents.length && !customCover ? children.splice(0) : [];
  if (contents.length) {
    // The section breaks around the contents already start new pages.
  } else if (policy.showTableOfContents) {
    // A custom cover already ends with a NEXT_PAGE section break. Adding a
    // leading page break here would create an entirely blank page after it.
    if (!customCover) children.push(new Paragraph({ children: [new PageBreak()] }));
    children.push(...buildToc(model, pages), new Paragraph({ children: [new PageBreak()] }));
  } else if (!customCover) {
    children.push(new Paragraph({ children: [new PageBreak()] }));
  }

  if (model.featureImage?.placement === "section" && featureImage) {
    children.push(imageParagraph(featureImage, AlignmentType.CENTER, 520, 230, 220, model.featureImage.altText));
  }

  model.sections.forEach((section, index) => {
    const content = renderSectionContent(section, model, policy, sdgImages, sectionContentWidth(section, theme));
    const beforeAcknowledgement = theme.collection === "professional" && Boolean(model.acknowledgement) && index === model.sections.length - 1;
    // Word drops the space above a heading after a page break, but not at the start of a Word section.
    children.push(...wrapSection(section, content, model, spacingScale, !beforeAcknowledgement, contents.length > 0 && !children.length));
  });

  if (model.acknowledgement) {
    if (theme.collection !== "professional") children.push(new Paragraph({ children: [new PageBreak()] }));
    children.push(...await buildAcknowledgement(model));
  }

  const primary = documentHex(theme.colors.primary);
  const ink = documentHex(theme.colors.ink);
  const pageBorderDefinition = (display: "allPages" | "firstPage" | "notFirstPage") => ({
    pageBorders: { display, offsetFrom: "page" as const },
    // Native Word page-edge borders support at most 31 points of spacing.
    // Text-relative offsets can exceed that limit and hug the content.
    ...Object.fromEntries(["pageBorderTop", "pageBorderRight", "pageBorderBottom", "pageBorderLeft"].map(side => [side, { style: BorderStyle.SINGLE, color: documentHex(theme.pageBorder.color || theme.colors.primary), size: theme.pageBorder.widthPt * 8, space: Math.round(pageBorderSpaceMm(theme.pageBorder) * A4.pointsPerMm) }]))
  });
  const pageBorders = theme.pageBorder.enabled
    ? pageBorderDefinition(theme.pageBorder.scope === "cover" ? "firstPage" : theme.pageBorder.scope === "all-except-cover" ? "notFirstPage" : "allPages")
    : undefined;
  // A custom cover is its own Word section. Use section-specific borders so
  // "except cover" still borders the first body page, and "cover only" does
  // not accidentally border the first page of the body section.
  const customCoverBorders = theme.pageBorder.enabled && theme.pageBorder.scope !== "all-except-cover" ? pageBorderDefinition("allPages") : undefined;
  const customBodyBorders = theme.pageBorder.enabled && theme.pageBorder.scope !== "cover" ? pageBorderDefinition("allPages") : undefined;
  const pageSize = { width: PAGE_WIDTH, height: PAGE_HEIGHT };
  // With contents pages the cover is a section of its own too, custom or not.
  const separateCover = Boolean(customCover) || contents.length > 0;
  const regularPage = {
    size: pageSize,
    ...(separateCover ? (customBodyBorders ? { borders: customBodyBorders } : {}) : (pageBorders ? { borders: pageBorders } : {})),
    margin: {
      top: pageMargin(),
      right: pageMargin(),
      bottom: pageMargin(),
      left: pageMargin(),
      footer: Math.round(pageFooterDistanceMm(theme.pageBorder) * A4.pointsPerMm * 20),
      // Word's default header distance would put the logo on a wide border.
      ...(theme.pageBorder.enabled ? { header: Math.round(pageHeaderLogoTopMm(theme.pageBorder) * A4.pointsPerMm * 20) } : {}),
    },
  };
  const { composition } = model.cover;
  const coverText = composition?.elements.flatMap((element) => element.type === "text"
    ? coverTextFonts(policy, element, composition)
    : []) ?? [];
  const fontFamilies = [
    typography.fontFamily,
    typography.headingFontFamily || typography.fontFamily,
    ...coverText.flatMap(({ family, own }) => own ? [] : [family]),
  ];
  const doc = new Document({
    fonts: await embeddedDocumentFonts(fontFamilies),
    creator: "PolicyCraft",
    title: `${model.cover.policyLabel} - ${model.cover.companyName}`,
    styles: {
      default: {
        document: { run: { font: typography.fontFamily, size: Math.round(typography.paragraphSize * 2), color: ink }, paragraph: { alignment: docxContentAlignment(model.theme.textAlignment) } },
      },
      paragraphStyles: [
        {
          id: "PolicyHeading",
          name: "Policy Heading",
          basedOn: "Normal",
          next: "PolicyBody",
          quickFormat: true,
          run: { font: typography.headingFontFamily || typography.fontFamily, size: Math.round(typography.headingSize * 2), bold: true, color: documentHex(theme.colors.primary) },
          paragraph: { alignment: docxContentAlignment(model.theme.textAlignment), keepNext: true, spacing: { before: Math.round(300 * spacingScale), after: Math.round(180 * spacingScale) } },
        },
        {
          id: "PolicyBody",
          name: "Policy Body",
          basedOn: "Normal",
          next: "PolicyBody",
          quickFormat: true,
          run: { font: typography.fontFamily, size: Math.round(typography.paragraphSize * 2), color: ink },
          paragraph: { alignment: docxContentAlignment(model.theme.textAlignment), spacing: { after: Math.round(150 * spacingScale), ...bodyLineSpacing(typography) } },
        },
      ],
    },
    numbering: {
      config: [
        {
          reference: "policy-bullets",
          levels: [{
            level: 0,
            format: LevelFormat.BULLET,
            text: "•",
            alignment: AlignmentType.LEFT,
            style: {
              run: { color: primary, font: typography.fontFamily },
              paragraph: { indent: { left: 420, hanging: 220 }, spacing: { after: 90, ...bodyLineSpacing(typography) } },
            },
          }],
        },
        {
          reference: "policy-numbering",
          levels: [{
            level: 0,
            format: LevelFormat.DECIMAL,
            text: "%1.",
            alignment: AlignmentType.LEFT,
            style: {
              run: { color: primary, bold: true, font: typography.fontFamily },
              paragraph: { indent: { left: 420, hanging: 220 }, spacing: { after: 90, ...bodyLineSpacing(typography) } },
            },
          }],
        },
      ],
    },
    sections: [
      ...(customCover ? [{
        properties: {
          page: { size: pageSize, ...(customCoverBorders ? { borders: customCoverBorders } : {}), margin: { top: 0, right: 0, bottom: 0, left: 0 } },
        },
        // Keep the artwork and editable text/media layers in the document body.
        children: [customCoverParagraph(customCover, customCoverElements)],
      }] : [{
        properties: { page: { ...regularPage, ...(pageBorders ? { borders: pageBorders } : {}) }, titlePage: true },
        // The preview keeps the cover free of running furniture; Word needs an
        // explicit first-page header/footer to achieve the same composition.
        headers: { first: buildPageBackgroundHeader(model), default: buildHeader(model, headerLogo, logoAlignment) },
        footers: { first: new Footer({ children: [new Paragraph("")] }), default: buildFooter(model) },
        children: contents.length ? coverChildren : children,
      }]),
      ...contents.map((page) => ({
        properties: { type: SectionType.NEXT_PAGE, page: { ...regularPage, margin: { ...regularPage.margin, top: -page.top } } },
        headers: { default: contentsPageHeader(page, model, headerLogo, logoAlignment, pages) },
        footers: { default: buildFooter(model) },
        children: page.children,
      })),
      ...(separateCover ? [{
        properties: { type: SectionType.NEXT_PAGE, page: regularPage },
        headers: { default: buildHeader(model, headerLogo, logoAlignment) },
        footers: { default: buildFooter(model) },
        children,
      }] : []),
    ],
  });

  const packed = await embedDocumentFontStyles(await convertSoftHyphens((await Packer.toBuffer(doc)) as Buffer), fontFamilies);
  return embedCoverFonts(packed, coverText.flatMap(({ own }) => own ?? []));
}


function coverTitleParagraph(text: string, theme: DocumentThemeDefinition, typography: Typography, size = 64, color?: string, alignment: typeof AlignmentType[keyof typeof AlignmentType] = AlignmentType.LEFT): Paragraph {
  return new Paragraph({
    alignment,
    spacing: { after: 140 },
    children: [new TextRun({ text, bold: true, color: color || documentHex(theme.colors.primary), size, font: typography.headingFontFamily || typography.fontFamily })],
  });
}

function coverCompanyParagraph(text: string, theme: DocumentThemeDefinition, typography: Typography, color?: string, alignment: typeof AlignmentType[keyof typeof AlignmentType] = AlignmentType.LEFT): Paragraph {
  return new Paragraph({
    alignment,
    spacing: { after: 280 },
    children: [new TextRun({ text, color: color || documentHex(theme.colors.muted), size: 25, font: typography.fontFamily })],
  });
}


function buildCover(model: DocumentRenderModel, logo: LogoImage, logoAlignment: typeof AlignmentType[keyof typeof AlignmentType]): DocBlock[] {
  const { theme, typography, cover } = model;
  // The logo keeps its proportions inside the size-slider box (it was forced to 165 x 76).
  const factor = logoScaleFactor(theme.logoScale);
  const logoSize = logo ? containedSize(logo, Math.round(165 * factor), Math.round(76 * factor)) : null;
  const brand = logo && logoSize
    ? imageParagraph(logo, logoAlignment, logoSize.width, logoSize.height, 360, "Company logo")
    : coverCompanyParagraph(cover.companyName, theme, typography, undefined, logoAlignment);

  return [
    spacer(720),
    brand,
    spacer(520),
    coverTitleParagraph(cover.policyLabel, theme, typography, 72, undefined, logoAlignment),
    ...cover.details.map(({ text }, index) => new Paragraph({
      alignment: logoAlignment,
      spacing: { before: index ? 0 : STANDARD_COVER_DETAILS.marginTopPx * 15, after: 0, line: Math.round(240 * STANDARD_COVER_DETAILS.lineHeight / 1.2) },
      children: [new TextRun({ text, font: typography.fontFamily, size: STANDARD_COVER_DETAILS.fontSizePx * 1.5, color: documentHex(theme.colors.muted) })],
    })),
  ];
}

/** The contents entries: every section, then the acknowledgement when the policy has one. */
function tocEntries(model: DocumentRenderModel) {
  return model.acknowledgement
    ? [...model.tocEntries, { id: "acknowledgement", index: model.tocEntries.length + 1, title: model.acknowledgement.title }]
    : model.tocEntries;
}

type TocEntry = ReturnType<typeof tocEntries>[number];
type ContentsRow = { entry: TocEntry; lines: string[] };
/** One contents page: where its text starts (twips from the page top), its rows, and where the first row is. */
type ContentsPage = { top: number; rowsTop: number; rows: ContentsRow[]; children: DocBlock[] };

const CONTENTS_HEADING_LINE = 440;
const CONTENTS_HEADING_AFTER = 597;
const CONTENTS_ROW_AFTER = 340;
const CONTENTS_NUMBER_WIDTH = 900;
const HEADER_AFTER = 480;
const CJK = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
const CONTENTS_TOKEN = new RegExp(` ?(?:${CJK.source}|(?:(?!${CJK.source})\\S)+)`, "g");
const contentsRowLine = (typography: Typography) => Math.round(10.5 * typography.lineSpacing * 20);

/** The height Word gives a line of a font, in em. */
function wordLineHeight(family: string) {
  try {
    const m = fontLineMetrics(family);
    if (m.useTypo) return m.typoAscent + m.typoDescent + m.typoLineGap;
    const win = m.winAscent + m.winDescent;
    return win + Math.max(0, m.hheaLineGap - (win - m.hheaAscent - m.hheaDescent));
  } catch {
    return 1.25;
  }
}

/**
 * Breaks a contents title where it could run into the page numbers. Widths are
 * generous, so Word never wraps a line again: the number beside a row relies on
 * knowing how tall every row above it is.
 */
function contentsTitleLines(title: string, family: string, widthTwips: number): string[] {
  const em = (char: string) => CJK.test(char) ? 1.02 : /mono/i.test(family) ? 0.6 : /[MW@%mw]/.test(char) ? 0.95 : /[A-Z&]/.test(char) ? 0.74 : /[ .,;:'()ijltfrI-]/.test(char) ? 0.4 : 0.6;
  const width = (text: string) => [...text].reduce((sum, char) => sum + em(char), 0) * 210;
  const lines: string[] = [];
  // Chinese, Japanese and Korean titles have no spaces to break at, so any of their characters may start a line.
  for (const token of title.trim().replace(/\s+/g, " ").match(CONTENTS_TOKEN) ?? []) {
    const joined = lines.length ? lines[lines.length - 1] + token : token;
    if (lines.length && width(joined) <= widthTwips) lines[lines.length - 1] = joined;
    else lines.push(token.trimStart());
  }
  return lines.length ? lines : [title];
}

/**
 * Lays the contents out by hand, page by page, so the header of each page can
 * set the page numbers level with the entries in the body. Every line is exact
 * and the text starts at a fixed height, right below the running header.
 */
function contentsLayout(model: DocumentRenderModel, logo: LogoImage, numbers?: DocxPageNumbers): ContentsPage[] {
  const { theme, typography } = model;
  const headerDistance = theme.pageBorder.enabled ? pageHeaderLogoTopMm(theme.pageBorder) * A4.pointsPerMm * 20 : 708;
  const lineHeight = wordLineHeight(typography.fontFamily) * 20;
  const brand = getRunningHeaderBrand({ name: model.cover.companyName, companyLogo: model.cover.logo });
  const brandHeight = brand.kind === "logo" && logo ? runningLogoPixels(logo, theme).height * 15 : 7 * lineHeight;
  const top = Math.max(pageMargin(), Math.ceil(headerDistance + typography.paragraphSize * lineHeight + brandHeight + HEADER_AFTER));
  const bottom = Math.max(pageMargin(), Math.round(pageFooterDistanceMm(theme.pageBorder) * A4.pointsPerMm * 20) + 520) + 400;
  const line = contentsRowLine(typography);

  const pages: ContentsPage[] = [];
  let y = 0;
  for (const entry of tocEntries(model)) {
    const marker = `${listMarkerText(model.listFormatting.outline, entry.index)}   `;
    const lines = contentsTitleLines(entry.title, typography.fontFamily, contentWidth() - CONTENTS_NUMBER_WIDTH - marker.length * 130);
    const height = lines.length * line + CONTENTS_ROW_AFTER;
    if (!pages.length || y + height > PAGE_HEIGHT - bottom) {
      const heading = pages.length ? [] : [new Paragraph({
        style: "PolicyHeading",
        alignment: docxContentAlignment(theme.textAlignment),
        spacing: { before: 0, after: CONTENTS_HEADING_AFTER, line: CONTENTS_HEADING_LINE, lineRule: LineRuleType.EXACT },
        children: [new TextRun({ text: "Contents", bold: true, color: documentHex(theme.colors.primary), size: 34, font: typography.headingFontFamily || typography.fontFamily })],
      })];
      y = top + (heading.length ? CONTENTS_HEADING_LINE + CONTENTS_HEADING_AFTER : 0);
      pages.push({ top, rowsTop: y, rows: [], children: heading });
    }
    const page = pages[pages.length - 1];
    page.rows.push({ entry, lines });
    page.children.push(new Paragraph({
      spacing: { before: 0, after: CONTENTS_ROW_AFTER, line, lineRule: LineRuleType.EXACT },
      alignment: AlignmentType.LEFT,
      children: [new InternalHyperlink({
        anchor: wordBookmark(model, entry.id),
        children: [
          new TextRun({ text: marker, bold: true, color: documentHex(theme.colors.primary), size: 21, font: typography.headingFontFamily || typography.fontFamily }),
          ...lines.map((text, index) => new TextRun({ text, break: index ? 1 : 0, color: documentHex(theme.colors.primary), size: 21, font: typography.fontFamily })),
        ],
      }), unseenPageNumber(numbers?.anchors[entry.id] ?? 0)],
    }));
    y += height;
  }
  return pages;
}

/**
 * The entry's page number for readers that skip page headers. Word takes the
 * empty choice and never shows it; the policy importer (lib/docx/parse.ts) reads
 * the fallback, and knows a contents entry by the number it ends with.
 */
function unseenPageNumber(page: number): ParagraphChild {
  const xml = `<w:r><mc:AlternateContent><mc:Choice Requires="wps"/><mc:Fallback><w:t xml:space="preserve"> ${page}</w:t></mc:Fallback></mc:AlternateContent></w:r>`;
  return (ImportedXmlComponent.fromXmlString(xml) as unknown as { root: ParagraphChild[] }).root[0];
}

/**
 * The running header of a contents page, plus its page numbers.
 *
 * Word paginates differently from the PDF, and it never refreshes a PAGEREF in
 * the body by itself: `w:dirty` and `updateFields` both ask the reader first,
 * and do nothing where "Update automatic links at open" is off. Fields in a
 * header are refreshed when the page is drawn, silently, so the numbers live
 * here, in a frame beside the entries. That first draw comes before the later
 * pages are laid out, though, and would leave their entries on the last page Word
 * had reached. Word sets a header paragraph again when its NUMPAGES changes, so
 * every row carries a hidden one (one for the whole frame only fixes its own row).
 */
function contentsPageHeader(page: ContentsPage, model: DocumentRenderModel, logo: LogoImage, alignment: typeof AlignmentType[keyof typeof AlignmentType], pages?: DocxPageNumbers) {
  const { theme, typography } = model;
  const line = contentsRowLine(typography);
  const run = { font: typography.fontFamily, size: 21, color: documentHex(theme.colors.primary) };
  const heights = page.rows.map((row) => row.lines.length * line + CONTENTS_ROW_AFTER);
  const numbers = page.rows.map(({ entry }, index) => new Paragraph({
    frame: {
      type: "absolute",
      position: { x: PAGE_WIDTH - pageMargin() - CONTENTS_NUMBER_WIDTH, y: page.rowsTop },
      width: CONTENTS_NUMBER_WIDTH,
      height: heights.reduce((total, height) => total + height, 0),
      rule: HeightRule.ATLEAST,
      wrap: FrameWrap.NONE,
      anchor: { horizontal: FrameAnchorType.PAGE, vertical: FrameAnchorType.PAGE },
    },
    alignment: AlignmentType.RIGHT,
    spacing: { before: 0, after: heights[index] - line, line, lineRule: LineRuleType.EXACT },
    children: [
      ...fieldRuns(`PAGEREF ${wordBookmark(model, entry.id)} \\h`, pages?.anchors[entry.id], run),
      ...fieldRuns("NUMPAGES", 0, run, true),
    ],
  }));
  return buildHeader(model, logo, alignment, numbers);
}

function buildToc(model: DocumentRenderModel, pages?: DocxPageNumbers): DocBlock[] {
  const entries = tocEntries(model);
  const { theme, typography } = model;
  const primary = documentHex(theme.colors.primary);
  const accent = documentHex(theme.colors.accent);
  const onPrimary = documentHex(theme.colors.onPrimary);

  if (theme.layout.toc === "rail-index") {
    const rail = 2700;
    const body = contentWidth() - rail;
    return [fixedTable([new TableRow({ children: [
      tableCell([
        new Paragraph({ children: [new TextRun({ text: "DOCUMENT", color: onPrimary, size: 15, characterSpacing: 55, font: typography.fontFamily })] }),
        spacer(520),
        new Paragraph({ children: [new TextRun({ text: "INDEX", bold: true, color: onPrimary, size: 44, font: typography.headingFontFamily || typography.fontFamily })] }),
        spacer(580),
        new Paragraph({ children: [new TextRun({ text: `${String(entries.length).padStart(2, "0")} SECTIONS`, color: onPrimary, size: 15, characterSpacing: 45, font: typography.fontFamily })] }),
      ], rail, { fill: primary }),
      tableCell([
         new Paragraph({ spacing: { after: 280 }, children: [new TextRun({ text: "Contents", bold: true, size: 38, color: documentHex(theme.colors.primary), font: typography.headingFontFamily || typography.fontFamily })] }),
        ...entries.map((entry) => tocParagraph(entry, model, "rail", pages, body - CELL_MARGIN * 2)),
      ], body),
    ] })], [rail, body])];
  }

  if (theme.layout.toc === "tile-index") {
    const tileWidth = Math.floor((contentWidth() - 180) / 2);
    const rows = chunk(entries, 2).map((pair) => new TableRow({
      cantSplit: true,
      children: [0, 1].map((slot) => {
        const entry = pair[slot];
        return entry ? tableCell([
          new Paragraph({ spacing: { after: 80 }, children: [new TextRun({ text: listMarkerText(model.listFormatting.outline, entry.index), color: primary, size: 36, font: typography.headingFontFamily || typography.fontFamily })] }),
          new Paragraph({ spacing: { after: 70 }, children: [new InternalHyperlink({ anchor: wordBookmark(model, entry.id), children: [new TextRun({ text: entry.title, bold: true, color: documentHex(theme.colors.primary), size: 20, font: typography.fontFamily })] })] }),
          new Paragraph({ children: [new TextRun({ text: "SECTION", color: documentHex(theme.colors.muted), size: 13, characterSpacing: 35, font: typography.fontFamily })] }),
        ], tileWidth, { fill: documentHex(theme.colors.soft), margins: { top: 180, bottom: 180, left: 190, right: 190 } }) : tableCell([new Paragraph("")], tileWidth);
      }),
    }));
    return [
      new Paragraph({ spacing: { after: 90 }, children: [new TextRun({ text: "NAVIGATE THE POLICY", bold: true, color: primary, size: 16, characterSpacing: 60, font: typography.fontFamily })] }),
      new Paragraph({ spacing: { after: 260 }, children: [new TextRun({ text: "Contents", bold: true, color: primary, size: 42, font: typography.headingFontFamily || typography.fontFamily })] }),
      fixedTable(rows, [tileWidth, tileWidth], { width: tileWidth * 2, cellSpacing: 120 }),
    ];
  }

  if (theme.layout.toc === "editorial-index") {
    const half = Math.floor((contentWidth() - 240) / 2);
    const columns = [entries.filter((_, index) => index % 2 === 0), entries.filter((_, index) => index % 2 === 1)];
    return [
      new Paragraph({ border: { top: border(accent, 18) }, spacing: { after: 100 }, children: [new TextRun({ text: "INDEX", bold: true, color: accent, size: 15, characterSpacing: 60, font: typography.fontFamily })] }),
      new Paragraph({ spacing: { after: 360 }, children: [new TextRun({ text: "Inside this policy", bold: true, color: primary, size: 44, font: typography.headingFontFamily || typography.fontFamily })] }),
      fixedTable([new TableRow({ children: columns.map((column) => tableCell(column.map((entry) => tocParagraph(entry, model, "editorial", pages, half - CELL_MARGIN * 2)), half)) })], [half, half], { width: half * 2, cellSpacing: 160 }),
    ];
  }

  return [
    new Paragraph({
      alignment: docxContentAlignment(model.theme.textAlignment),
      spacing: { after: 300 },
      children: [
        new TextRun({ text: "--------  ", color: accent, size: 14 }),
        new TextRun({ text: "CONTENTS", bold: true, color: primary, size: 32, characterSpacing: 65, font: typography.headingFontFamily || typography.fontFamily }),
        new TextRun({ text: "  --------", color: accent, size: 14 }),
      ],
    }),
    ...entries.map((entry) => tocParagraph(entry, model, "leaders", pages)),
  ];
}

/** A Word field with the result it shows until Word updates it. */
function fieldRuns(instruction: string, cached: number | undefined, run: { font: string; size: number; color: string }, hidden = false): ParagraphChild[] {
  const font = escapeXml(run.font);
  const rpr = `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}" w:eastAsia="${font}"/>${hidden ? "<w:vanish/>" : ""}<w:color w:val="${run.color}"/><w:sz w:val="${run.size}"/><w:szCs w:val="${run.size}"/></w:rPr>`;
  return [
    `<w:r>${rpr}<w:fldChar w:fldCharType="begin"/></w:r>`,
    `<w:r>${rpr}<w:instrText xml:space="preserve"> ${instruction} </w:instrText></w:r>`,
    `<w:r>${rpr}<w:fldChar w:fldCharType="separate"/></w:r>`,
    `<w:r>${rpr}<w:t>${cached ?? ""}</w:t></w:r>`,
    `<w:r>${rpr}<w:fldChar w:fldCharType="end"/></w:r>`,
  ].map((xml) => (ImportedXmlComponent.fromXmlString(xml) as unknown as { root: ParagraphChild[] }).root[0]);
}

function tocParagraph(entry: { id: string; index: number; title: string }, model: DocumentRenderModel, mode: "leaders" | "rail" | "editorial", pages?: DocxPageNumbers, tabWidth = contentWidth()) {
  const { theme, typography } = model;
  const professional = theme.collection === "professional" && mode === "leaders";
  const numberSize = mode === "editorial" ? 30 : 20;
  const bookmark = wordBookmark(model, entry.id);
  const titleSize = professional ? 21 : 20;
  return new Paragraph({
    ...(professional ? {} : { border: { bottom: border(documentHex(theme.colors.line), mode === "leaders" ? 3 : 5, mode === "leaders" ? BorderStyle.DOTTED : BorderStyle.SINGLE) } }),
    spacing: professional
      ? { before: 0, after: 340, line: Math.round(10.5 * typography.lineSpacing * 20), lineRule: LineRuleType.EXACT }
      : { before: mode === "editorial" ? 100 : 60, after: mode === "editorial" ? 120 : 95 },
    // A right tab needs a left-aligned paragraph; justified, a wrapped title would also spread apart.
    alignment: AlignmentType.LEFT,
    tabStops: [{ type: TabStopType.RIGHT, position: tabWidth }],
    children: [
      new InternalHyperlink({
        anchor: bookmark,
        children: [
          new TextRun({ text: `${listMarkerText(model.listFormatting.outline, entry.index)}   `, bold: true, color: mode === "rail" ? documentHex(theme.colors.accent) : documentHex(theme.colors.primary), size: professional ? 21 : numberSize, font: typography.headingFontFamily || typography.fontFamily }),
          new TextRun({ text: entry.title, color: documentHex(theme.colors.primary), size: titleSize, font: typography.fontFamily }),
        ],
      }),
      new TextRun({ children: ["\t"], size: titleSize }),
      ...fieldRuns(`PAGEREF ${bookmark} \\h`, pages?.anchors[entry.id], { font: typography.fontFamily, size: titleSize, color: documentHex(theme.colors.primary) }),
    ],
  });
}

function wrapSection(section: DocumentRenderSection, content: DocBlock[], model: DocumentRenderModel, spacingScale = 1, includeTrailingSpacing = true, opensPage = false): DocBlock[] {
  const { theme, typography } = model;
  const frame = theme.layout.pageFrame;
  const title = sectionTitle(section, model, opensPage);
  const marker = listMarkerText(model.listFormatting.outline, section.index);
  if (theme.collection === "professional") {
    // Sample-based documents stay in one readable column; variants only tune
    // typography and alignment.
    return includeTrailingSpacing ? [title, ...content, spacer(Math.round(140 * spacingScale))] : [title, ...content];
    const variant = theme.layout.professionalVariant || "corporate";
    if (variant === "governance" && section.density !== "dense") {
      const rail = 1100;
      const body = contentWidth() - rail;
      return [fixedTable([new TableRow({ children: [tableCell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: marker, color: documentHex(theme.colors.onPrimary), size: 46, font: typography.headingFontFamily || typography.fontFamily })] })], rail, { fill: documentHex(theme.colors.primary) }), tableCell([title, ...content], body, { margins: { top: 180, bottom: 210, left: 260, right: 180 } })] })], [rail, body]), spacer(Math.round(70 * spacingScale))];
    }
    if (variant === "editorial" && section.density !== "dense") {
      const margin = 1450;
      const body = contentWidth() - margin;
      return [fixedTable([new TableRow({ children: [tableCell([new Paragraph({ children: [new TextRun({ text: marker, color: documentHex(theme.colors.accent), size: 62, font: typography.headingFontFamily || typography.fontFamily })] })], margin), tableCell([title, ...content], body, { margins: { top: 0, bottom: 120, left: 120, right: 0 } })] })], [margin, body]), spacer(Math.round(100 * spacingScale))];
    }
    return [title, ...content, spacer(Math.round(180 * spacingScale))];
  }
  if (frame === "numbered-rail" && section.density !== "dense") {
    const rail = 1100;
    const body = contentWidth() - rail;
    return [fixedTable([new TableRow({ children: [
      tableCell([
        new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: marker, color: documentHex(theme.colors.onPrimary), size: 46, font: typography.headingFontFamily || typography.fontFamily })] }),
        spacer(300),
        new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: section.kind.toUpperCase(), color: documentHex(theme.colors.onPrimary), size: 13, characterSpacing: 40, font: typography.fontFamily })] }),
      ], rail, { fill: documentHex(theme.colors.primary), textDirection: TextDirection.BOTTOM_TO_TOP_LEFT_TO_RIGHT }),
      tableCell([title, ...content, spacer(80)], body, { margins: { top: 180, bottom: 210, left: 260, right: 180 } }),
    ] })], [rail, body]), spacer(Math.round(70 * spacingScale))];
  }
  if (frame === "editorial-margin" && section.density !== "dense") {
    const margin = 1550;
    const body = contentWidth() - margin;
    return [fixedTable([new TableRow({ children: [
      tableCell([
        new Paragraph({ children: [new TextRun({ text: marker, color: documentHex(theme.colors.accent), size: 62, font: typography.headingFontFamily || typography.fontFamily })] }),
        new Paragraph({ spacing: { before: 100 }, children: [new TextRun({ text: section.kind.toUpperCase(), color: documentHex(theme.colors.muted), size: 13, characterSpacing: 45, font: typography.fontFamily })] }),
      ], margin),
      tableCell([title, ...content, spacer(90)], body, { margins: { top: 0, bottom: 120, left: 100, right: 0 } }),
    ] })], [margin, body]), spacer(Math.round(100 * spacingScale))];
  }
  return [title, ...content, spacer(Math.round((frame === "modular-grid" ? 80 : 120) * spacingScale))];
}

function sectionTitle(section: DocumentRenderSection, model: DocumentRenderModel, opensPage = false) {
  const { theme, typography } = model;
  const layout = theme.layout.sectionOpener;
  const primary = documentHex(theme.colors.primary);
  const accent = documentHex(theme.colors.accent);
  const onPrimary = documentHex(theme.colors.onPrimary);
  const children: ParagraphChild[] = [new Bookmark({ id: wordBookmark(model, section.id), children: [] })];
  const number = listMarkerText(model.listFormatting.outline, section.index);
  if (theme.collection === "professional") {
    const professionalSectionSize = Math.round(typography.headingSize * 2);
    children.push(new TextRun({ text: number + "   ", color: documentHex(theme.colors.primary), size: professionalSectionSize, font: typography.fontFamily }), new TextRun({ text: section.title, color: documentHex(theme.colors.primary), bold: true, size: professionalSectionSize, font: typography.headingFontFamily || typography.fontFamily }));
    return new Paragraph({ style: "PolicyHeading", alignment: docxContentAlignment(model.theme.textAlignment), border: { bottom: border(documentHex(theme.colors.primary), 4) }, spacing: { before: opensPage ? 0 : 260, after: 180 }, children });
  }
  if (layout === "formal-ordinal") {
    children.push(new TextRun({ text: `${section.title.toUpperCase()}  -  ${number}`, bold: true, color: primary, size: Math.round(typography.headingSize * 2), characterSpacing: 45, font: typography.headingFontFamily || typography.fontFamily }));
    return new Paragraph({ style: "PolicyHeading", alignment: docxContentAlignment(model.theme.textAlignment), border: { bottom: border(accent, 6) }, spacing: { before: 300, after: 180 }, children });
  }
  if (layout === "statement-band") {
    children.push(new TextRun({ text: `${number}   ${section.title.toUpperCase()}`, bold: true, color: onPrimary, size: Math.round(typography.headingSize * 2), characterSpacing: 35, font: typography.headingFontFamily || typography.fontFamily }));
    return new Paragraph({ style: "PolicyHeading", shading: { type: ShadingType.SOLID, color: primary, fill: primary }, spacing: { before: 220, after: 180 }, indent: { left: 170, right: 170 }, children });
  }
  if (layout === "chapter-number") {
    children.push(new TextRun({ text: section.title, bold: true, italics: true, color: documentHex(theme.colors.primary), size: Math.round(typography.headingSize * 2), font: typography.headingFontFamily || typography.fontFamily }));
    return new Paragraph({ style: "PolicyHeading", border: { top: border(accent, 12) }, spacing: { before: 260, after: 190 }, children });
  }
  children.push(new TextRun({ text: section.title, bold: true, color: primary, size: Math.round(typography.headingSize * 2), font: typography.headingFontFamily || typography.fontFamily }));
  return new Paragraph({ style: "PolicyHeading", border: { bottom: border(primary, 12) }, spacing: { before: 240, after: 180 }, children });
}

function sectionContentWidth(section: DocumentRenderSection, theme: DocumentThemeDefinition) {
  if (theme.collection === "professional") return contentWidth();
  if (section.density === "dense") return contentWidth();
  if (theme.layout.pageFrame === "numbered-rail") return contentWidth() - 1100 - 440;
  if (theme.layout.pageFrame === "editorial-margin") return contentWidth() - 1550 - 100;
  return contentWidth();
}

function renderSectionContent(section: DocumentRenderSection, model: DocumentRenderModel, policy: Policy, sdgImages: Map<number, Uint8Array>, availableWidth: number): DocBlock[] {
  const { content } = section;
  switch (content.type) {
    case "narrative": return [
      ...bodyParagraphs(content.text, model.typography, model.theme.layout.pageFrame === "editorial-margin", docxContentAlignment(model.theme.textAlignment)),
      ...(content.sites?.length ? [dataTable(
        ["Location / Unit", "Address", "Primary Function"],
        content.sites.map((site, index) => [site.location || `Site ${index + 1}`, site.address, site.primaryFunction || "Operating Site"]),
        scaledWidths([2400, 5000, 2506], availableWidth), model.theme,
      )] : []),
    ];
    case "focus": return renderFocus(content.areas, section, model, availableWidth);
    case "qualitative": return renderQualitative(content.groups, section, model, availableWidth);
    case "quantitative": return renderQuantitative(content.areas, section, model, availableWidth);
    case "sdg": return renderSdgs(content.goals, model, policy, sdgImages, availableWidth);
    case "responsibilities": return renderResponsibilities(content.entries, section, model, availableWidth);
    case "revision": return [dataTable(
      ["Revision No.", "Date", "Description of Change"],
      content.entries.map((entry) => [entry.revisionNo, entry.date, entry.description]),
      scaledWidths([1800, 2200, 5906], availableWidth), model.theme,
    )];
    case "custom": return renderCustomBlocks(content.blocks, model, availableWidth);
  }
}

function renderFocus(areas: string[], section: DocumentRenderSection, model: DocumentRenderModel, availableWidth: number): DocBlock[] {
  const layout = model.theme.layout.pageFrame;
  if ((layout === "numbered-rail" || layout === "modular-grid") && section.density !== "dense") {
    return [pairedCards(areas.map((area, index) => numberedCard(listMarkerText(model.listFormatting.focusAreas, index + 1), area, model, layout === "modular-grid")), availableWidth, model.theme, layout === "modular-grid")];
  }
  return areas.map((area, index) => entryRow(listMarkerText(model.listFormatting.focusAreas, index + 1), area, availableWidth, model.theme, layout === "editorial-margin"));
}

function renderQualitative(groups: { area: string; items: string[] }[], section: DocumentRenderSection, model: DocumentRenderModel, availableWidth: number): DocBlock[] {
  const layout = model.theme.layout.pageFrame;
  const qualitativeNumberSize = model.theme.collection === "professional" ? Math.round(model.typography.subheadingSize * 2) : 18;
  const cards = groups.map((group, index) => [
    new Paragraph({ spacing: { after: 90 }, children: [
      new TextRun({ text: `${listMarkerText(model.listFormatting.qualitativeGroups, index + 1)}  `, bold: true, color: documentHex(model.theme.colors.primary), size: qualitativeNumberSize, font: model.typography.fontFamily }),
      new TextRun({ text: group.area, bold: true, color: documentHex(model.theme.colors.primary), size: Math.round(model.typography.subheadingSize * 2), font: model.typography.headingFontFamily || model.typography.fontFamily }),
    ] }),
    ...group.items.map((item) => listParagraph(item, model.listFormatting.qualitativeItems, model.typography, model.theme)),
  ]);
  if ((layout === "numbered-rail" || layout === "modular-grid") && section.density !== "dense") {
    return [pairedCards(cards, availableWidth, model.theme, layout === "modular-grid")];
  }
  return cards.flatMap((card) => [...card, spacer(70)]);
}

function renderQuantitative(areas: QuantitativeArea[], section: DocumentRenderSection, model: DocumentRenderModel, availableWidth: number): DocBlock[] {
  const groups = groupQuantitativeTargets(areas);
  if (model.dataTreatment === "clean-bullets" && model.theme.layout.dataLayout === "target-bands" && section.density !== "dense") {
    return groups.map((group, index) => targetBand(group, index + 1, model, availableWidth));
  }
  if (model.dataTreatment === "clean-bullets" && model.theme.layout.dataLayout === "quiet-rules" && section.density !== "dense") {
    return groups.flatMap((group) => journalTarget(group, model));
  }
  if (model.dataTreatment === "clean-bullets") {
    return groups.map((group, index) => quantitativeEntryGroup(group, index + 1, model, availableWidth));
  }
  return [quantitativeTable(groups, availableWidth, model)];
}

function renderResponsibilities(entries: Policy["responsibilities"], section: DocumentRenderSection, model: DocumentRenderModel, availableWidth: number): DocBlock[] {
  if (model.dataTreatment === "formal-tables") {
    return [dataTable(["Role / Department", "Responsibility"], entries.map((entry) => [entry.role, entry.duty]), scaledWidths([3000, 6906], availableWidth), model.theme)];
  }
  const cards = entries.map((entry, index) => numberedCard(listMarkerText(model.listFormatting.responsibilities, index + 1), `${entry.role}\n${entry.duty}`, model, model.theme.layout.pageFrame === "modular-grid", true));
  if ((model.theme.layout.pageFrame === "numbered-rail" || model.theme.layout.pageFrame === "modular-grid") && section.density !== "dense") {
    return [pairedCards(cards, availableWidth, model.theme, model.theme.layout.pageFrame === "modular-grid")];
  }
  return entries.map((entry, index) => entryRow(listMarkerText(model.listFormatting.responsibilities, index + 1), `${entry.role}\n${entry.duty}`, availableWidth, model.theme, model.theme.layout.pageFrame === "editorial-margin", true));
}

function renderSdgs(goals: { number: number; label: string; color: string }[], model: DocumentRenderModel, policy: Policy, images: Map<number, Uint8Array>, availableWidth: number): DocBlock[] {
  const intro = new Paragraph({ spacing: { after: 130 }, children: [new TextRun({ text: "This policy aligns with the following United Nations Sustainable Development Goals:", font: model.typography.fontFamily })] });
  if (policy.sdgDisplay === "tiles" && goals.every((goal) => images.has(goal.number))) {
    const columns = model.theme.layout.dataLayout === "target-bands" ? 3 : 4;
    const width = Math.floor(availableWidth / columns);
    const rows = chunk(goals, columns).map((row) => new TableRow({ cantSplit: true, children: Array.from({ length: columns }, (_, index) => {
      const goal = row[index];
      if (!goal) return tableCell([new Paragraph("")], width);
      return tableCell([
        new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ data: images.get(goal.number)!, type: "jpg", transformation: { width: 92, height: 92 }, altText: drawingAltText(`SDG ${goal.number} icon`) })] }),
        ...(model.theme.layout.dataLayout === "target-bands" ? [new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 60 }, children: [new TextRun({ text: goal.label, bold: true, color: documentHex(model.theme.colors.ink), size: 14, font: model.typography.fontFamily })] })] : []),
      ], width, { fill: model.theme.layout.dataLayout === "target-bands" ? documentHex(model.theme.colors.soft) : undefined, margins: { top: 100, bottom: 100, left: 80, right: 80 } });
    }) }));
    return [intro, fixedTable(rows, Array(columns).fill(width))];
  }
  return [intro, ...goals.map((goal) => fixedTable([new TableRow({ children: [
    tableCell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `SDG ${goal.number}`, bold: true, color: "FFFFFF", size: 17 })] })], 1400, { fill: documentHex(goal.color) }),
    tableCell([new Paragraph({ children: [new TextRun({ text: goal.label, bold: true, color: documentHex(goal.color), size: 19, font: model.typography.fontFamily })] })], availableWidth - 1400),
  ] })], [1400, availableWidth - 1400]))];
}

function renderCustomBlocks(blocks: RichTextBlock[], model: DocumentRenderModel, availableWidth: number): DocBlock[] {
  return blocks.flatMap((block) => {
    if (block.type === "paragraph") return bodyParagraphs(block.text, model.typography, model.theme.layout.pageFrame === "editorial-margin", docxContentAlignment(model.theme.textAlignment));
    if (block.type === "table") {
      const columns = block.columns || [];
      if (!columns.length) return [];
      const width = Math.floor(availableWidth / columns.length);
      return [dataTable(columns, block.rows || [], Array(columns.length).fill(width), model.theme)];
    }
    return block.text.split(/\r?\n+/).filter(Boolean).map((item) => listParagraph(item, block.type === "bullets" ? "bullet" : "number", model.typography, model.theme));
  });
}

function targetBand(group: QuantitativeTargetGroup, index: number, model: DocumentRenderModel, availableWidth: number) {
  const numberWidth = QUANTITATIVE_NUMBER_WIDTH;
  const bodyWidth = availableWidth - numberWidth;
  return fixedTable([new TableRow({ children: [
    tableCell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: listMarkerText(model.listFormatting.quantitativeGroups, index), bold: true, color: documentHex(model.theme.colors.primary), size: Math.round(model.typography.subheadingSize * 2), font: model.typography.headingFontFamily || model.typography.fontFamily })] })], numberWidth, { fill: documentHex(model.theme.colors.soft), verticalAlign: VerticalAlign.TOP, margins: { top: CELL_MARGIN, bottom: CELL_MARGIN, left: 0, right: 0 } }),
    tableCell(quantitativeTargetBody(group, model), bodyWidth, { fill: documentHex(model.theme.colors.soft), borders: { left: border(documentHex(model.theme.colors.line), 5), right: border(documentHex(model.theme.colors.line), 5) } }),
  ] })], [numberWidth, bodyWidth]);
}

function journalTarget(group: QuantitativeTargetGroup, model: DocumentRenderModel): DocBlock[] {
  return [new Paragraph({
    spacing: { before: 90, after: 55 },
    children: [new TextRun({ text: group.area, bold: true, color: documentHex(model.theme.colors.primary), size: Math.round(model.typography.subheadingSize * 2), font: model.typography.headingFontFamily || model.typography.fontFamily })],
  }), ...quantitativeTargetParagraphs(group, model)];
}

function quantitativeTargetBody(group: QuantitativeTargetGroup, model: DocumentRenderModel): DocBlock[] {
  return [
    areaHeading(group.area, model),
    ...quantitativeTargetParagraphs(group, model),
  ];
}

function quantitativeTargetParagraphs(group: QuantitativeTargetGroup, model: DocumentRenderModel): Paragraph[] {
  return group.targets.map((target) => listParagraph(typesetProse(formatQuantitativeTargetSentence(target), model.theme.textAlignment), model.listFormatting.quantitativeItems, model.typography, model.theme));
}

function areaHeading(area: string, model: DocumentRenderModel, alignment?: typeof AlignmentType[keyof typeof AlignmentType]): Paragraph {
  return new Paragraph({ alignment, spacing: { after: 55 }, children: [new TextRun({ text: area, bold: true, color: documentHex(model.theme.colors.primary), size: Math.round(model.typography.subheadingSize * 2), font: model.typography.headingFontFamily || model.typography.fontFamily })] });
}

function quantitativeEntryGroup(group: QuantitativeTargetGroup, index: number, model: DocumentRenderModel, availableWidth: number): DocBlock {
  const numberWidth = QUANTITATIVE_NUMBER_WIDTH;
  return fixedTable([new TableRow({ children: [
    tableCell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: listMarkerText(model.listFormatting.quantitativeGroups, index), bold: true, color: documentHex(model.theme.colors.primary), size: Math.round(model.typography.subheadingSize * 2), font: model.typography.headingFontFamily || model.typography.fontFamily })] })], numberWidth, { verticalAlign: VerticalAlign.TOP, margins: { top: CELL_MARGIN, bottom: CELL_MARGIN, left: 0, right: 0 } }),
    tableCell(quantitativeTargetBody(group, model), availableWidth - numberWidth),
  ] })], [numberWidth, availableWidth - numberWidth]);
}

function quantitativeTable(groups: QuantitativeTargetGroup[], availableWidth: number, model: DocumentRenderModel): Table {
  const widths = scaledWidths([QUANTITATIVE_NUMBER_WIDTH, 2100, 5406], availableWidth);
  const headers = [model.listFormatting.quantitativeGroups === "bullet" ? "•" : "Sr No.", "Focus Area", "Targets"];
  const lightHeader = model.theme.collection === "professional" || model.theme.layout.dataLayout === "quiet-rules";
  const borders = tableLines(model.theme);
  const headerFill = lightHeader ? documentHex(model.theme.colors.soft) : documentHex(model.theme.colors.primary);
  const headerColor = lightHeader ? documentHex(model.theme.colors.primary) : documentHex(model.theme.colors.onPrimary);
  return fixedTable([
    new TableRow({ tableHeader: true, cantSplit: true, children: headers.map((header, index) => tableCell([
      new Paragraph({ children: [new TextRun({ text: header, bold: true, color: headerColor, size: tableTextSize(model.theme) })] }),
    ], widths[index], { fill: headerFill, borders })) }),
    // Target groups can exceed a page. Let Word flow these rows so it does
    // not push the heading, header and first row onto separate pages.
    ...groups.map((group, index) => new TableRow({ children: [
      tableCell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: listMarkerText(model.listFormatting.quantitativeGroups, index + 1), bold: true, color: documentHex(model.theme.colors.primary), size: Math.round(model.typography.subheadingSize * 2), font: model.typography.headingFontFamily || model.typography.fontFamily })] })], widths[0], { borders }),
      tableCell([areaHeading(group.area, model, docxTableLabelAlignment(model.theme.textAlignment))], widths[1], { borders }),
      tableCell(quantitativeTargetParagraphs(group, model), widths[2], { borders }),
    ] })),
  ], widths);
}

function numberedCard(marker: string, text: string, model: DocumentRenderModel, filled: boolean, splitRole = false): DocBlock[] {
  const [title, ...rest] = text.split("\n");
  return [
    new Paragraph({ spacing: { after: 70 }, children: [
      new TextRun({ text: marker, color: documentHex(model.theme.colors.primary), size: filled ? 30 : 20, font: model.typography.headingFontFamily || model.typography.fontFamily }),
      new TextRun({ text: `  ${title}`, bold: true, color: documentHex(splitRole ? model.theme.colors.subheading : model.theme.colors.ink), size: Math.round(model.typography.subheadingSize * 2), font: model.typography.headingFontFamily || model.typography.fontFamily }),
    ] }),
    ...(splitRole && rest.length ? [new Paragraph({ children: [new TextRun({ text: rest.join(" "), size: Math.round(model.typography.paragraphSize * 2), font: model.typography.fontFamily })] })] : []),
  ];
}

function pairedCards(cards: (DocBlock[] | string)[], width: number, theme: DocumentThemeDefinition, filled: boolean) {
  const gap = 160;
  const cardWidth = Math.floor((width - gap) / 2);
  const rows = chunk(cards, 2).map((pair) => new TableRow({
    cantSplit: true,
    children: [0, 1].map((index) => {
      const card = pair[index];
      const contents = typeof card === "string" ? [new Paragraph(card)] : card || [new Paragraph("")];
      return tableCell(contents, cardWidth, {
        fill: filled ? documentHex(theme.colors.soft) : undefined,
        borders: filled ? noBorders() : allBorders(documentHex(theme.colors.line), BorderStyle.SINGLE, 5),
        margins: { top: 150, bottom: 150, left: 170, right: 170 },
      });
    }),
  }));
  return fixedTable(rows, [cardWidth, cardWidth], { width: cardWidth * 2, cellSpacing: gap / 2 });
}

function entryRow(number: string, text: string, width: number, theme: DocumentThemeDefinition, editorial = false, splitRole = false) {
  const professional = theme.collection === "professional";
  const numberWidth = professional ? Math.round(8 * A4.pointsPerMm * 20) : editorial ? 900 : 700;
  const [title, ...rest] = text.split("\n");
  return fixedTable([new TableRow({ cantSplit: true, children: [
    tableCell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: number, bold: !editorial && !professional, color: documentHex(professional ? theme.colors.muted : editorial ? theme.colors.accent : theme.colors.onPrimary), size: professional || editorial ? 20 : 18, font: professional ? theme.defaults.typography.fontFamily : editorial ? "Georgia" : "Arial" })] })], numberWidth, { fill: professional || editorial ? undefined : documentHex(theme.colors.primary), borders: noBorders(), margins: professional ? { top: CELL_MARGIN, bottom: CELL_MARGIN, left: 0, right: 0 } : undefined }),
    tableCell([
      new Paragraph({ children: [new TextRun({ text: title, bold: splitRole, color: documentHex(theme.colors.ink), size: 20 })] }),
      ...(rest.length ? [new Paragraph({ spacing: { before: 45 }, children: [new TextRun({ text: rest.join(" "), size: 19 })] })] : []),
    ], width - numberWidth, { borders: noBorders() }),
  ] })], [numberWidth, width - numberWidth]);
}

// Professional PDF tables are 9.5pt (half-points here).
function tableTextSize(theme: DocumentThemeDefinition) {
  return theme.collection === "professional" ? 19 : 17;
}

function dataTable(headers: string[], rows: string[][], widths: number[], theme: ResolvedDocumentThemeDefinition) {
  const labelAlignment = docxTableLabelAlignment(theme.textAlignment);
  const lightHeader = theme.collection === "professional" || theme.layout.dataLayout === "compact-ledger" || theme.layout.dataLayout === "quiet-rules";
  const headerFill = lightHeader ? documentHex(theme.colors.soft) : documentHex(theme.colors.primary);
  const headerColor = lightHeader ? documentHex(theme.colors.primary) : documentHex(theme.colors.onPrimary);
  const quiet = theme.collection !== "professional" && theme.layout.dataLayout === "quiet-rules";
  const line = documentHex(tableLineColor(theme));
  const borders = quiet ? {
    top: border(documentHex(theme.tableBorder?.color || theme.colors.accent), 7),
    bottom: border(line, 5),
    left: border(documentHex(theme.colors.paper), 0, BorderStyle.NONE),
    right: border(documentHex(theme.colors.paper), 0, BorderStyle.NONE),
    insideHorizontal: border(line, 5),
    insideVertical: border(documentHex(theme.colors.paper), 0, BorderStyle.NONE),
  } : tableLines(theme);
  return fixedTable([
    new TableRow({ tableHeader: true, cantSplit: true, children: headers.map((header, index) => tableCell([
      new Paragraph({ children: [new TextRun({ text: header, bold: true, color: headerColor, size: tableTextSize(theme) })] }),
    ], widths[index], { fill: quiet ? undefined : headerFill, borders })) }),
    ...rows.map((row, rowIndex) => new TableRow({ cantSplit: true, children: headers.map((_, columnIndex) => tableCell([
      new Paragraph({ alignment: columnIndex < headers.length - 1 ? labelAlignment : undefined, children: [new TextRun({ text: row[columnIndex] || "", bold: theme.collection !== "professional" && columnIndex === 0 && headers.length <= 3, size: tableTextSize(theme) })] }),
    ], widths[columnIndex], { fill: theme.layout.dataLayout === "target-bands" && rowIndex % 2 === 1 ? documentHex(theme.colors.soft) : undefined, borders })) })),
  ], widths);
}

// The PDF sets line-height as a multiple of the font size. Word's "auto"
// spacing multiplies each font's own line gap instead, which renders far
// looser, so pin the same distance and let taller runs grow past it.
function bodyLineSpacing(typography: Typography) {
  return { line: Math.round(typography.paragraphSize * typography.lineSpacing * 20), lineRule: LineRuleType.AT_LEAST };
}

function bodyParagraphs(text: string, typography: Typography = DEFAULT_TYPOGRAPHY, editorialLead = false, alignment: typeof AlignmentType[keyof typeof AlignmentType] = AlignmentType.JUSTIFIED): Paragraph[] {
  const parts = text.split(/\r?\n+/).map((paragraph) => paragraph.trim()).filter(Boolean);
  return parts.map((paragraph, index) => {
    const children: ParagraphChild[] = [];
    if (editorialLead && index === 0 && paragraph.length > 1) {
      children.push(new TextRun({ text: paragraph[0], bold: true, color: "9B4E2D", size: 46, font: typography.headingFontFamily || typography.fontFamily }));
      children.push(new TextRun({ text: paragraph.slice(1), size: Math.round(typography.paragraphSize * 2), font: typography.fontFamily }));
    } else {
      children.push(new TextRun({ text: paragraph, size: Math.round(typography.paragraphSize * 2), font: typography.fontFamily }));
    }
    return new Paragraph({ style: "PolicyBody", alignment, spacing: { after: 150, ...bodyLineSpacing(typography) }, children });
  });
}

function listParagraph(text: string, kind: "bullet" | "number", typography: Typography, theme: DocumentThemeDefinition) {
  return new Paragraph({
    style: "PolicyBody",
    numbering: { reference: kind === "bullet" ? "policy-bullets" : "policy-numbering", level: 0 },
    spacing: { after: 90, ...bodyLineSpacing(typography) },
    children: [new TextRun({ text, color: documentHex(theme.colors.ink), font: typography.fontFamily, size: Math.round(typography.paragraphSize * 2) })],
  });
}

async function buildAcknowledgement(model: DocumentRenderModel): Promise<DocBlock[]> {
  const acknowledgement = model.acknowledgement!;
  const { theme, typography } = model;
  const title = new Paragraph({ pageBreakBefore: theme.collection === "professional", alignment: docxContentAlignment(theme.textAlignment), spacing: { after: 180 }, children: [new Bookmark({ id: wordBookmark(model, "acknowledgement"), children: [] }), new TextRun({ text: acknowledgement.title, bold: true, italics: theme.layout.acknowledgement === "affidavit", color: documentHex(theme.colors.primary), size: 36, font: typography.headingFontFamily || typography.fontFamily })] });
  const statement = new Paragraph({ alignment: docxContentAlignment(theme.textAlignment), spacing: { after: 260, line: Math.round(typography.paragraphSize * typography.lineSpacing * 1.22 * 20), lineRule: LineRuleType.AT_LEAST }, children: [new TextRun({ text: acknowledgement.statement, size: Math.round(typography.paragraphSize * 2), font: typography.fontFamily })] });
  const kicker = new Paragraph({ spacing: { after: 100 }, children: [new TextRun({ text: "ACKNOWLEDGEMENT - FINAL PAGE", bold: true, color: documentHex(theme.colors.primary), size: 15, characterSpacing: 50, font: typography.fontFamily })] });
  const approval = acknowledgement.authorApproval
    ? await logoFromDataUrl(acknowledgement.authorApproval.signatureDataUrl)
    : null;
  const fields = acknowledgementFields(model, contentWidth(), approval);
  if (theme.collection === "professional") return [title, statement, fields];
  if (theme.layout.acknowledgement === "approval-block") {
    const rail = 1350;
    const body = contentWidth() - rail;
    const compactFields = acknowledgementFields(model, body - 520, approval);
    return [fixedTable([new TableRow({ children: [
      tableCell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "ACK", bold: true, color: documentHex(theme.colors.onPrimary), size: 36, characterSpacing: 40 })] })], rail, { fill: documentHex(theme.colors.primary), textDirection: TextDirection.BOTTOM_TO_TOP_LEFT_TO_RIGHT }),
      tableCell([kicker, title, statement, compactFields], body, { margins: { top: 280, bottom: 280, left: 300, right: 220 } }),
    ] })], [rail, body])];
  }
  if (theme.layout.acknowledgement === "legal-form") {
    const innerWidth = contentWidth() - 1240;
    const compactFields = acknowledgementFields(model, innerWidth, approval);
    return [fixedTable([new TableRow({ children: [tableCell([kicker, title, statement, compactFields], contentWidth() - 520, { borders: allBorders(documentHex(theme.colors.primary), BorderStyle.DOUBLE, 8), margins: { top: 320, bottom: 320, left: 360, right: 360 } })] })], [contentWidth() - 520], { width: contentWidth() - 520, alignment: AlignmentType.CENTER })];
  }
  if (theme.layout.acknowledgement === "signature-panel") {
    return [new Paragraph({ shading: { type: ShadingType.SOLID, color: documentHex(theme.colors.primary), fill: documentHex(theme.colors.primary) }, spacing: { after: 180 }, children: [new TextRun({ text: "FINAL COMMITMENT", bold: true, color: documentHex(theme.colors.onPrimary), size: 18, characterSpacing: 55 })] }), title, statement, fields];
  }
  return [new Paragraph({ border: { top: border(documentHex(theme.colors.accent), 18) }, children: [new TextRun({ text: "AFFIDAVIT OF ACKNOWLEDGEMENT", bold: true, color: documentHex(theme.colors.accent), size: 15, characterSpacing: 50 })] }), spacer(180), title, statement, fields];
}

function acknowledgementFields(model: DocumentRenderModel, availableWidth: number, authorSignature: LogoImage = null) {
  const fields = model.acknowledgement!.fields;
  const half = Math.floor(availableWidth / 2);
  const rows = chunk(fields, 2).map((pair) => new TableRow({ cantSplit: true, children: [0, 1].map((index) => {
    const field = pair[index];
    if (!field) return tableCell([new Paragraph("")], half);
    const signatureImage = field.label === "Signature" && authorSignature
      ? new Paragraph({ border: { bottom: border(documentHex(model.theme.colors.muted), 6) }, spacing: { after: 260 }, children: [new ImageRun({ data: authorSignature.data, type: authorSignature.type, transformation: { width: Math.max(1, Math.round(authorSignature.width * Math.min(1, 180 / Math.max(authorSignature.width, 1), 44 / Math.max(authorSignature.height, 1)))), height: Math.max(1, Math.round(authorSignature.height * Math.min(1, 180 / Math.max(authorSignature.width, 1), 44 / Math.max(authorSignature.height, 1)))) }, altText: drawingAltText("Signature") })] })
      : field.value
        ? new Paragraph({ border: { bottom: border(documentHex(model.theme.colors.muted), 6) }, spacing: { after: field.label === "Signature" ? 260 : 170 }, children: [new TextRun({ text: field.value, color: documentHex(model.theme.colors.ink), size: Math.round(model.typography.paragraphSize * 2), font: model.typography.fontFamily })] })
        : new Paragraph({ border: { bottom: border(documentHex(model.theme.colors.muted), 6) }, spacing: { after: field.label === "Signature" ? 260 : 170 }, children: [new TextRun({ text: " " })] });
    return tableCell([
      new Paragraph({ spacing: { after: 100 }, children: [new TextRun({ text: field.label.toUpperCase(), bold: true, color: documentHex(model.theme.colors.muted), size: 14, characterSpacing: 35, font: model.typography.fontFamily })] }),
      signatureImage,
    ], half, { fill: model.theme.layout.acknowledgement === "signature-panel" ? documentHex(model.theme.colors.soft) : undefined, margins: { top: 120, bottom: 120, left: 140, right: 140 } });
  }) }));
  return fixedTable(rows, [half, half]);
}

function buildHeader(model: DocumentRenderModel, logo: LogoImage, alignment: typeof AlignmentType[keyof typeof AlignmentType], frames: Paragraph[] = []) {
  const { theme, typography } = model;
  const children: ParagraphChild[] = [];
  const brand = getRunningHeaderBrand({ name: model.cover.companyName, companyLogo: model.cover.logo });
  if (brand.kind === "logo" && logo) {
    children.push(new ImageRun({ data: logo.data, type: logo.type, transformation: runningLogoPixels(logo, theme), altText: drawingAltText(`${model.cover.companyName} logo`) }));
  } else if (brand.kind === "name") {
    children.push(new TextRun({ text: brand.text, bold: true, color: documentHex(theme.colors.muted), size: 14, characterSpacing: 20, font: typography.fontFamily }));
  }
  return new Header({ children: [pageBackgroundParagraph(model), ...frames, new Paragraph({
    alignment,
    spacing: { after: HEADER_AFTER },
    children,
  })] });
}

/** The same contained rectangle the PDF engines draw (lib/running-logo.ts), in 96 dpi pixels. */
function runningLogoPixels(logo: NonNullable<LogoImage>, theme: ResolvedDocumentThemeDefinition) {
  const size = fitRunningLogo({ widthPx: logo.width, heightPx: logo.height, scalable: Boolean(logo.scalable) }, runningLogoFit(theme.logoScale));
  return { width: Math.max(1, Math.round(size.widthMm * 96 / 25.4)), height: Math.max(1, Math.round(size.heightMm * 96 / 25.4)) };
}

function buildPageBackgroundHeader(model: DocumentRenderModel) {
  return new Header({ children: [pageBackgroundParagraph(model)] });
}

function buildFooter(model: DocumentRenderModel) {
  const { typography } = model;
  const color = "000000";
  const width = contentWidth();
  const columns = [Math.floor(width * .3), Math.floor(width * .4), width - Math.floor(width * .3) - Math.floor(width * .4)];
  const cell = (label: string, value: ParagraphChild[], alignment: typeof AlignmentType[keyof typeof AlignmentType], cellWidth: number) => tableCell([
    new Paragraph({ alignment, spacing: { before: 80 }, children: [
      new TextRun({ text: `${label} `, bold: true, color, size: 16, font: typography.fontFamily }),
      ...value,
    ] }),
  ], cellWidth, { margins: { top: 80, bottom: 20, left: 40, right: 40 } });
  const reviewInfo = model.footer.reviewDate;
  return new Footer({ children: [fixedTable([new TableRow({ children: [
    cell("Document No.", [new TextRun({ text: model.footer.documentNumber, color, size: 16, font: typography.fontFamily })], AlignmentType.LEFT, columns[0]),
    cell("Next Review", [new TextRun({ text: reviewInfo, color, size: 16, font: typography.fontFamily })], AlignmentType.CENTER, columns[1]),
    cell("Page", [new TextRun({ text: " ", color, size: 16, font: typography.fontFamily }), new TextRun({ children: [PageNumber.CURRENT], color, size: 16, font: typography.fontFamily })], AlignmentType.RIGHT, columns[2]),
  ] })], columns, { width })] });
}

function fixedTable(rows: TableRow[], columnWidths: number[], options: { width?: number; alignment?: typeof AlignmentType[keyof typeof AlignmentType]; cellSpacing?: number } = {}) {
  const width = options.width || columnWidths.reduce((total, value) => total + value, 0);
  return new Table({
    rows,
    width: { size: width, type: WidthType.DXA },
    columnWidths,
    layout: TableLayoutType.FIXED,
    alignment: options.alignment,
    cellSpacing: options.cellSpacing ? { value: options.cellSpacing, type: WidthType.DXA } : undefined,
    borders: noBorders(),
  });
}

function tableCell(children: DocBlock[], width: number, options: {
  fill?: string;
  textDirection?: typeof TextDirection[keyof typeof TextDirection];
  verticalAlign?: TableVerticalAlign;
  columnSpan?: number;
  margins?: { top: number; bottom: number; left: number; right: number };
  borders?: ReturnType<typeof allBorders> | Partial<ReturnType<typeof allBorders>>;
} = {}) {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    shading: options.fill ? { type: ShadingType.SOLID, color: options.fill, fill: options.fill } : undefined,
    margins: options.margins || { top: CELL_MARGIN, bottom: CELL_MARGIN, left: CELL_MARGIN, right: CELL_MARGIN },
    verticalAlign: options.verticalAlign || VerticalAlign.CENTER,
    textDirection: options.textDirection,
    columnSpan: options.columnSpan,
    borders: options.borders,
    children,
  });
}

function imageParagraph(logo: NonNullable<LogoImage>, alignment: typeof AlignmentType[keyof typeof AlignmentType], width: number, height: number, after = 80, description = "Policy image") {
  return new Paragraph({ alignment, spacing: { after }, children: [new ImageRun({ data: logo.data, type: logo.type, transformation: { width, height }, altText: drawingAltText(description) })] });
}

export async function customCoverImage(policy: Policy, model: DocumentRenderModel, includeElements = false, includeText = false): Promise<LogoImage> {
  const composition = model.cover.composition;
  if (!composition) return null;
  const cover = await renderCoverRaster(policy, composition, { includeElements, includeText });
  return { data: await cover.png().toBuffer(), type: "png", width: 2480, height: 3508 };
}

function customCoverParagraph(background: NonNullable<LogoImage>, overlays: ParagraphChild[]) {
  return new Paragraph({
    spacing: { before: 0, after: 0 },
    children: [
      new ImageRun({
        data: background.data,
        type: background.type,
        transformation: { width: A4_WIDTH_PX, height: A4_HEIGHT_PX },
        floating: {
          horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, offset: 0 },
          verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, offset: 0 },
          allowOverlap: true,
          // Keep the full-page artwork behind editable cover layers so Word
          // cannot paint it over the company logo or authored text.
          behindDocument: true,
          lockAnchor: true,
          layoutInCell: false,
          wrap: { type: TextWrappingType.NONE },
          margins: { top: 0, bottom: 0, left: 0, right: 0 },
          zIndex: 1,
        },
        altText: drawingAltText("Custom cover background"),
      }),
      // Keep a body anchor for the cover and its page-relative editable layers.
      new TextRun({ text: "" }),
      ...overlays,
    ],
  });
}

type EditableCoverMediaElement = Extract<NonNullable<DocumentRenderModel["cover"]["composition"]>["elements"][number], { type: "image" | "logo" }>;
type EditableCoverTextElement = Extract<NonNullable<DocumentRenderModel["cover"]["composition"]>["elements"][number], { type: "text" }>;

async function buildEditableCustomCoverElements(policy: Policy, model: DocumentRenderModel): Promise<ParagraphChild[]> {
  const composition = model.cover.composition;
  if (!composition) return [];
  const elements: ParagraphChild[] = [];
  const detailsDrop = legacyDetailsDropMm(policy, composition);
  const layers = composition.elements.filter((item) => item.visible).sort((left, right) => left.zIndex - right.zIndex);
  // Word stacks layers that share a number in any order, so authored ones are numbered in turn.
  const stacking = (element: CoverElement) => 100 + (composition.authored ? (layers.indexOf(element) + 1) * 2 : Math.max(1, element.zIndex));
  // Drawing the pictures is the slow part, so they are all drawn at once.
  const pictures = await Promise.all(layers.map((element) => composition.authored && (element.type !== "text" || element.highlight) ? renderCoverLayers(policy, composition, [element]) : null));
  for (const [index, element] of layers.entries()) {
    if (element.type === "text") {
      const bands = pictures[index];
      if (bands) {
        elements.push(new ImageRun({
          data: bands.png,
          type: "png",
          transformation: { width: bands.width * COVER_MM_TO_PX, height: bands.height * COVER_MM_TO_PX },
          floating: coverElementFloating(bands, stacking(element) - 1),
          altText: drawingAltText("Highlight behind the text"),
        }));
      }
      const placed = detailsDrop && element.groupId === COVER_DETAILS_GROUP_ID ? { ...element, y: element.y + detailsDrop } : element;
      elements.push(editableCoverTextBox(placed, coverTextValue(policy, element), composition, stacking(element)) as unknown as ParagraphChild);
      continue;
    }
    if (composition.authored || element.type === "shape") {
      const picture = pictures[index];
      if (!picture) continue;
      elements.push(new ImageRun({
        data: picture.png,
        type: "png",
        transformation: { width: picture.width * COVER_MM_TO_PX, height: picture.height * COVER_MM_TO_PX },
        floating: coverElementFloating(picture, stacking(element)),
        altText: drawingAltText(element.type === "shape" ? element.name || "Cover shape" : element.altText),
      }));
      continue;
    }
    const source = element.type === "logo" ? element.assetId || policy.company.companyLogo : element.assetId;
    const image = await coverLayerImage(source, element);
    if (!image) continue;
    elements.push(new ImageRun({
      data: image.data,
      type: image.type,
      transformation: {
        width: Math.max(1, Math.round(element.width * COVER_MM_TO_PX)),
        height: Math.max(1, Math.round(element.height * COVER_MM_TO_PX)),
        rotation: element.rotation,
      },
      floating: coverElementFloating(element, stacking(element)),
      altText: drawingAltText(element.altText),
    }));
  }
  return elements;
}

function coverElementFloating(element: { x: number; y: number }, zIndex: number) {
  return {
    horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, offset: Math.round(element.x * COVER_MM_TO_EMU) },
    verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, offset: Math.round(element.y * COVER_MM_TO_EMU) },
    allowOverlap: true,
    behindDocument: false,
    lockAnchor: true,
    layoutInCell: false,
    wrap: { type: TextWrappingType.NONE },
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    zIndex,
  } as const;
}

async function coverLayerImage(source: string | undefined, element: EditableCoverMediaElement): Promise<LogoImage> {
  const image = await logoFromDataUrl(source);
  if (!image) return null;
  const width = Math.max(1, Math.round(element.width * COVER_MM_TO_PX));
  const height = Math.max(1, Math.round(element.height * COVER_MM_TO_PX));
  let rendered = sharp(image.data)
    .ensureAlpha()
    .resize({
      width,
      height,
      fit: element.fit,
      position: coverImageGravity(element.focalPoint.x, element.focalPoint.y),
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    });
  if (element.opacity < 1) {
    const alpha = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="rgba(255,255,255,${element.opacity})"/></svg>`);
    rendered = rendered.composite([{ input: alpha, blend: "dest-in" }]);
  }
  return { data: await rendered.png().toBuffer(), type: "png", width, height };
}

function coverImageGravity(x: number, y: number): string {
  const horizontal = x <= 33 ? "west" : x >= 67 ? "east" : "centre";
  const vertical = y <= 33 ? "north" : y >= 67 ? "south" : "centre";
  if (horizontal === "centre" && vertical === "centre") return "centre";
  if (horizontal === "centre") return vertical;
  if (vertical === "centre") return horizontal;
  return `${vertical}${horizontal}`;
}

/** Covers that are not authored keep the faces they have always had. */
function coverTextWordFont(element: EditableCoverTextElement, presentation: ReturnType<typeof getCoverTextPresentation>, composition: CoverTextSource) {
  return composition.authored ? coverWordFont(presentation.fontFamily, presentation.bold, element.italic, presentation.fontSize) : undefined;
}

/** Every font one text needs in Word. `own` is set when the cover brings the faces itself. */
function coverTextFonts(policy: Policy, element: EditableCoverTextElement, composition: CoverTextSource) {
  const { presentation, lines } = resolveCoverTextLayout(coverTextValue(policy, element), element, composition);
  const borrows = composition.authored && lines.some((line) => coverFontRuns(line, presentation.fontFamily).some((run) => run.missing));
  return [element.fontFamily, ...(borrows ? [coverFallbackFont(element.fontFamily)] : [])]
    .map((family) => ({ family, own: coverTextWordFont(element, { ...presentation, fontFamily: family }, composition) }));
}

/**
 * How much lower the date and revision go in Word on an older cover. Word sets
 * those titles with the font's own, wider line spacing, so every line after the
 * first hangs lower than in the other outputs and would run into them.
 */
function legacyDetailsDropMm(policy: Policy, composition: NonNullable<DocumentRenderModel["cover"]["composition"]>): number {
  if (composition.authored) return 0;
  const texts = composition.elements.filter((element): element is EditableCoverTextElement => element.type === "text");
  const title = texts.find((element) => element.content.kind === "binding" && element.content.binding === "policyTitle");
  const details = texts.filter((element) => element.groupId === COVER_DETAILS_GROUP_ID);
  if (!title || title.rotation || !details.length) return 0;
  const { lines, rowMm } = drawnCoverTextRows(title, resolveCoverTextLayout(coverTextValue(policy, title), title, composition));
  const top = Math.min(...details.map((element) => element.y)), bottom = Math.max(...details.map((element) => element.y + element.height));
  const beside = details.every((element) => element.x >= title.x + title.width || element.x + element.width <= title.x);
  if (beside || top < title.y + rowMm) return 0;
  const { ascent, descent } = coverLetterMetrics(title.fontFamily);
  return Math.max(0, Math.min((lines.length - 1) * rowMm * Math.max(0, ascent + descent - 1), COVER_HEIGHT_MM - 8 - bottom));
}

function editableCoverTextBox(element: EditableCoverTextElement, value: string, composition: CoverTextSource, zIndex: number) {
  const layout = resolveCoverTextLayout(value, element, composition);
  const presentation = layout.presentation;
  const points = (millimetres: number) => `${(millimetres * 72 / 25.4).toFixed(2)}pt`;
  const lines = layout.lines;
  // Word only moves pairs such as "y," together when asked to.
  const characterSpacing = `${presentation.letterSpacing ? `<w:spacing w:val="${Math.round(presentation.letterSpacing * 20)}"/>` : ""}${composition.authored ? '<w:kern w:val="2"/>' : ""}`;
  // Word sizes are half points. Rounding an authored size up could push a line past its box.
  const size = composition.authored ? Math.floor(presentation.fontSize * 2 + 0.01) : Math.round(presentation.fontSize * 2);
  // Word ignores the opacity of a text box, so the letters themselves are made see-through.
  const legacyFill = element.opacity < 1
    ? `<w14:textFill><w14:solidFill><w14:srgbClr w14:val="${documentHex(presentation.color)}"><w14:alpha w14:val="${Math.round((1 - element.opacity) * 100000)}"/></w14:srgbClr></w14:solidFill></w14:textFill>`
    : "";
  const runProperties = (family: string) => {
    const font = escapeXml(coverTextWordFont(element, { ...presentation, fontFamily: family }, composition)?.name ?? family);
    const color = documentHex(presentation.gradient?.to ?? (presentation.hollow && presentation.outline ? presentation.outline.color : presentation.color));
    const underline = element.underline ? `<w:u w:val="single"${presentation.gradient || presentation.hollow ? ` w:color="${color}"` : ""}/>` : "";
    return `<w:rPr><w:rFonts w:ascii="${font}" w:cs="${font}" w:eastAsia="${font}" w:hAnsi="${font}"/>${presentation.bold ? "<w:b/><w:bCs/>" : ""}${element.italic ? "<w:i/><w:iCs/>" : ""}${underline}${presentation.textShadow && !composition.authored ? '<w:shadow w:val="true"/>' : ""}<w:color w:val="${color}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/>${characterSpacing}${composition.authored ? coverWordEffects(presentation, element, family) : legacyFill}</w:rPr>`;
  };
  const words = (text: string, first: boolean) => `${first ? "" : "<w:br/>"}<w:t xml:space="preserve">${escapeXml(text)}</w:t>`;
  // Word would pick any font for a character this one lacks, so those get a run in the font the other outputs use.
  const parts: { missing: boolean; xml: string }[] = [];
  lines.forEach((line, index) => {
    const split = composition.authored && line ? coverFontRuns(line, presentation.fontFamily) : [{ text: line, missing: false }];
    split.forEach(({ text, missing }, position) => {
      const xml = words(text, !index || position > 0);
      const last = parts.at(-1);
      if (last?.missing === missing) last.xml += xml;
      else parts.push({ missing, xml });
    });
  });
  const runs = parts.map(({ missing, xml }) => `<w:r>${runProperties(missing ? coverFallbackFont(presentation.fontFamily) : presentation.fontFamily)}${xml}</w:r>`).join("");
  const alignment = element.align === "center" ? "center" : element.align === "right" ? "right" : "left";
  // Word cuts letters off at the edge of the text area, so authored boxes get
  // room above and below for tight lines: an inset, and space after the text.
  // Marks of Indian scripts are cut off at the edge of the line itself, so a single
  // line gets a taller one (mm more) around the same baseline.
  const taller = composition.authored && lines.length === 1 && hasTallMarks(lines[0]) ? presentation.fontSize * 25.4 / 72 * Math.max(0, TALL_LINE - element.lineHeight) : 0;
  const room = composition.authored ? presentation.fontSize * 25.4 / 72 * 0.4 + taller * 0.8 : 0;
  // Word puts the baseline at 80% of an exact line, CSS by the font's own ascent
  // and descent. Shifting the text within that room makes them agree.
  const metrics = cssLineMetrics(typstFontFamily(presentation.fontFamily, "Arimo"));
  const drop = composition.authored ? presentation.fontSize * 25.4 / 72 * Math.max(-0.35, Math.min(0.35, (metrics.ascent - metrics.descent) / 2 - 0.3 * element.lineHeight)) : 0;
  const height = (composition.authored ? Math.max(element.height, layout.contentHeightMm) : element.height) + room * 2;
  // Authored lines are as tall as in the preview; "auto" would scale the font's own spacing instead.
  const lineSpacing = composition.authored
    ? `w:line="${Math.round((presentation.fontSize * element.lineHeight + taller * 72 / 25.4) * 20)}" w:lineRule="exact"`
    : `w:line="${Math.round(240 * element.lineHeight)}" w:lineRule="auto"`;
  const anchor = composition.authored ? element.verticalAlign ?? "top" : "top";
  // A little wider than the saved box on its open side, so a rounding difference
  // in Word's own measuring cannot wrap an authored line a second time.
  const longest = composition.authored ? Math.max(...lines.map((line) => measureCoverTextMm(line, element, presentation.fontSize, presentation.letterSpacing))) : 0;
  const spare = composition.authored ? Math.max(element.width, longest) * 1.02 - element.width : 0;
  // Word also cuts a soft shadow off at the sides, and strokes that reach past their letter.
  const side = composition.authored ? Math.max(presentation.textShadow ? 3 : 0, coverLetterMetrics(presentation.fontFamily).side * presentation.fontSize * 25.4 / 72) : 0;
  const x = element.x - side - spare * (element.align === "right" ? 1 : element.align === "center" ? 0.5 : 0);
  const width = element.width + spare + side * 2;
  const paragraph = `<w:p><w:pPr><w:jc w:val="${alignment}"/><w:ind w:left="0" w:right="0" w:firstLine="0"/><w:spacing w:before="0" w:after="${Math.round((room - drop - taller * 0.2) * 1440 / 25.4)}" ${lineSpacing}/></w:pPr>${runs}</w:p>`;
  if (composition.authored && element.rotation) return turnedCoverTextBox(element, { x, y: element.y - room, width, height }, { top: room + drop - taller * 0.8, side }, paragraph, anchor, zIndex);
  const style = [
    "left:0",
    "top:0",
    "position:absolute",
    `margin-left:${points(x)}`,
    `margin-top:${points(element.y - room)}`,
    `width:${points(width)}`,
    `height:${points(height)}`,
    `rotation:${element.rotation}`,
    `z-index:${zIndex}`,
    `opacity:${Math.round(element.opacity * 100)}%`,
    ...(anchor === "top" ? [] : [`v-text-anchor:${anchor}`]),
    "mso-position-horizontal:absolute",
    "mso-position-horizontal-relative:page",
    "mso-position-vertical:absolute",
    "mso-position-vertical-relative:page",
    // This controls wrapping *inside* the shape. `none` lets Word widen a
    // right-aligned title box past its saved width, even with explicit breaks.
    "mso-wrap-style:square",
  ].join(";");
  const xml = `<w:r><w:pict><v:shape id="cover-text-${escapeXml(element.id)}" type="#_x0000_t202" filled="f" stroked="f" o:allowincell="f" style="${style}"><v:textbox inset="${side ? points(side) : 0},${room ? points(room + drop - taller * 0.8) : 0},${side ? points(side) : 0},0" style="mso-fit-shape-to-text:f;v-text-anchor:${anchor}"><w:txbxContent>${paragraph}</w:txbxContent></v:textbox></v:shape><w10:wrap type="none" anchorx="page" anchory="page"/></w:pict></w:r>`;
  const imported = ImportedXmlComponent.fromXmlString(xml) as unknown as { root?: unknown[] };
  const root = imported.root?.[0];
  if (!root) throw new Error("Unable to import editable cover text box XML");
  return root;
}

/** Word turns the text of a DrawingML shape, but only the frame of a VML one. */
function turnedCoverTextBox(element: EditableCoverTextElement, box: { x: number; y: number; width: number; height: number }, inset: { top: number; side: number }, paragraph: string, anchor: "top" | "middle" | "bottom", zIndex: number) {
  const emu = (millimetres: number) => Math.round(millimetres * COVER_MM_TO_EMU);
  const angle = element.rotation * Math.PI / 180;
  // The spare width moves the turning point off the saved box's centre; this moves it back.
  const offCentre = box.x + box.width / 2 - (element.x + element.width / 2);
  const x = box.x - offCentre * (1 - Math.cos(angle));
  const y = box.y + offCentre * Math.sin(angle);
  const { id, name } = drawingAltText(`Cover text ${element.id}`);
  const label = name.replace(/[&<>"]/g, "");
  const xml = `<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${zIndex}" behindDoc="0" locked="1" layoutInCell="0" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${emu(x)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${emu(y)}</wp:posOffset></wp:positionV><wp:extent cx="${emu(box.width)}" cy="${emu(box.height)}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${id}" name="${label}"/><wp:cNvGraphicFramePr/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm rot="${Math.round(((element.rotation % 360) + 360) % 360 * 60000)}"><a:off x="0" y="0"/><a:ext cx="${emu(box.width)}" cy="${emu(box.height)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></wps:spPr><wps:txbx><w:txbxContent>${paragraph}</w:txbxContent></wps:txbx><wps:bodyPr rot="0" vert="horz" wrap="square" lIns="${emu(inset.side)}" tIns="${emu(inset.top)}" rIns="${emu(inset.side)}" bIns="0" anchor="${{ top: "t", middle: "ctr", bottom: "b" }[anchor]}" anchorCtr="0"><a:noAutofit/></wps:bodyPr></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
  const imported = ImportedXmlComponent.fromXmlString(xml) as unknown as { root?: unknown[] };
  const root = imported.root?.[0];
  if (!root) throw new Error("Unable to import turned cover text box XML");
  return root;
}

function pageBackgroundParagraph(model: DocumentRenderModel) {
  const background = model.theme.background;
  const pageWidth = Math.round(PAGE_WIDTH / 15);
  const pageHeight = Math.round(PAGE_HEIGHT / 15);
  const fill = background.kind === "solid" ? `#${documentHex(background.color)}` : "url(#pageWash)";
  const coordinates = background.kind === "gradient" && background.direction === "horizontal"
    ? 'x1="0" y1="0" x2="1" y2="0"'
    : background.kind === "gradient" && background.direction === "vertical"
      ? 'x1="0" y1="0" x2="0" y2="1"'
      : 'x1="0" y1="0" x2="1" y2="1"';
  const gradient = background.kind === "gradient"
    ? `<defs><linearGradient id="pageWash" ${coordinates}><stop offset="0" stop-color="#${documentHex(background.from)}"/><stop offset="1" stop-color="#${documentHex(background.to)}"/></linearGradient></defs>`
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pageWidth}" height="${pageHeight}" viewBox="0 0 ${pageWidth} ${pageHeight}">${gradient}<rect width="${pageWidth}" height="${pageHeight}" fill="${fill}"/></svg>`;
  return new Paragraph({
    spacing: { before: 0, after: 0 },
    children: [new ImageRun({
      data: Buffer.from(svg),
      type: "svg",
      fallback: { data: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL3zgAAAABJRU5ErkJggg==", "base64"), type: "png" },
      transformation: { width: pageWidth, height: pageHeight },
      floating: {
        horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, align: HorizontalPositionAlign.CENTER },
        verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, align: VerticalPositionAlign.CENTER },
        behindDocument: true,
        allowOverlap: true,
        lockAnchor: true,
        layoutInCell: false,
        wrap: { type: TextWrappingType.NONE },
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
      },
      altText: drawingAltText("Document page background", "Theme-colored page background"),
    })],
  });
}

function densityScale(density: DocumentRenderModel["theme"]["density"]): number {
  return density === "compact" ? .82 : density === "spacious" ? 1.18 : 1;
}

function spacer(before: number) {
  return new Paragraph({ spacing: { before }, children: [new TextRun({ text: " ", size: 2 })] });
}

function border(color: string, size: number, style: typeof BorderStyle[keyof typeof BorderStyle] = BorderStyle.SINGLE) {
  return { color, size, style, space: 1 };
}

function allBorders(color: string, style: typeof BorderStyle[keyof typeof BorderStyle], size: number) {
  const value = border(color, size, style);
  return { top: value, bottom: value, left: value, right: value, insideHorizontal: value, insideVertical: value };
}

/**
 * The grid of a policy table. With the default 1 pt border space Word steps every
 * vertical line at each row. That is lost in the pale line colour but plain in a
 * chosen one, so a chosen colour drops the space; other documents stay as they were.
 */
function tableLines(theme: ResolvedDocumentThemeDefinition) {
  const line = { ...border(documentHex(tableLineColor(theme)), 5), ...(theme.tableBorder?.color ? { space: 0 } : {}) };
  return { top: line, bottom: line, left: line, right: line, insideHorizontal: line, insideVertical: line };
}

function noBorders() {
  const none = border("FFFFFF", 0, BorderStyle.NONE);
  return { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none };
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
}

function scaledWidths(widths: number[], totalWidth: number) {
  const sourceTotal = widths.reduce((total, width) => total + width, 0);
  const scaled = widths.map((width) => Math.floor((width / sourceTotal) * totalWidth));
  scaled[scaled.length - 1] += totalWidth - scaled.reduce((total, width) => total + width, 0);
  return scaled;
}

async function loadSdgImages(numbers: number[]) {
  const entries = await Promise.all(numbers.map(async (number) => {
    try {
      const image = await readFile(path.join(process.cwd(), "public", "E SDG Icons PRINT", `E_SDG_PRINT-${String(number).padStart(2, "0")}.jpg`));
      return [number, image] as const;
    } catch {
      return null;
    }
  }));
  const images = new Map<number, Uint8Array>();
  entries.forEach((entry) => {
    if (entry) images.set(entry[0], entry[1]);
  });
  return images;
}

/** The largest size that fits the box with the logo's proportions kept, without enlarging pixels. */
function containedSize(logo: NonNullable<LogoImage>, maxWidth: number, maxHeight: number) {
  const scale = Math.min(1, maxWidth / logo.width, maxHeight / logo.height);
  return { width: Math.max(1, Math.round(logo.width * scale)), height: Math.max(1, Math.round(logo.height * scale)) };
}

/** The running-header logo: cropped to its artwork, then as a Word-ready PNG or JPEG. */
async function runningLogoFromDataUrl(source?: string): Promise<LogoImage> {
  const decoded = decodeLogoDataUrl(source);
  if (!decoded) return null;
  try {
    const prepared = await prepareRunningLogo(decoded);
    if (prepared.mime === "image/png" || prepared.mime === "image/jpeg") {
      return { data: prepared.content, type: prepared.mime === "image/png" ? "png" : "jpg", width: prepared.widthPx || 106, height: prepared.heightPx || 30 };
    }
    // Vector and WebP logos become a PNG; SVG is rendered at 4x so it stays sharp at the 46 mm box.
    const converted = await sharp(prepared.content, prepared.scalable ? { density: 288 } : {}).png().toBuffer();
    const { width, height } = await sharp(converted).metadata();
    return { data: converted, type: "png", width: width || 106, height: height || 30, scalable: prepared.scalable };
  } catch {
    return logoFromDataUrl(source);
  }
}

async function logoFromDataUrl(source?: string): Promise<LogoImage> {
  const match = source?.match(/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,([\s\S]+)$/i);
  if (!match) return null;
  const format = match[1].toLowerCase();
  const data = Buffer.from(match[2], "base64");
  if (format === "webp" || format === "svg+xml") {
    const converted = await sharp(data).png().toBuffer();
    const metadata = await sharp(converted).metadata();
    return { data: converted, type: "png", width: metadata.width || 106, height: metadata.height || 30 };
  }
  const metadata = await sharp(data).metadata();
  return { data, type: format === "png" ? "png" : "jpg", width: metadata.width || 106, height: metadata.height || 30 };
}
