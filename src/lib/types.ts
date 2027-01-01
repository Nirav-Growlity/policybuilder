export type PolicyType = "environmental" | "labour-human-rights" | "living-wage" | "ethics" | "sustainable-procurement";
export type ReviewFrequency = "Quarterly" | "Half-Yearly" | "Yearly" | "Bi-Yearly";

export interface Site {
  id?: string;
  location?: string;
  address: string;
  primaryFunction?: string;
}

export interface Company {
  name: string;
  /** Sector. Retains its historical JSON key for saved-policy compatibility. */
  industry: string;
  /** Subsector. Retains its historical JSON key for saved-policy compatibility. */
  subCategory?: string;
  /** Industry group or detailed class within the selected subsector. */
  industryDetail?: string;
  country?: string;
  websiteLink?: string;
  companyLogo?: string;
  logoPalette?: LogoColorPalette;
  reportingPeriod?: "FY" | "CY";
  site?: string;
  sites?: Site[];
  docNum: string;
  revNum: string;
  effectiveDate: string;
  lastReviewDate?: string;
  reviewDate: string;
  reviewFrequency?: ReviewFrequency;
  approver: string;
  reviewerDesignations?: string[];
}

export function getCompanySites(company?: Company): Site[] {
  if (!company) return [];
  if (Array.isArray(company.sites) && company.sites.length > 0) {
    return company.sites;
  }
  const legacyAddr = company.site || (company as Company & { address?: string }).address;
  if (legacyAddr && String(legacyAddr).trim()) {
    return [
      {
        location: company.name || "Main Site",
        address: String(legacyAddr).trim(),
        primaryFunction: "Operating Facility",
      },
    ];
  }
  return [];
}

export interface Declaration {
  preface: string;
  declaration: string;
  scope: string;
}

export interface PolicyDefinitions {
  title: string;
  content: string;
}

export interface FocusAreaSelectionItem {
  id: string;
  label: string;
  selected: boolean;
}

export type FocusAreaSelectionState =
  | { mode: "profile-default" }
  | {
      mode: "custom";
      /** Optional selectable rows for profile defaults and user-managed areas. */
      focusAreaItems?: FocusAreaSelectionItem[];
    }
  | {
      mode: "catalog";
      catalogKey: string;
      selectedFixedAreaIds: string[];
      manualAreas: string[];
      /** Includes unchecked manual rows so they remain available to reselect. */
      focusAreaItems?: FocusAreaSelectionItem[];
      /** Display labels chosen for fixed area IDs; IDs retain their workbook identity. */
      fixedAreaLabelOverrides?: Record<string, string>;
    };

export interface QuantitativeTarget {
  target: string;
  baseline: string;
  deadline: string;
  reportingFrequency?: "Annually" | "Target period";
  subtopics?: string[];
}

export interface QuantitativeArea {
  area: string;
  targets: QuantitativeTarget[];
}

export interface Responsibility {
  role: string;
  duty: string;
}

export type StepId =
  | "structure"
  | "declaration"
  | "focus"
  | "qualitative"
  | "quantitative"
  | "sdg"
  | "responsibilities"
  | "custom"
  | "export";

export type PresentationTemplate =
  | "standard"
  | "executive"
  | "comprehensive";

export type VisualStyle = "corporate" | "modern";

export type DocumentLayoutId =
  | "clean-essentials"
  | "executive"
  | "governance"
  | "institutional"
  | "editorial"
  | "impact"
  | "data"
  | "technical";

export type CanonicalDocumentTemplateId =
  | "standard-pack"
  | "executive-brief"
  | "controlled-manual"
  | "governance-register"
  | "operations-guide"
  | "sustainability-charter"
  | "people-charter"
  | "metrics-ledger";

