import assert from "node:assert/strict";
import test from "node:test";
import { getPolicyProfile, INDUSTRY_SUBSECTORS } from "./constants";
import {
  applyFocusAreaSpelling,
  cleanCorrectedLabel,
  getFocusAreaCatalog,
  getFocusAreaCatalogByKey,
  getInactiveFixedFocusAreaLabels,
  getIndustrySubsectorOptions,
  initializeFocusAreaCatalogFromDefaults,
  missingAdditionalTopics,
  normalizeSubSector,
  renameAreaContent,
  visibleQualitativeEntries,
  visibleQuantitativeAreas,
  withFocusAreaCatalogSelection,
} from "./focus-area-catalog";
import { initialPolicy } from "./store";
import { buildDocumentRenderModel } from "./document-render-model";

const sourceSubSectors = [
  "Manufacture of other chemical products n.e.c.",
  "Manufacture of basic chemicals, fertilizers and nitrogen compounds, plastics and synthetic rubber in primary forms",
  "Manufacture of electronic components and boards",
  "Manufacture of pesticides and other agrochemical products",
  "Manufacture of basic pharmaceutical products and pharmaceutical preparations",
  "Manufacture of soap and detergents, cleaning and polishing preparations, perfumes and toilet preparations",
  "Manufacture of electric motors, generators, transformers and electricity distribution and control ap",
  "Manufacture of other textiles",
  "Manufacture of wearing apparel",
  "Manufacture of other electrical equipment",
  "Manufacture of general-purpose machinery",
];

test("all workbook sub-sectors resolve environmental and labour catalogs", () => {
  for (const subSector of sourceSubSectors) {
    assert.ok(getFocusAreaCatalog(subSector, "environmental"), `${subSector} environmental`);
    assert.ok(getFocusAreaCatalog(subSector, "labour-human-rights"), `${subSector} labour`);
  }
});

test("ethics and procurement use the same fixed areas for every selectable sub-sector", () => {
  const ethicsAreas = ["Corruption", "Conflict of interest", "Fraud", "Money laundering", "Responsible Information Management"];
  const procurementAreas = ["Supplier Environmental Practices", "Supplier Social Practices"];
  const selectableSubSectors = new Set([
    ...sourceSubSectors,
    ...Object.values(INDUSTRY_SUBSECTORS).flat(),
    "User-defined sub-sector",
  ]);

  for (const subSector of selectableSubSectors) {
    assert.deepEqual(getFocusAreaCatalog(subSector, "ethics")?.areas.map((area) => area.label), ethicsAreas, `${subSector} ethics`);
    assert.deepEqual(getFocusAreaCatalog(subSector, "sustainable-procurement")?.areas.map((area) => area.label), procurementAreas, `${subSector} procurement`);
  }

  const chemicals = sourceSubSectors[0];
  assert.equal(getFocusAreaCatalog(chemicals, "living-wage"), null);
  assert.equal(getFocusAreaCatalog(sourceSubSectors[10], "environmental")?.areas.length, 6);
});

test("current shortened sub-sector choices resolve to workbook catalog keys", () => {
  assert.equal(
    getFocusAreaCatalog("Manufacture of basic chemicals, fertilizers and plastics", "environmental")?.subSector,
    sourceSubSectors[1],
  );
  assert.equal(
    getFocusAreaCatalog("Manufacture of basic pharmaceutical products and preparations", "environmental")?.subSector,
    sourceSubSectors[4],
  );
  assert.equal(
    getFocusAreaCatalog("Manufacture of electric motors, generators and transformers", "environmental")?.subSector,
    sourceSubSectors[6],
  );
  assert.ok(getIndustrySubsectorOptions("Manufacturing Heavy").includes(sourceSubSectors[3]));
  assert.ok(getIndustrySubsectorOptions("Manufacturing Advanced").includes(sourceSubSectors[10]));
});

