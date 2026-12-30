import { INDUSTRY_SUBSECTORS, LEGACY_INDUSTRY_SUBSECTORS, getPolicyProfile, getStartingFocusAreas } from "./constants";
import { getIndustryGroup, getSubsectorOptions } from "./company-classification";
import type { FocusAreaSelectionItem, Policy, PolicyType } from "./types";

export interface FixedFocusArea {
  id: string;
  label: string;
}

export interface FocusAreaCatalog {
  key: string;
  subSector: string;
  policyType: PolicyType;
  areas: FixedFocusArea[];
}

const LABOUR_HUMAN_RIGHTS = [
  "Employee Health & Safety",
  "Working Conditions",
  "Social Dialogue",
  "Career Management & Training",
  "Child Labor, Forced Labor & Human Trafficking",
  "Discrimination and Harassment",
] as const;

const POLICY_WIDE_SUBSECTOR_CATALOGS: Partial<Record<PolicyType, readonly string[]>> = {
  ethics: ["Corruption", "Conflict of interest", "Fraud", "Money laundering", "Responsible Information Management"],
  "sustainable-procurement": ["Supplier Environmental Practices", "Supplier Social Practices"],
};

const SUBSECTOR_CATALOG: Record<string, Partial<Record<PolicyType, readonly string[]>>> = {
  "Manufacture of other chemical products n.e.c.": {
    environmental: ["Energy consumption & GHGs", "Water", "Air Pollution", "Materials, Chemicals & Waste", "Product End-of-Life", "Customer Health & Safety"],
    "labour-human-rights": LABOUR_HUMAN_RIGHTS,
  },
  "Manufacture of basic chemicals, fertilizers and nitrogen compounds, plastics and synthetic rubber in primary forms": {
    environmental: ["Energy consumption & GHGs", "Water", "Air Pollution", "Materials, Chemicals & Waste", "Product Use", "Product End-of-Life", "Customer Health & Safety"],
    "labour-human-rights": LABOUR_HUMAN_RIGHTS,
  },
  "Manufacture of electronic components and boards": {
    environmental: ["Energy consumption & GHGs", "Water", "Materials, Chemicals & Waste", "Product Use", "Product End-of-Life", "Customer Health & Safety"],
    "labour-human-rights": LABOUR_HUMAN_RIGHTS,
  },
  "Manufacture of pesticides and other agrochemical products": {
    environmental: ["Energy consumption & GHGs", "Water", "Air Pollution", "Materials, Chemicals & Waste", "Product Use", "Product End-of-Life", "Customer Health & Safety"],
    "labour-human-rights": LABOUR_HUMAN_RIGHTS,
  },
  "Manufacture of basic pharmaceutical products and pharmaceutical preparations": {
    environmental: ["Energy consumption & GHGs", "Biodiversity", "Water", "Air Pollution", "Materials, Chemicals & Waste", "Product End-of-Life", "Customer Health & Safety"],
    "labour-human-rights": LABOUR_HUMAN_RIGHTS,
  },
  "Manufacture of soap and detergents, cleaning and polishing preparations, perfumes and toilet preparations": {
    environmental: ["Energy consumption & GHGs", "Biodiversity", "Water", "Air Pollution", "Materials, Chemicals & Waste", "Product End-of-Life", "Customer Health & Safety"],
    "labour-human-rights": LABOUR_HUMAN_RIGHTS,
  },
  "Manufacture of electric motors, generators, transformers and electricity distribution and control ap": {
    environmental: ["Energy consumption & GHGs", "Water", "Materials, Chemicals & Waste", "Product Use", "Product End-of-Life", "Customer Health & Safety"],
    "labour-human-rights": LABOUR_HUMAN_RIGHTS,
  },
  "Manufacture of other textiles": {
    environmental: ["Energy consumption & GHGs", "Water", "Air Pollution", "Materials, Chemicals & Waste", "Product Use", "Product End-of-Life", "Customer Health & Safety"],
    "labour-human-rights": LABOUR_HUMAN_RIGHTS,
  },
  "Manufacture of wearing apparel": {
    environmental: ["Energy consumption & GHGs", "Water", "Materials, Chemicals & Waste", "Product Use", "Product End-of-Life", "Customer Health & Safety"],
    "labour-human-rights": LABOUR_HUMAN_RIGHTS,
  },
  "Manufacture of other electrical equipment": {
    environmental: ["Energy consumption & GHGs", "Water", "Air Pollution", "Materials, Chemicals & Waste", "Product Use", "Product End-of-Life", "Customer Health & Safety"],
    "labour-human-rights": LABOUR_HUMAN_RIGHTS,
  },
  "Manufacture of general-purpose machinery": {
    // The workbook labels this theme "Environment"; it maps to Environmental Policy.
    environmental: ["Energy consumption & GHGs", "Water", "Air Pollution", "Materials, Chemicals & Waste", "Product Use", "Product End-of-Life"],
    "labour-human-rights": LABOUR_HUMAN_RIGHTS,
  },
};