/** Hidden aliases retained so saved policies can migrate without data loss. */
export type DocumentTemplateAliasId =
  | "corporate-standard-v1" | "executive-editorial-v1" | "governance-manual-v1"
  | "modern-minimal-v1" | "sustainability-report-v1" | "institutional-classic-v1"
  | "plain-standard" | "modern-standard" | "accessible-standard" | "monochrome-grid"
  | "board-paper" | "leadership-memo"
  | "governance-manual" | "compliance-policy" | "audit-dossier"
  | "public-sector-standard" | "institutional-report" | "legal-register"
  | "editorial-report" | "magazine-policy" | "field-report"
  | "sustainability-report" | "outcome-impact" | "community-brief"
  | "kpi-report" | "performance-review"
  | "research-paper" | "technical-standard" | "evidence-review"
  | "evergreen-heritage" | "executive-navy" | "modern-teal" | "earth-editorial" | "sdg-impact";

/**
 * Persisted template identifiers remain accepted at the type boundary while
 * the visible catalog exposes only CanonicalDocumentTemplateId values.
 */
export type DocumentTemplateId = CanonicalDocumentTemplateId | DocumentTemplateAliasId;

/** Deprecated alias: presentation was previously called DocumentTheme. */
export type DocumentThemeId = DocumentTemplateId | DocumentTemplateAliasId;

export type LegacyDocumentThemeId = DocumentTemplateAliasId;

export type StandardSectionKind =
  | "preface" | "declaration" | "scope" | "definitions"
  | "focus" | "qualitative" | "quantitative" | "sdg" | "responsibilities"
  | "monitoring" | "review" | "revision";

export type RichTextBlock = {
  id: string;
  type: "paragraph" | "bullets" | "numbered" | "table";
  text: string;
  columns?: string[];
  rows?: string[][];
};

export type ListMarkerStyle = "bullet" | "number";

export interface PolicyListFormatting {
  outline?: ListMarkerStyle;
  focusAreas?: ListMarkerStyle;
  qualitativeGroups?: ListMarkerStyle;
  qualitativeItems?: ListMarkerStyle;
  quantitativeGroups?: ListMarkerStyle;
  quantitativeItems?: ListMarkerStyle;
  responsibilities?: ListMarkerStyle;
}

export interface PolicySection {
  id: string;
  kind: StandardSectionKind | "custom";
  title: string;
  enabled: boolean;
  blocks?: RichTextBlock[];
}

export type SdgDisplayMode = "names" | "tiles";
export type LogoPosition = "left" | "center" | "right";
export type BrandColorSource = "logo" | "template";
export type DocumentTypography = {
  fontFamily: string;
  headingFontFamily?: string;
  headingSize: number;
  subheadingSize: number;
  paragraphSize: number;
  lineSpacing: number;
};

export type DocumentThemePalette = {
  primary: string;
  primaryDark: string;
  subheading: string;
  soft: string;
  paper: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
  onPrimary: string;
};

/** Persisted colors extracted from the uploaded company logo. */
export type LogoColorPalette = Pick<DocumentThemePalette, "primary" | "primaryDark" | "soft" | "accent" | "onPrimary"> & {
  /** Read from the same pixels. Missing on palettes saved before covers used it. */
  mark?: LogoMark;
};

/** The shape of a logo and how much of it a light and a dark ground hide, so a cover can place it without its pixels. */
export type LogoMark = {
  /** Width over height of the whole picture. */
  aspect: number;
  /** Empty margins inside the picture, as shares of it: left, top, right, bottom. */
  inset: [number, number, number, number];
  /** Shares of the logo that cannot be seen on white and on near-black. */
  onWhite: number;
  onBlack: number;
  /** It has a background of its own, so nothing behind it can hide it. */
  solid?: true;
  /** Its main colours, largest first, unless it is solid. Missing on notes from before they were kept. */
  colours?: LogoColour[];
};

/** `area` is this colour's share of the logo, `lost` the share of the logo that cannot be seen on a ground of this colour. */
export type LogoColour = { color: string; area: number; lost: number };

/** What an AI cover remembers about its artwork where the brand stands, for a logo or name that changes later. */
export type CoverBrandNote = {
  /** The place for a logo, mm. */
  box: { x: number; y: number; width: number; height: number };
  align: "left" | "center" | "right";
  /** How the company name reads there. */
  name: { color: string; shadow?: true; band?: string };
  /** Whether the artwork there hides light and dark parts of a logo. */
  hidesLight: boolean;
  hidesDark: boolean;
  /** The main colours of the artwork there, with their shares. Missing on covers from before they were kept. */
  ground?: { color: string; share: number }[];
  /** The logo the cover was made with. */
  logo?: LogoMark;
};