test("a fresh policy adopts fixed areas only while its default focus list is untouched", () => {
  const policy = initialPolicy("environmental");
  policy.company.subCategory = sourceSubSectors[0];
  const initialized = initializeFocusAreaCatalogFromDefaults(policy);
  const catalog = getFocusAreaCatalog(sourceSubSectors[0], "environmental")!;

  assert.deepEqual(initialized.focusAreas, catalog.areas.map((area) => area.label));
  assert.equal(initialized.focusAreaSelection?.mode, "catalog");
  assert.deepEqual(
    initialized.focusAreaSelection?.mode === "catalog" ? initialized.focusAreaSelection.selectedFixedAreaIds : [],
    catalog.areas.map((area) => area.id),
  );

  const editedDefault = initialPolicy("environmental");
  editedDefault.company.subCategory = sourceSubSectors[0];
  editedDefault.focusAreas[0] = "User-authored area";
  const preserved = initializeFocusAreaCatalogFromDefaults(editedDefault);
  assert.deepEqual(preserved.focusAreas, editedDefault.focusAreas);
  assert.equal(preserved.focusAreaSelection?.mode, "custom");
});

test("legacy and already-configured drafts are preserved when their sub-sector changes", () => {
  const legacy = initialPolicy("environmental");
  legacy.company.subCategory = sourceSubSectors[0];
  delete legacy.focusAreaSelection;
  assert.equal(initializeFocusAreaCatalogFromDefaults(legacy), legacy);

  const matched = initializeFocusAreaCatalogFromDefaults({
    ...initialPolicy("environmental"),
    company: { ...initialPolicy("environmental").company, subCategory: sourceSubSectors[0] },
  });
  const changed = {
    ...matched,
    company: { ...matched.company, subCategory: sourceSubSectors[1] },
  };
  assert.equal(initializeFocusAreaCatalogFromDefaults(changed), changed);
});

test("fixed selection stays label-locked and excluded items stay out of dependent content", () => {
  const catalog = getFocusAreaCatalog(sourceSubSectors[0], "environmental")!;
  const policy = initialPolicy("environmental");
  const first = catalog.areas[0];
  const configured = {
    ...policy,
    ...withFocusAreaCatalogSelection(catalog, [first.id, "invalid-fixed-id"], ["Custom scope"]),
    qualitative: {
      [first.label]: ["Visible objective"],
      [catalog.areas[1].label]: ["Hidden objective"],
    },
    quantitative: [
      { area: first.label, targets: [{ target: "Visible target", baseline: "", deadline: "" }] },
      { area: catalog.areas[1].label, targets: [{ target: "Hidden target", baseline: "", deadline: "" }] },
      { area: "Independent quantitative topic", targets: [{ target: "Visible custom target", baseline: "", deadline: "" }] },
    ],
  };

  assert.deepEqual(configured.focusAreas, [first.label, "Custom scope"]);
  assert.deepEqual(getFocusAreaCatalogByKey(catalog.key)?.areas[0].label, first.label);
  assert.deepEqual(
    getInactiveFixedFocusAreaLabels(configured),
    new Set(catalog.areas.slice(1).map((area) => area.label.toLocaleLowerCase("en"))),
  );
  assert.deepEqual(visibleQualitativeEntries(configured).map(([area]) => area), [first.label]);
  assert.deepEqual(visibleQuantitativeAreas(configured).map((area) => area.area), [first.label, "Independent quantitative topic"]);

  const renderedSections = buildDocumentRenderModel(configured).sections;
  const focusSection = renderedSections.find((section) => section.kind === "focus");
  const qualitativeSection = renderedSections.find((section) => section.kind === "qualitative");
  const quantitativeSection = renderedSections.find((section) => section.kind === "quantitative");
  assert.deepEqual(focusSection?.content.type === "focus" ? focusSection.content.areas : [], [first.label, "Custom scope"]);
  assert.deepEqual(qualitativeSection?.content.type === "qualitative" ? qualitativeSection.content.groups.map((group) => group.area) : [], [first.label]);
  assert.deepEqual(quantitativeSection?.content.type === "quantitative" ? quantitativeSection.content.areas.map((area) => area.area) : [], [first.label, "Independent quantitative topic"]);
});