const SUBSECTOR_ALIASES: Record<string, string> = {
  "Manufacture of basic chemicals, fertilizers and plastics": "Manufacture of basic chemicals, fertilizers and nitrogen compounds, plastics and synthetic rubber in primary forms",
  "Manufacture of basic pharmaceutical products and preparations": "Manufacture of basic pharmaceutical products and pharmaceutical preparations",
  "Manufacture of electric motors, generators and transformers": "Manufacture of electric motors, generators, transformers and electricity distribution and control ap",
  "Manufacture of electric motors, generators, transformers and electricity distribution and control apparatus": "Manufacture of electric motors, generators, transformers and electricity distribution and control ap",
};

const SUBSECTORS_BY_INDUSTRY: Record<string, string[]> = {
  "Manufacturing Heavy": [
    "Manufacture of basic chemicals, fertilizers and nitrogen compounds, plastics and synthetic rubber in primary forms",
    "Manufacture of pesticides and other agrochemical products",
    "Manufacture of basic pharmaceutical products and pharmaceutical preparations",
    "Manufacture of soap and detergents, cleaning and polishing preparations, perfumes and toilet preparations",
  ],
  "Manufacturing Advanced": [
    "Manufacture of electric motors, generators, transformers and electricity distribution and control ap",
    "Manufacture of general-purpose machinery",
  ],
};

export function normalizeSubSector(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en");
}

const CANONICAL_SUBSECTORS = new Map<string, string>();
for (const subSector of Object.keys(SUBSECTOR_CATALOG)) {
  CANONICAL_SUBSECTORS.set(normalizeSubSector(subSector), subSector);
}
for (const subSector of [
  ...Object.values(INDUSTRY_SUBSECTORS).flat(),
  ...Object.values(LEGACY_INDUSTRY_SUBSECTORS).flat(),
  ...Object.values(SUBSECTORS_BY_INDUSTRY).flat(),
]) {
  const normalized = normalizeSubSector(subSector);
  if (!CANONICAL_SUBSECTORS.has(normalized)) CANONICAL_SUBSECTORS.set(normalized, subSector);
}
for (const [alias, canonical] of Object.entries(SUBSECTOR_ALIASES)) {
  CANONICAL_SUBSECTORS.set(normalizeSubSector(alias), canonical);
}