export type ThemeBackground =
  | { kind: "solid"; color: string }
  | {
      kind: "gradient";
      from: string;
      to: string;
      direction: "vertical" | "horizontal" | "diagonal";
    };

export type ThemeDensity = "compact" | "balanced" | "spacious";
export type DocumentTextAlignment = "left" | "center" | "right" | "justify";
/** Logo size as a percentage of the existing medium size; legacy labels remain readable. */
export type LogoScale = number | "small" | "medium" | "large";

export type PageBorderScope = "all" | "all-except-cover" | "cover";
export type PageBorder = { enabled: boolean; widthPt: number; insetMm: number; color?: string; scope: PageBorderScope };

/** Colour of every line that draws a policy table. Not set: the document's line colour. */
export type TableBorder = { color?: string };

export type DocumentThemeOverrides = {
  pageBorder?: PageBorder;
  tableBorder?: TableBorder;
  schemaVersion: 1;
  customThemeName?: string;
  colors?: Partial<DocumentThemePalette>;
  background?: ThemeBackground;
  density?: ThemeDensity;
  textAlignment?: DocumentTextAlignment;
  logoScale?: LogoScale;
};

/** Branding overrides kept separately from visual-template composition. */
export type TemplateBrandOverrides = DocumentThemeOverrides;

export type TemplateComposition = {
  coverScene: string;
  contentsScene: string;
  pageZones: string;
  sectionHeading: string;
  narrativeTreatment: string;
  listTreatment: string;
  targetTreatment: string;
  tableTreatment: string;
  runningFurniture: string;
  approvalTreatment: string;
  controlTreatment: string;
  imageSlots: readonly ("cover" | "section")[];
  fallbackArtwork: string;
  densityRule: ThemeDensity;
  overflowRule: string;
};

export type SavedDocumentTheme = {
  schemaVersion: 1;
  id: string;
  name: string;
  baseThemeId: DocumentThemeId;
  baseTemplateId?: DocumentTemplateId;
  overrides: DocumentThemeOverrides;
  typography: DocumentTypography;
  visualStyle: VisualStyle;
  logoPosition: LogoPosition;
  sdgDisplay: SdgDisplayMode;
  createdAt: string;
  updatedAt: string;
};

export type FeatureImagePlacement = "cover" | "section";

export type PolicyFeatureImage = {
  dataUrl: string;
  mimeType: "image/png" | "image/jpeg";
  width: number;
  height: number;
  placement: FeatureImagePlacement;
  focalPosition: { x: number; y: number };
  altText: string;
};

export type CoverBinding = "policyTitle" | "companyName" | "documentNumber" | "effectiveDate" | "revision" | "nextReview";

/** Two-colour gradient; `angle` is a CSS angle, 0 to 360. */
export type CoverGradient = { from: string; to: string; angle: number };

export type CoverElementGeometry = {
  /** Layer name shown in the editor. */
  name?: string;
  /** Layers sharing a groupId are selected and moved together. */
  groupId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Media defaults to true; text defaults to false when omitted by older saves. */
  aspectLocked?: boolean;
  rotation: number;
  opacity: number;
  zIndex: number;
  visible: boolean;
  locked: boolean;
  /** The layer's job in a styled title. Authored covers only. */
  role?: CoverElementRole;
};

/** A whole title, its two halves (`part` of the policy title), or the rules, bars and pills around it. */
export type CoverElementRole = "title" | "titleLead" | "titleLast" | "titleAccent";

export type CoverDateFormat = "iso" | "short" | "long";

export type CoverTextContent =
  | { kind: "literal"; text: string }
  /**
   * `prefix` prints only when the value is not empty; `dateFormat` applies to dates only.
   * `part` applies to the policy title only: all words but the last, or the last word.
   */
  | { kind: "binding"; binding: CoverBinding; prefix?: string; dateFormat?: CoverDateFormat; part?: "lead" | "last" };