test("missing workbook themes keep the existing policy profile defaults", () => {
  const type = "living-wage";
  const policy = initialPolicy(type);
  policy.company.subCategory = sourceSubSectors[0];
  const result = initializeFocusAreaCatalogFromDefaults(policy);
  assert.deepEqual(result.focusAreas, getPolicyProfile(type).focusAreas);
  assert.equal(result.focusAreaSelection?.mode, "profile-default");
});

test("qualitative objectives follow focus-area order, not the order they were first added", () => {
  const policy = initialPolicy("environmental");
  policy.focusAreaSelection = undefined;
  policy.focusAreas = ["Energy", "Water", "Waste"];
  policy.qualitative = { Water: ["Reuse water."], Legacy: ["Kept from an earlier focus area."], Energy: ["Use less energy."] };
  assert.deepEqual(visibleQualitativeEntries(policy).map(([area]) => area), ["Energy", "Water", "Legacy"]);
  const section = buildDocumentRenderModel(policy).sections.find((entry) => entry.content.type === "qualitative");
  assert.deepEqual(section?.content.type === "qualitative" && section.content.groups.map((group) => group.area), ["Energy", "Water", "Legacy"]);
});

test("new policies start with the policy type's additional topics as selected, editable areas", () => {
  const ethics = initialPolicy("ethics");
  assert.deepEqual(ethics.focusAreas.slice(-2), ["Do's and Don'ts", "Policy Violation"]);
  assert.deepEqual(initialPolicy("sustainable-procurement").focusAreas.slice(-1), ["General Targets"]);
  assert.deepEqual(initialPolicy("environmental").focusAreas, getPolicyProfile("environmental").focusAreas);

  ethics.company.subCategory = sourceSubSectors[0];
  const initialized = initializeFocusAreaCatalogFromDefaults(ethics);
  const catalog = getFocusAreaCatalog(sourceSubSectors[0], "ethics")!;
  assert.equal(initialized.focusAreaSelection?.mode, "catalog");
  assert.deepEqual(initialized.focusAreas, [...catalog.areas.map((area) => area.label), "Do's and Don'ts", "Policy Violation"]);
  const items = initialized.focusAreaSelection?.mode === "catalog" ? initialized.focusAreaSelection.focusAreaItems ?? [] : [];
  assert.deepEqual(items.map((item) => [item.label, item.selected]), [["Do's and Don'ts", true], ["Policy Violation", true]]);
});

test("a saved draft with the earlier default list still initialises the catalog, without the new topics", () => {
  const saved = initialPolicy("sustainable-procurement");
  saved.focusAreas = [...getPolicyProfile("sustainable-procurement").focusAreas];
  saved.company.subCategory = sourceSubSectors[0];
  const initialized = initializeFocusAreaCatalogFromDefaults(saved);
  const catalog = getFocusAreaCatalog(sourceSubSectors[0], "sustainable-procurement")!;
  assert.equal(initialized.focusAreaSelection?.mode, "catalog");
  assert.deepEqual(initialized.focusAreas, catalog.areas.map((area) => area.label));
  assert.deepEqual(missingAdditionalTopics("sustainable-procurement", initialized.focusAreas), ["General Targets"]);
});

test("additional topics stay out of the catalogs, so a hand-typed topic of the same name is never hidden", () => {
  for (const type of ["ethics", "sustainable-procurement"] as const) {
    const catalog = getFocusAreaCatalog(sourceSubSectors[0], type)!;
    for (const topic of getPolicyProfile(type).additionalTopics ?? []) {
      assert.ok(!catalog.areas.some((area) => normalizeSubSector(area.label) === normalizeSubSector(topic)));
    }
  }
  const policy = initializeFocusAreaCatalogFromDefaults({ ...initialPolicy("sustainable-procurement"), company: { ...initialPolicy("sustainable-procurement").company, subCategory: sourceSubSectors[0] } });
  policy.qualitative["General Targets"] = ["We set programme-wide supplier targets."];
  assert.equal(getInactiveFixedFocusAreaLabels(policy).has("general targets"), false);
  assert.equal(visibleQualitativeEntries(policy).length, 1);
});