function slug(value: string): string {
  return normalizeSubSector(value).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function makeCatalog(subSector: string, policyType: PolicyType, labels: readonly string[], catalogKey?: string): FocusAreaCatalog {
  const key = catalogKey ?? `${slug(subSector)}::${policyType}`;
  return {
    key,
    subSector,
    policyType,
    areas: labels.map((label) => ({ id: `${key}::${slug(label)}`, label })),
  };
}

const CATALOGS_BY_KEY = new Map<string, FocusAreaCatalog>();
for (const [policyType, labels] of Object.entries(POLICY_WIDE_SUBSECTOR_CATALOGS) as [PolicyType, readonly string[]][]) {
  const catalog = makeCatalog("All sub-sectors", policyType, labels, `all-subsectors::${policyType}`);
  CATALOGS_BY_KEY.set(catalog.key, catalog);
}
for (const [subSector, themes] of Object.entries(SUBSECTOR_CATALOG)) {
  const completeThemes = { ...POLICY_WIDE_SUBSECTOR_CATALOGS, ...themes };
  for (const [policyType, labels] of Object.entries(completeThemes) as [PolicyType, readonly string[]][]) {
    const catalog = makeCatalog(subSector, policyType, labels);
    CATALOGS_BY_KEY.set(catalog.key, catalog);
  }
}
for (const subSector of new Set(CANONICAL_SUBSECTORS.values())) {
  for (const [policyType, labels] of Object.entries(POLICY_WIDE_SUBSECTOR_CATALOGS) as [PolicyType, readonly string[]][]) {
    const catalog = makeCatalog(subSector, policyType, labels);
    CATALOGS_BY_KEY.set(catalog.key, catalog);
  }
}

export function getFocusAreaCatalog(subSector: string | undefined, policyType: PolicyType): FocusAreaCatalog | null {
  if (!subSector?.trim()) return null;
  const canonical = CANONICAL_SUBSECTORS.get(normalizeSubSector(subSector));
  if (!canonical) {
    const sharedLabels = POLICY_WIDE_SUBSECTOR_CATALOGS[policyType];
    return sharedLabels?.length
      ? makeCatalog(subSector.trim(), policyType, sharedLabels, `all-subsectors::${policyType}`)
      : null;
  }
  const labels = SUBSECTOR_CATALOG[canonical]?.[policyType] ?? POLICY_WIDE_SUBSECTOR_CATALOGS[policyType];
  return labels?.length ? makeCatalog(canonical, policyType, labels) : null;
}

export function getFocusAreaCatalogByKey(key: string): FocusAreaCatalog | null {
  return CATALOGS_BY_KEY.get(key) || null;
}

/** Prefer the new industry/class, then its group, with the legacy subsector fallback. */
export function getCompanyFocusAreaCatalog(company: Policy["company"], policyType: PolicyType): FocusAreaCatalog | null {
  const labels = [company.industryDetail, getIndustryGroup(company), company.subCategory];
  // Shared policy-wide catalogs must not hide a more specific group match.
  for (const label of labels) {
    if (!label?.trim()) continue;
    const canonical = CANONICAL_SUBSECTORS.get(normalizeSubSector(label));
    if (canonical && SUBSECTOR_CATALOG[canonical]?.[policyType]) return getFocusAreaCatalog(canonical, policyType);
  }
  return getFocusAreaCatalog(labels.find((label) => label?.trim()), policyType);
}

export function getIndustrySubsectorOptions(industry: string): string[] {
  const options = [...getSubsectorOptions(industry), ...(LEGACY_INDUSTRY_SUBSECTORS[industry] || []), ...(SUBSECTORS_BY_INDUSTRY[industry] || [])];
  const seen = new Set<string>();
  return options.filter((option) => {
    const normalized = normalizeSubSector(option);
    if (seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
}

export function sameFocusAreaList(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((area, index) => area === right[index]);
}

function uniqueLabels(labels: string[]): string[] {
  const seen = new Set<string>();
  return labels.map((label) => label.trim()).filter((label) => {
    const normalized = normalizeSubSector(label);
    if (!normalized || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
}

export function withFocusAreaCatalogSelection(
  catalog: FocusAreaCatalog,
  selectedIds: string[],
  manualAreas: string[],
  focusAreaItems?: FocusAreaSelectionItem[],
  fixedAreaLabelOverrides?: Record<string, string>,
): Pick<Policy, "focusAreas" | "focusAreaSelection"> {
  const selected = new Set(selectedIds.filter((id) => catalog.areas.some((area) => area.id === id)));
  const seenManual = new Set<string>();
  const remainingItems: FocusAreaSelectionItem[] = [];
  const sourceItems = focusAreaItems ?? uniqueLabels(manualAreas).map((label, index) => ({
    id: `manual-${index}`,
    label,
    selected: true,
  }));
  for (const item of sourceItems) {
    const normalized = normalizeSubSector(item.label);
    const sameFixed = normalized
      ? catalog.areas.find((area) => normalizeSubSector(area.label) === normalized)
      : undefined;
    if (sameFixed) {
      if (item.selected) selected.add(sameFixed.id);
      continue;
    }
    if (normalized && seenManual.has(normalized)) continue;
    if (normalized) seenManual.add(normalized);
    remainingItems.push(item);
  }
  const selectedFixedAreas = catalog.areas.filter((area) => selected.has(area.id));
  const remainingManual = uniqueLabels(remainingItems.filter((item) => item.selected).map((item) => item.label));
  const validLabelOverrides = Object.fromEntries(
    Object.entries(fixedAreaLabelOverrides ?? {}).filter(([id, label]) =>
      catalog.areas.some((area) => area.id === id) && Boolean(label.trim())
    ),
  );
  return {
    focusAreas: uniqueLabels([
      ...selectedFixedAreas.map((area) => validLabelOverrides[area.id] ?? area.label),
      ...remainingManual,
    ]),
    focusAreaSelection: {
      mode: "catalog",
      catalogKey: catalog.key,
      selectedFixedAreaIds: selectedFixedAreas.map((area) => area.id),
      manualAreas: remainingManual,
      focusAreaItems: remainingItems,
      ...(Object.keys(validLabelOverrides).length > 0 ? { fixedAreaLabelOverrides: validLabelOverrides } : {}),
    },
  };
}

export function initializeFocusAreaCatalogFromDefaults(policy: Policy): Policy {
  if (policy.focusAreaSelection?.mode !== "profile-default") return policy;
  const profile = getPolicyProfile(policy.policyType);
  const topics = profile.additionalTopics ?? [];
  // Saved drafts hold the list from before the extra topics existed; new policies hold the list with them.
  const isOldDefault = sameFocusAreaList(policy.focusAreas, profile.focusAreas);
  const isNewDefault = topics.length > 0 && sameFocusAreaList(policy.focusAreas, getStartingFocusAreas(profile));
  const hasAuthoredAreaContent = Object.values(policy.qualitative).some((items) => items.some((item) => item.trim()))
    || policy.quantitative.some((area) => area.targets.some((target) => target.target.trim()));
  if (!(isOldDefault || isNewDefault) || hasAuthoredAreaContent) {
    return { ...policy, focusAreaSelection: { mode: "custom" } };
  }
  const catalog = getCompanyFocusAreaCatalog(policy.company, policy.policyType);
  if (!catalog) return policy;
  return {
    ...policy,
    // The extra topics are not catalog areas, so they carry over as selected, editable areas.
    ...withFocusAreaCatalogSelection(catalog, catalog.areas.map((area) => area.id), isNewDefault ? topics : []),
  };
}

/** The label with case, spacing and apostrophe style ignored: how topic names are matched. */
export function focusTopicKey(label: string): string {
  return normalizeSubSector(label).replace(/[\u2018\u2019\u02bc`\u00b4]/g, "'");
}

/** The policy type's extra topics that none of the given areas (selected or not) already carries. */
export function missingAdditionalTopics(policyType: PolicyType, areaLabels: readonly string[]): string[] {
  const present = new Set(areaLabels.map(focusTopicKey));
  return (getPolicyProfile(policyType).additionalTopics ?? []).filter((topic) => !present.has(focusTopicKey(topic)));
}

/** Whether the catalog the policy would show is the one it has applied. */
export function isFocusCatalogApplied(policy: Policy): boolean {
  const catalog = policyFocusAreaCatalog(policy);
  const selection = policy.focusAreaSelection;
  const applied = selection?.mode === "catalog" ? getFocusAreaCatalogByKey(selection.catalogKey) : null;
  return Boolean(catalog && applied?.key === catalog.key);
}

/** The editable (non-catalog) areas, as the focus step lists them. */
export function editableFocusAreaItems(policy: Policy, catalogIsApplied: boolean): FocusAreaSelectionItem[] {
  const selection = policy.focusAreaSelection;
  if (selection?.mode === "custom" && selection.focusAreaItems) return selection.focusAreaItems;
  if (selection?.mode === "catalog" && catalogIsApplied) {
    return selection.focusAreaItems ?? selection.manualAreas.map((label, index) => ({
      id: `manual-${index}`,
      label,
      selected: true,
    }));
  }
  return policy.focusAreas.map((label, index) => ({ id: `profile-${index}`, label, selected: true }));
}

export function withEditableFocusAreaItems(policy: Policy, items: FocusAreaSelectionItem[]): Pick<Policy, "focusAreas" | "focusAreaSelection"> {
  if (policy.focusAreaSelection?.mode === "catalog") {
    const catalog = getFocusAreaCatalogByKey(policy.focusAreaSelection.catalogKey);
    if (catalog) {
      return withFocusAreaCatalogSelection(
        catalog,
        policy.focusAreaSelection.selectedFixedAreaIds,
        items.filter((item) => item.selected).map((item) => item.label),
        items,
        policy.focusAreaSelection.fixedAreaLabelOverrides,
      );
    }
  }
  return {
    focusAreas: items.filter((item) => item.selected).map((item) => item.label.trim()).filter(Boolean),
    focusAreaSelection: { mode: "custom" as const, focusAreaItems: items },
  };
}

export function newFocusAreaItem(label: string): FocusAreaSelectionItem {
  return {
    id: `focus-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    label,
    selected: true,
  };
}

/**
 * Moves an area's objectives and targets to its new label. Objectives are looked up by exact label, so
 * a change of case alone ("water" to "Water") has to move them too, or they would drop out of the document.
 * Stored labels are trimmed, so the content is too: a space typed at the end must not detach it.
 */
export function renameAreaContent(policy: Policy, previousLabel: string, nextValue: string): Partial<Policy> {
  const previousKey = normalizeSubSector(previousLabel);
  const nextLabel = nextValue.trim();
  if (!previousKey || previousLabel.trim() === nextLabel) return {};

  const matchingQualitativeKeys = Object.keys(policy.qualitative).filter((area) => normalizeSubSector(area) === previousKey);
  let qualitative = policy.qualitative;
  if (matchingQualitativeKeys.length > 0) {
    qualitative = { ...policy.qualitative };
    const movedObjectives = matchingQualitativeKeys.flatMap((area) => qualitative[area] || []);
    for (const area of matchingQualitativeKeys) delete qualitative[area];
    qualitative[nextLabel] = [...(qualitative[nextLabel] || []), ...movedObjectives];
  }

  const moves = (area: Policy["quantitative"][number]) => normalizeSubSector(area.area) === previousKey;
  let quantitative = policy.quantitative;
  if (quantitative.some(moves)) {
    // An area that was removed earlier may have left targets under the new name. Two entries of one name would hide one of them.
    const left = quantitative.filter((area) => !moves(area) && area.area === nextLabel).flatMap((area) => area.targets);
    const first = quantitative.findIndex(moves);
    quantitative = quantitative
      .map((area, index) => moves(area) ? { ...area, area: nextLabel, ...(index === first && left.length > 0 ? { targets: [...left, ...area.targets] } : {}) } : area)
      .filter((area, index) => moves(policy.quantitative[index]) || area.area !== nextLabel);
  }
  return {
    ...(matchingQualitativeKeys.length > 0 ? { qualitative } : {}),
    ...(quantitative !== policy.quantitative ? { quantitative } : {}),
  };
}

/**
 * A spell-checked area name. The checker may add a full stop or break a name over lines; neither belongs
 * in a label, and a name it left alone comes back exactly as it was typed.
 */
export function cleanCorrectedLabel(original: string, corrected: string): string {
  const source = original.trim();
  let label = corrected.replace(/\s+/g, " ").trim();
  if (!/[.。]$/.test(source)) label = label.replace(/[.。]+$/, "").trim();
  return !label || label === source ? original : label;
}

export interface FocusAreaSpellingResult {
  patch: Partial<Policy>;
  /** Areas renamed. */
  changed: number;
  /** Corrections left out because the area was edited meanwhile or the new name is already an area. */
  skipped: number;
}

/**
 * Renames editable areas in the policy as it is now, all in one patch: after a spelling check or a hand edit.
 * `checked` holds the names the new ones were made from, and `corrected` the new names in the same order.
 */
export function applyFocusAreaSpelling(
  policy: Policy,
  checked: readonly { id: string; label: string }[],
  corrected: readonly string[],
): FocusAreaSpellingResult {
  const catalogIsApplied = isFocusCatalogApplied(policy);
  const items = editableFocusAreaItems(policy, catalogIsApplied);
  const catalog = catalogIsApplied ? policyFocusAreaCatalog(policy) : null;
  const overrides = policy.focusAreaSelection?.mode === "catalog" ? policy.focusAreaSelection.fixedAreaLabelOverrides ?? {} : {};
  // A name that a fixed area already has would be merged into it, so it counts as taken.
  const fixedKeys = (catalog?.areas ?? []).flatMap((area) => [area.label, overrides[area.id]]).filter((label): label is string => Boolean(label)).map(normalizeSubSector);

  const labels = new Map(items.map((item) => [item.id, item.label]));
  let working = policy;
  let accumulated: Partial<Policy> = {};
  let changed = 0;
  let skipped = 0;
  checked.forEach((entry, index) => {
    const next = (corrected[index] ?? "").trim();
    const current = labels.get(entry.id);
    if (!next || next === entry.label || next === current) return;
    if (current !== entry.label) { skipped += 1; return; }
    const nextKey = normalizeSubSector(next);
    const taken = fixedKeys.includes(nextKey)
      || [...labels].some(([id, label]) => id !== entry.id && normalizeSubSector(label) === nextKey);
    if (taken) { skipped += 1; return; }
    const patch = renameAreaContent(working, entry.label, next);
    working = { ...working, ...patch };
    accumulated = { ...accumulated, ...patch };
    labels.set(entry.id, next);
    changed += 1;
  });
  if (changed === 0) return { patch: {}, changed, skipped };

  const nextItems = items.map((item) => {
    const label = labels.get(item.id)!;
    // The id stays, also for a default: a new one would rebuild the row and drop the cursor.
    return label === item.label ? item : { ...item, label };
  });
  return { patch: { ...withEditableFocusAreaItems(policy, nextItems), ...accumulated }, changed, skipped };
}

export function getInactiveFixedFocusAreaLabels(policy: Policy): Set<string> {
  const selection = policy.focusAreaSelection;
  if (selection?.mode !== "catalog") return new Set();
  const catalog = getFocusAreaCatalogByKey(selection.catalogKey);
  if (!catalog) return new Set();
  const selected = new Set(selection.selectedFixedAreaIds);
  const inactive = new Set<string>();
  for (const area of catalog.areas) {
    if (selected.has(area.id)) continue;
    inactive.add(normalizeSubSector(area.label));
    const override = selection.fixedAreaLabelOverrides?.[area.id];
    if (override) inactive.add(normalizeSubSector(override));
  }
  return inactive;
}

export function visibleQuantitativeAreas(policy: Policy): Policy["quantitative"] {
  const inactive = getInactiveFixedFocusAreaLabels(policy);
  return inactive.size
    ? policy.quantitative.filter((area) => !inactive.has(normalizeSubSector(area.area)))
    : policy.quantitative;
}

// Write lists qualitative objectives in focus-area order, so the document does
// too. The record's own key order only reflects when each area first received
// an objective. Areas that are no longer focus areas follow in that order.
// A row added in Write but not filled in yet is not an objective, so it is left out.
export function visibleQualitativeEntries(policy: Policy): [string, string[]][] {
  const inactive = getInactiveFixedFocusAreaLabels(policy);
  const rank = new Map(policy.focusAreas.map((area, index) => [area, index]));
  return Object.entries(policy.qualitative)
    .filter(([area]) => !inactive.has(normalizeSubSector(area)))
    .map(([area, objectives]): [string, string[]] => [area, objectives.filter((objective) => objective.trim())])
    .sort(([left], [right]) => (rank.get(left) ?? rank.size) - (rank.get(right) ?? rank.size));
}

export function policyFocusAreaCatalog(policy: Policy): FocusAreaCatalog | null {
  if (policy.focusAreaSelection?.mode === "catalog") {
    const catalog = getFocusAreaCatalogByKey(policy.focusAreaSelection.catalogKey);
    if (catalog?.key === `all-subsectors::${policy.policyType}`) {
      return { ...catalog, subSector: policy.company.industryDetail || policy.company.subCategory || catalog.subSector };
    }
    return catalog;
  }
  return getCompanyFocusAreaCatalog(policy.company, policy.policyType);
}