export type CoverTextElement = CoverElementGeometry & {
  id: string;
  type: "text";
  content: CoverTextContent;
  fontFamily: string;
  fontSize: number;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: "left" | "center" | "right";
  lineHeight: number;
  letterSpacing: number;
  uppercase?: boolean;
  /** Omitted means top. */
  verticalAlign?: "top" | "middle" | "bottom";
  /** True is the soft shadow. "edge" is the thin dark edge AI covers printed with before they could be edited. */
  shadow?: boolean | "edge";
  /** Line breaks kept from a cover made before the editor, which no box width gives. They hold for these words in this width and lettering only: see `keptCoverLines`. */
  keptLines?: { lines: string[]; fit: string };
  /*
   * Lettering effects, for authored covers only. What is saved may not all
   * print together: `getCoverTextPresentation` says what does.
   */
  /** Fills every printed line from the top of its capitals to its baseline. Wins over `color`. */
  gradient?: { from: string; to: string };
  /** Points, centred on the letter edge and drawn over the fill. */
  outline?: { color: string; width: number };
  /** Only the outline is drawn. Ignored without one. */
  hollow?: true;
  /** A hard-edged copy behind the letters, moved by millimetres. */
  offsetShadow?: { color: string; x: number; y: number };
  /** A band behind every printed line. Millimetres. */
  highlight?: { color: string; padding: number; radius: number };
};

export type CoverImageElement = CoverElementGeometry & {
  id: string;
  type: "image";
  assetId: string;
  fit: "contain" | "cover";
  focalPoint: { x: number; y: number };
  altText: string;
  /** Millimetres. */
  cornerRadius?: number;
};

export type CoverLogoElement = CoverElementGeometry & {
  id: string;
  type: "logo";
  /** Optional cover-local replacement; omitted means use the company logo. */
  assetId?: string;
  fit: "contain";
  focalPoint: { x: number; y: number };
  altText: string;
  /** Draw the file without its blank padding, as the standard cover does. */
  trim?: boolean;
};

export type CoverShapeKind = "rectangle" | "ellipse" | "triangle" | "line";

export type CoverShapeElement = CoverElementGeometry & {
  id: string;
  type: "shape";
  /** A triangle has its right angle bottom-left; a line runs through the vertical middle of its box. */
  shape: CoverShapeKind;
  fill: string | null;
  /** Wins over `fill`. */
  gradient?: CoverGradient;
  stroke: string | null;
  /** Points. */
  strokeWidth: number;
  /** Millimetres, rectangle only. */
  cornerRadius: number;
};

export type CoverElement = CoverTextElement | CoverImageElement | CoverLogoElement | CoverShapeElement;

export type CoverOverlay = {
  color: string;
  opacity: number;
  /** `full` is an even tint; `top` and `bottom` fade from that edge to nothing at 70% of the page. */
  from: "full" | "top" | "bottom";
};

/** The AI cover a cover was made from: a mark of how that looked, and its picture. */
export type CoverOrigin = { look: string; picture?: string };

export type CoverComposition = {
  schemaVersion: 1;
  sourceTemplateId: string;
  /** Prints exactly as saved. Missing on AI covers and older saves, which print as a projection. */
  authored?: true;
  /** An AI cover nobody has edited yet. Its brand still follows the company: logo when there is one, else name. */
  generated?: true;
  /** Only on generated covers. */
  brand?: CoverBrandNote;
  /** Only on AI covers the user has opened in the editor. See lib/kept-ai-covers.ts. */
  madeFrom?: CoverOrigin;
  /** The policy title the layers were last laid out for. Under another one the title may need another size. */
  titled?: string;
  /** False on covers made before the editor: their picture has always hidden the policy's page border in the PDF. */
  pageBorder?: false;
  background: {
    color: string;
    assetId?: string;
    fit: "contain" | "cover";
    focalPoint: { x: number; y: number };
    /** Painted over the colour, under the image. */
    gradient?: CoverGradient;
    /** Painted over the image, under the layers. */
    overlay?: CoverOverlay;
  };
  elements: CoverElement[];
};