test("missing additional topics ignore case, spacing and apostrophe style, and count unselected areas", () => {
  assert.deepEqual(missingAdditionalTopics("ethics", ["Corruption"]), ["Do's and Don'ts", "Policy Violation"]);
  assert.deepEqual(missingAdditionalTopics("ethics", ["do’s  and don’ts", "POLICY VIOLATION"]), []);
  assert.deepEqual(missingAdditionalTopics("environmental", []), []);
});

function draftWith(labels: string[]) {
  const policy = initialPolicy("environmental");
  policy.focusAreas = [...labels];
  policy.focusAreaSelection = { mode: "custom", focusAreaItems: labels.map((label, index) => ({ id: `item-${index}`, label, selected: true })) };
  return policy;
}

test("a case-only spelling fix moves the objectives and targets with the area", () => {
  const policy = draftWith(["water", "Energy"]);
  policy.qualitative = { water: ["Cut water use."], Energy: ["Cut energy use."] };
  policy.quantitative = [{ area: "water", targets: [{ target: "Cut water 10%.", baseline: "", deadline: "", reportingFrequency: "Annually" }] }];
  const { patch, changed } = applyFocusAreaSpelling(policy, [{ id: "item-0", label: "water" }], ["Water"]);
  assert.equal(changed, 1);
  assert.deepEqual(patch.focusAreas, ["Water", "Energy"]);
  assert.deepEqual(patch.qualitative, { Energy: ["Cut energy use."], Water: ["Cut water use."] });
  assert.equal(patch.quantitative?.[0].area, "Water");
  const applied = { ...policy, ...patch };
  assert.deepEqual(visibleQualitativeEntries(applied).map(([area]) => area), ["Water", "Energy"]);
});

test("a spelling check applies every rename in one patch and keeps edits made while it ran", () => {
  const policy = draftWith(["Enviroment", "Wastee", "Energy"]);
  policy.qualitative = { Enviroment: ["A."], Wastee: ["B."], Energy: ["C."] };
  const checked = [{ id: "item-0", label: "Enviroment" }, { id: "item-1", label: "Wastee" }, { id: "item-2", label: "Energy" }];
  const all = applyFocusAreaSpelling(policy, checked, ["Environment", "Waste", "Energy"]);
  assert.equal(all.changed, 2);
  assert.deepEqual(all.patch.focusAreas, ["Environment", "Waste", "Energy"]);
  assert.deepEqual(Object.keys(all.patch.qualitative ?? {}).sort(), ["Energy", "Environment", "Waste"]);

  const edited = structuredClone(policy);
  edited.focusAreaSelection = { mode: "custom", focusAreaItems: [
    { id: "item-0", label: "Environmental", selected: true },
    { id: "item-1", label: "Wastee", selected: true },
    { id: "item-2", label: "Energy", selected: true },
  ] };
  edited.focusAreas = ["Environmental", "Wastee", "Energy"];
  const partial = applyFocusAreaSpelling(edited, checked, ["Environment", "Waste", "Energy"]);
  assert.deepEqual([partial.changed, partial.skipped], [1, 1]);
  assert.deepEqual(partial.patch.focusAreas, ["Environmental", "Waste", "Energy"]);
});

test("a spelling fix that would duplicate another area is skipped", () => {
  const policy = draftWith(["Waste", "Wastee"]);
  const result = applyFocusAreaSpelling(policy, [{ id: "item-1", label: "Wastee" }], ["waste"]);
  assert.deepEqual([result.changed, result.skipped], [0, 1]);
  assert.deepEqual(result.patch, {});
});