export type CoverLibrarySource = "ai" | "manual";

export type CoverLibraryItem = {
  id: string;
  name: string;
  policyType?: PolicyType;
  composition: CoverComposition;
  previewAssetId: string | null;
  lockVersion: number;
  createdByUserId: number;
  createdAt: string;
  updatedAt: string;
  source: CoverLibrarySource;
  isActive?: boolean;
  canDelete?: boolean;
};

export interface RevisionEntry {
  revisionNo: string;
  date: string;
  description: string;
  /** Scheduled rows are kept in sync with the policy metadata dates. */
  source?: "scheduled" | "custom";
  /** Scheduled row index that a custom revision follows. */
  scheduleAnchor?: number;
  /** SOP manuals: who reviewed / approved this revision (printed only when any row has one). */
  reviewedBy?: string;
  approvedBy?: string;
}

export type ImportedPolicyBlock =
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; rows: string[][] };

export interface ImportedPolicySection {
  id: string;
  title: string;
  level: 1 | 2 | 3;
  kind: StandardSectionKind | "custom";
  blocks: ImportedPolicyBlock[];
  /** One entry (the picture's alt text, "" when it has none) for each picture inside the section. */
  imageAlts?: string[];
  /** SDG numbers read from the section's pictures, set by the server when it could read them. */
  sdgGoals?: number[];
}

/** Optional employee supplied details printed on the acknowledgement form. */
export interface EmployeeAcknowledgementDetails {
  employeeName: string;
  employeeId: string;
  department: string;
  date: string;
}

/** A DOCX reference used by AI generation. It is intentionally separate from Policy. */
export interface ImportedPolicyContext {
  fileName: string;
  policyType: PolicyType;
  title: string;
  text: string;
  sections: ImportedPolicySection[];
  importedAt: string;
}

export interface Policy {
  policyType: PolicyType;
  presentationTemplate?: PresentationTemplate;
  documentTemplate?: DocumentTemplateId;
  documentTheme?: DocumentThemeId;
  documentThemeOverrides?: DocumentThemeOverrides;
  templateBrandOverrides?: TemplateBrandOverrides;
  /** Logo is the default brand source; template keeps the selected template palette. */
  brandColorSource?: BrandColorSource;
  visualStyle?: VisualStyle;
  listFormatting?: PolicyListFormatting;
  sections?: PolicySection[];
  showTableOfContents?: boolean;
  showAcknowledgement?: boolean;
  employeeAcknowledgement?: EmployeeAcknowledgementDetails;
  showRevisionHistory?: boolean;
  sdgDisplay?: SdgDisplayMode;
  logoPosition?: LogoPosition;
  typography?: DocumentTypography;
  featureImage?: PolicyFeatureImage;
  coverComposition?: CoverComposition;
  /** The manually edited cover remains in coverComposition for compatibility. */
  aiCoverComposition?: CoverComposition;
  /** AI covers the user edited in this policy and then swapped for another one, newest first. */
  editedAICovers?: CoverComposition[];
  /** Picture asset ids of the AI covers made for this policy, newest first. */
  madeAICovers?: string[];
  activeCoverVariant?: "manual" | "ai";
  /** The user picked the cover, so an automatic AI cover must not replace it. */
  coverChosen?: true;
  company: Company;
  standards: string[];
  declaration: Declaration;
  definitions?: PolicyDefinitions;
  focusAreas: string[];
  /** Distinguishes the applied sector catalog from legacy and profile-default focus lists. */
  focusAreaSelection?: FocusAreaSelectionState;
  qualitative: Record<string, string[]>;
  quantitative: QuantitativeArea[];
  sdgs: number[];
  responsibilities: Responsibility[];
  monitoring: string;
  reviewMechanism: string;
  revisionHistory?: RevisionEntry[];
}

export interface StepDef {
  id: StepId;
  label: string;
  desc: string;
  icon: string;
}