test("a corrected label drops a full stop the checker added and line breaks, and an unchanged one comes back as typed", () => {
  assert.equal(cleanCorrectedLabel("water use", "Water use."), "Water use");
  assert.equal(cleanCorrectedLabel("Water use.", "Water use."), "Water use.");
  assert.equal(cleanCorrectedLabel("Wastee  & Recycling", "Waste &\nRecycling"), "Waste & Recycling");
  assert.equal(cleanCorrectedLabel(" Energy ", "Energy"), " Energy ");
  assert.equal(cleanCorrectedLabel("Energy", ""), "Energy");
});

test("a renamed area keeps its row, and joins what a removed area left under the new name", () => {
  const policy = draftWith(["Water", "Energy"]);
  policy.qualitative = { Waste: ["Sort waste."], Water: ["Cut water use."] };
  const target = (text: string) => ({ target: text, baseline: "", deadline: "" });
  policy.quantitative = [{ area: "Water", targets: [target("Water 10%.")] }, { area: "Energy", targets: [] }, { area: "Waste", targets: [target("Waste 5%.")] }];
  const { patch, changed } = applyFocusAreaSpelling(policy, [{ id: "item-0", label: "Water" }], ["Waste"]);
  assert.equal(changed, 1);
  assert.deepEqual(patch.focusAreas, ["Waste", "Energy"]);
  assert.deepEqual(patch.qualitative, { Waste: ["Sort waste.", "Cut water use."] });
  assert.deepEqual(patch.quantitative?.map((area) => [area.area, area.targets.map((entry) => entry.target)]), [["Waste", ["Waste 5%.", "Water 10%."]], ["Energy", []]]);
});

test("in catalog mode a name another area has is refused, so no row disappears", () => {
  const catalog = getFocusAreaCatalog(sourceSubSectors[0], "environmental")!;
  const policy = initialPolicy("environmental");
  policy.company = { ...policy.company, subCategory: sourceSubSectors[0] };
  Object.assign(policy, withFocusAreaCatalogSelection(catalog, [catalog.areas[0].id], ["Noise", "Dust"]));
  const dust = { id: "manual-1", label: "Dust" };
  for (const name of ["noise", catalog.areas[1].label]) {
    assert.deepEqual(applyFocusAreaSpelling(policy, [dust], [name]), { patch: {}, changed: 0, skipped: 1 });
  }
  const { patch } = applyFocusAreaSpelling(policy, [dust], ["Noise levels"]);
  const selection = patch.focusAreaSelection;
  assert.ok(selection?.mode === "catalog");
  assert.deepEqual(selection.focusAreaItems?.map((item) => [item.id, item.label]), [["manual-0", "Noise"], ["manual-1", "Noise levels"]]);
});

test("a renamed default keeps its id, so its row is not rebuilt", () => {
  const policy: ReturnType<typeof initialPolicy> = { ...initialPolicy(), focusAreas: ["Energy", "Water"], focusAreaSelection: undefined };
  const { patch } = applyFocusAreaSpelling(policy, [{ id: "profile-0", label: "Energy" }], ["Energy use"]);
  const selection = patch.focusAreaSelection;
  assert.ok(selection?.mode === "custom");
  assert.deepEqual(selection.focusAreaItems?.map((item) => [item.id, item.label]), [["profile-0", "Energy use"], ["profile-1", "Water"]]);
});

test("a space typed at the end of an area name leaves its objectives and targets attached", () => {
  const policy = { ...initialPolicy(), qualitative: { Water: ["We save water."] }, quantitative: [{ area: "Water", targets: [] }] };
  assert.deepEqual(renameAreaContent(policy, "Water", "Water "), {});
  assert.deepEqual(renameAreaContent(policy, "Water", " Water use "), { qualitative: { "Water use": ["We save water."] }, quantitative: [{ area: "Water use", targets: [] }] });
});
