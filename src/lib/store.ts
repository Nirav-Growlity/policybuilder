"use client";

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import type { CoverComposition, ImportedPolicyContext, Policy, PolicyType, StepId } from "./types";
import { FOCUS_AREAS_DEFAULT, RESPONSIBILITIES_DEFAULT } from "./constants";
import { normalizePolicyQuantitative } from "./quantitative";
import { getWorkflowSteps, normalizePolicyStructure } from "./sections";
import { newPolicySections } from "./section-order";
import { normalizePolicyCovers } from "./cover-composition";
import { initializeFocusAreaCatalogFromDefaults } from "./focus-area-catalog";
import { normalizePolicyRevisionHistory } from "./revision-history";
import { policyCraftBuilderStorage } from "./policycraft-builder-storage";
import { beginPolicySetup } from "./policy-setup-session";
import { initialPolicy } from "./initial-policy";
export { initialPolicy } from "./initial-policy";

export type CoverEditorRequest = {
  variant: "manual" | "ai";
  composition?: CoverComposition;
  requestId: string;
  /** Set for an edit begun in Design: the step Design was open over. Closing the editor goes back there. */
  openedOver?: StepId;
};

interface BuilderState {
  step: StepId;
  policy: Policy;
  importedPolicy: ImportedPolicyContext | null;
  /** The cover being edited, from the click on Edit until the editor closes. */
  coverEditorRequest: CoverEditorRequest | null;
  /** The editor has been open for this document, so no AI cover is made without asking. */
  coverEditorOpened: boolean;
  /** The last edit begun in Design that has ended. A new one brings Design back. */
  backInDesign: string | null;
  aiCoverGenerationCount: number;
  isAICoverGenerating: boolean;
  includeAuthorSignature: boolean;
  authorSignatureChoiceMade: boolean;
  authorSignatureDate: string | null;
  authorSignatureUpdatedAt: string | null;
  setAuthorSignatureApplied: (applied: boolean, date?: string | null, source?: "user" | "automatic" | "system") => void;
  setAuthorSignatureUpdatedAt: (updatedAt: string | null) => void;
  hydrated: boolean;
  setStep: (s: StepId) => void;
  next: () => void;
  prev: () => void;
  updatePolicy: (updater: (p: Policy) => Partial<Policy> | void) => void;
  setPolicy: (p: Policy) => void;
  setImportedPolicy: (reference: ImportedPolicyContext) => void;
  clearImportedPolicy: () => void;
  requestCoverEdit: (variant: "manual" | "ai", composition?: CoverComposition) => void;
  /** The same from Design, which the editor returns to. */
  requestCoverEditFromDesign: (variant: "manual" | "ai", composition?: CoverComposition) => void;
  clearCoverEditorRequest: () => void;
  beginAICoverGeneration: () => void;
  endAICoverGeneration: () => void;
  startPolicy: (type: PolicyType) => void;
  /** The new policy these choices are being made for, until it is created. Null once a saved policy is open. */
  setup: { type: PolicyType; id: string } | null;
  reset: () => void;
  loadSample: () => void;
}

export function getStepOrder(policy: Policy): StepId[] {
  return getWorkflowSteps(policy);
}

/** The step to save. The one the cover editor borrowed from Design is not where the user was. */
export const stepToKeep = ({ step, coverEditorRequest }: Pick<BuilderState, "step" | "coverEditorRequest">): StepId => coverEditorRequest?.openedOver ?? step;

export const useBuilder = create<BuilderState>()(
  persist(
    (set, get) => ({
      step: "structure",
      policy: initialPolicy(),
      setup: null,
      importedPolicy: null,
      coverEditorRequest: null,
      coverEditorOpened: false,
      backInDesign: null,
      aiCoverGenerationCount: 0,
      isAICoverGenerating: false,
      includeAuthorSignature: false,
      authorSignatureChoiceMade: false,
      authorSignatureDate: null,
      authorSignatureUpdatedAt: null,
      setAuthorSignatureApplied: (applied, date = null, source = "user") => {
        if (source === "automatic" && get().authorSignatureChoiceMade) return;
        set({
          includeAuthorSignature: applied,
          authorSignatureDate: applied ? date : null,
          ...(source === "user" ? { authorSignatureChoiceMade: true } : {}),
        });
      },
      setAuthorSignatureUpdatedAt: (updatedAt) => set({ authorSignatureUpdatedAt: updatedAt }),
      hydrated: false,
      // The cover editor lives on the export step, so leaving that step closes it.
      setStep: (s) => set({ step: s, ...(s === "export" ? {} : { coverEditorRequest: null }) }),
      next: () => {
        const order = getStepOrder(get().policy);
        const i = order.indexOf(get().step);
        if (i < order.length - 1) get().setStep(order[i + 1]);
      },
      prev: () => {
        const order = getStepOrder(get().policy);
        const i = order.indexOf(get().step);
        if (i > 0) get().setStep(order[i - 1]);
      },
      updatePolicy: (updater) => {
        const current = get().policy;
        const patch = updater(current);
        const updated = initializeFocusAreaCatalogFromDefaults(patch ? { ...current, ...patch } : current);
        const next = normalizePolicyRevisionHistory(normalizePolicyStructure(normalizePolicyQuantitative(updated)));
        Object.assign(next, normalizePolicyCovers(next));
        set({ policy: next });
      },
      setPolicy: (p) => {
        const next = normalizePolicyRevisionHistory(normalizePolicyStructure(normalizePolicyQuantitative(initializeFocusAreaCatalogFromDefaults(p))));
        Object.assign(next, normalizePolicyCovers(next));
        // Another document is open now, so an edit of the previous one's cover is over.
        set({ policy: next, setup: null, coverEditorRequest: null, coverEditorOpened: false, includeAuthorSignature: false, authorSignatureChoiceMade: false, authorSignatureDate: null, authorSignatureUpdatedAt: null });
      },
      setImportedPolicy: (reference) => set({ importedPolicy: reference }),
      clearImportedPolicy: () => set({ importedPolicy: null }),
      requestCoverEdit: (variant, composition) => set({ coverEditorRequest: { variant, composition, requestId: crypto.randomUUID() }, coverEditorOpened: true }),
      // The editor lives on the export step, so that step is only borrowed here.
      requestCoverEditFromDesign: (variant, composition) => set((state) => ({ coverEditorRequest: { variant, composition, requestId: crypto.randomUUID(), openedOver: state.step }, coverEditorOpened: true, step: "export" })),
      clearCoverEditorRequest: () => set(({ coverEditorRequest: ended }) => ({ coverEditorRequest: null, ...(ended?.openedOver ? { step: ended.openedOver, backInDesign: ended.requestId } : {}) })),
      beginAICoverGeneration: () => set((state) => {
        const aiCoverGenerationCount = state.aiCoverGenerationCount + 1;
        return { aiCoverGenerationCount, isAICoverGenerating: aiCoverGenerationCount > 0 };
      }),
      endAICoverGeneration: () => set((state) => {
        const aiCoverGenerationCount = Math.max(0, state.aiCoverGenerationCount - 1);
        return { aiCoverGenerationCount, isAICoverGenerating: aiCoverGenerationCount > 0 };
      }),
      startPolicy: (type) => {
        const currentCompany = get().policy.company;
        const newPolicy = initialPolicy(type);
        const policy = normalizePolicyRevisionHistory(initializeFocusAreaCatalogFromDefaults({
          ...newPolicy,
          sections: newPolicySections(newPolicy.sections),
          company: {
            ...newPolicy.company,
            ...currentCompany,
          },
        }));
        set({
          policy,
          setup: { type, id: beginPolicySetup() },
          importedPolicy: null,
          coverEditorRequest: null,
          coverEditorOpened: false,
          step: "structure",
          includeAuthorSignature: false,
          authorSignatureChoiceMade: false,
          authorSignatureDate: null,
          authorSignatureUpdatedAt: null,
        });
      },
      reset: () => set({ policy: normalizePolicyRevisionHistory(initialPolicy()), importedPolicy: null, coverEditorRequest: null, coverEditorOpened: false, step: "structure", includeAuthorSignature: false, authorSignatureChoiceMade: false, authorSignatureDate: null, authorSignatureUpdatedAt: null }),
      loadSample: () => {
        const sample = makeSamplePolicy();
        set({ policy: normalizePolicyRevisionHistory(normalizePolicyQuantitative(sample)), coverEditorRequest: null, coverEditorOpened: false, step: "structure", includeAuthorSignature: false, authorSignatureChoiceMade: false, authorSignatureDate: null, authorSignatureUpdatedAt: null });
      },
    }),
    {
      name: "policycraft-builder-v1",
      storage: createJSONStorage(() => policyCraftBuilderStorage.storage),
      partialize: (s) => ({ step: stepToKeep(s), policy: s.policy, importedPolicy: s.importedPolicy, setup: s.setup }),
      onRehydrateStorage: () => (state) => {
        if (state) {
          state.policy = normalizePolicyRevisionHistory(normalizePolicyStructure(normalizePolicyQuantitative(initializeFocusAreaCatalogFromDefaults(state.policy))));
          state.policy = normalizePolicyCovers(state.policy);
          state.hydrated = true;
        }
      },
      skipHydration: true,
    }
  )
);

export const ALL_STEPS: StepId[] = [
  "structure",
  "declaration",
  "focus",
  "qualitative",
  "quantitative",
  "sdg",
  "responsibilities",
  "custom",
  "export",
];

export function makeSamplePolicy(): Policy {
  return {
    policyType: "environmental",
    presentationTemplate: "comprehensive",
    documentTemplate: "sustainability-charter",
    documentTheme: "sustainability-charter",
    visualStyle: "modern",
    company: {
      name: "Acme Specialty Chemicals Pvt. Ltd.",
      industry: "Manufacturing",
      subCategory: "Manufacture of chemicals and chemical products",
      industryDetail: "Manufacture of other chemical products n.e.c.",
      country: "India",
      websiteLink: "https://www.acmespecialtychemicals.example",
      reportingPeriod: "FY",
      site: "Plot 14, Sector 4, IMT Manesar, Gurugram - 122051, Haryana, India",
      sites: [
        {
          location: "Manesar Plant",
          address: "Plot 14, Sector 4, IMT Manesar, Gurugram - 122051, Haryana, India",
          primaryFunction: "Manufacturing & R&D",
        },
      ],
      docNum: "ASC-ENV-001",
      revNum: "01",
      effectiveDate: "2025-01-15",
      lastReviewDate: "2025-01-15",
      reviewDate: "2027-01-14",
      approver: "Managing Director",
    },
    standards: ["GRI", "SDGs", "EcoVadis", "ISO 14001", "BRSR"],
    declaration: {
      preface:
        "Acme Specialty Chemicals Pvt. Ltd. is committed to environmental stewardship across every facility, process and product. As a manufacturer of specialty intermediates, we recognize our responsibility to minimize ecological impact, conserve natural resources and operate in line with internationally recognized environmental standards. This Environmental Policy establishes the framework through which we set objectives, allocate resources and measure progress toward a more sustainable future.",
      declaration:
        "Acme Specialty Chemicals affirms its unwavering commitment to protecting the environment, preventing pollution, and continually improving its environmental performance. The Company will comply with all applicable legal requirements, reduce its carbon and water intensity, manage waste responsibly, and integrate environmental considerations into every business decision.",
      scope:
        "This Environmental Policy applies to all operations, sites and activities of Acme Specialty Chemicals Pvt. Ltd., including manufacturing, R&D, warehousing, logistics, and corporate functions. It covers all employees, contractors, suppliers and visitors acting on behalf of the Company.",
    },
    focusAreas: [...FOCUS_AREAS_DEFAULT],
    qualitative: {
      "Energy Consumption & GHG Emissions": [
        "Improve energy efficiency across all manufacturing operations and reduce absolute Scope 1 and Scope 2 GHG emissions year-on-year.",
        "Increase the share of renewable electricity in our total energy mix and procure credible renewable energy certificates where feasible.",
        "Maintain an energy management system aligned with ISO 50001 and disclose progress in our annual sustainability report.",
      ],
      "Air Emissions Control": [
        "Operate and maintain air pollution control equipment to keep all stack emissions well below regulatory limits.",
        "Monitor fugitive emissions through periodic Leak Detection and Repair (LDAR) programs.",
        "Progressively replace high-global-warming-potential process gases with low-GWP alternatives.",
      ],
      "Raw Materials & Resource Efficiency": [
        "Optimize raw material use, increase process yields and reduce process losses through continuous improvement.",
        "Prefer bio-based, recycled and sustainably sourced inputs where technically and commercially viable.",
        "Collaborate with R&D and procurement to design products with reduced environmental footprint.",
      ],
      "Waste Management & Circularity": [
        "Apply the waste hierarchy - prevent, reduce, reuse, recycle, recover, dispose - across all operations.",
        "Achieve diversion of operational waste from landfill through segregation, recycling and co-processing.",
        "Engage with licensed third-party waste processors and maintain auditable manifests for all hazardous waste streams.",
      ],
      "Water Stewardship": [
        "Reduce freshwater withdrawal per unit of production and recycle treated wastewater in suitable applications.",
        "Maintain zero-liquid-discharge compliant treatment systems and conduct periodic third-party water-quality audits.",
        "Conduct site-level water risk assessments using tools such as WRI Aqueduct and respond to high-risk findings.",
      ],
      "Biodiversity & Land Use": [
        "Avoid operating in or near ecologically sensitive areas and conduct biodiversity impact assessments for new projects.",
        "Implement landscaping and habitat programs on owned land to support local flora and fauna.",
        "Engage with local communities and conservation groups on biodiversity stewardship initiatives.",
      ],
      "Climate Risk & Emergency Preparedness": [
        "Identify, assess and mitigate climate-related physical and transition risks as part of enterprise risk management.",
        "Maintain site-level emergency response plans for spills, releases and natural events, and conduct regular drills.",
        "Disclose climate-related risks and opportunities aligned with TCFD recommendations.",
      ],
      "Product End-of-Life & Environmental Stewardship": [
        "Apply life-cycle thinking to product design and provide customers with end-of-life and disposal guidance.",
        "Extend producer responsibility by participating in take-back and recycling programs where applicable.",
        "Continuously improve packaging to reduce material use and increase recycled content.",
      ],
    },
    quantitative: [
      {
        area: "Energy Consumption & GHG Emissions",
        targets: [
          { target: "Reduce specific energy consumption (kWh per tonne of product) by 15%", baseline: "FY 2022-23", deadline: "FY 2029-30" },
          { target: "Reduce absolute Scope 1 + Scope 2 GHG emissions by 30%", baseline: "FY 2022-23", deadline: "FY 2030-31" },
          { target: "Source 50% of electricity from renewables", baseline: "FY 2024-25", deadline: "FY 2028-29" },
        ],
      },
      {
        area: "Water Stewardship",
        targets: [
          { target: "Reduce specific freshwater withdrawal by 25%", baseline: "FY 2022-23", deadline: "FY 2029-30" },
          { target: "Recycle / reuse 70% of process wastewater", baseline: "FY 2022-23", deadline: "FY 2028-29" },
        ],
      },
      {
        area: "Waste Management & Circularity",
        targets: [
          { target: "Achieve 95% diversion of operational waste from landfill", baseline: "FY 2022-23", deadline: "FY 2028-29" },
          { target: "Reduce hazardous waste generation per unit by 20%", baseline: "FY 2022-23", deadline: "FY 2029-30" },
        ],
      },
      {
        area: "Air Emissions Control",
        targets: [
          { target: "Maintain zero exceedance of statutory air emission limits", baseline: "FY 2022-23", deadline: "Ongoing" },
          { target: "Replace 100% of high-GWP refrigerants with low-GWP alternatives", baseline: "FY 2024-25", deadline: "FY 2028-29" },
        ],
      },
    ],
    sdgs: [6, 7, 12, 13, 14, 15, 17],
    responsibilities: RESPONSIBILITIES_DEFAULT.map((r) => ({ ...r })),
    monitoring:
      "Environmental performance is monitored continuously through a centralized EHS dashboard, with KPIs reviewed monthly by site leadership and quarterly by the Executive Committee. Independent third-party audits are conducted annually for ISO 14001 and as required by customers. Findings, progress against targets, and incidents are reported in the annual Sustainability Report prepared in line with GRI Standards and BRSR.",
    reviewMechanism:
      "This Policy is reviewed every two years or earlier if there are significant changes in operations, regulations, or stakeholder expectations. The EHS team initiates the review, the Executive Committee approves revisions, and updated versions are communicated to all employees and relevant stakeholders. Feedback collected through employee engagement, customer audits and investor dialogues is incorporated into each revision.",
  };
}

export function makeTemplatePolicy(): Policy {
  return {
    policyType: "environmental",
    presentationTemplate: "comprehensive",
    documentTemplate: "sustainability-charter",
    documentTheme: "sustainability-charter",
    visualStyle: "modern",
    company: {
      name: "[Company Name]",
      industry: "[Sector]",
      subCategory: "[Subsector]",
      industryDetail: "[Industry]",
      country: "[Country]",
      websiteLink: "[https://www.company.com]",
      reportingPeriod: "FY",
      site: "[Site Address]",
      sites: [
        {
          location: "[Location / Unit Name]",
          address: "[Site Address]",
          primaryFunction: "[Primary Function]",
        },
      ],
      docNum: "[DOC-001]",
      revNum: "[01]",
      effectiveDate: "[YYYY-MM-DD]",
      lastReviewDate: "[YYYY-MM-DD]",
      reviewDate: "[YYYY-MM-DD]",
      approver: "[Approver Title]",
    },
    standards: ["GRI", "SDGs", "ISO 14001"],
    declaration: {
      preface:
        "[Company Name] is committed to environmental stewardship across every facility, process and product. We recognize our responsibility to minimize ecological impact, conserve natural resources and operate in line with internationally recognized environmental standards.",
      declaration:
        "[Company Name] affirms its unwavering commitment to protecting the environment, preventing pollution, and continually improving its environmental performance.",
      scope:
        "This Environmental Policy applies to all operations, sites and activities of [Company Name]. It covers all employees, contractors, suppliers and visitors acting on behalf of the Company.",
    },
    focusAreas: ["[Focus Area 1]", "[Focus Area 2]", "[Focus Area 3]"],
    qualitative: {
      "[Focus Area 1]": [
        "[Qualitative objective 1 related to Focus Area 1]",
        "[Qualitative objective 2 related to Focus Area 1]",
      ],
      "[Focus Area 2]": [
        "[Qualitative objective 1 related to Focus Area 2]",
      ],
    },
    quantitative: [
      {
        area: "[Focus Area 1]",
        targets: [
          { target: "[Specific target to reduce/increase metric]", baseline: "[Baseline Year]", deadline: "[Target Year]" },
          { target: "[Another quantitative target]", baseline: "[Baseline Year]", deadline: "[Target Year]" },
        ],
      },
    ],
    sdgs: [12, 13],
    responsibilities: [
      { role: "[Role 1]", duty: "[Responsibility for Role 1]" },
      { role: "[Role 2]", duty: "[Responsibility for Role 2]" },
    ],
    monitoring:
      "[Monitoring and Reporting framework describing how often KPIs are reviewed and by whom.]",
    reviewMechanism:
      "[Review mechanism describing how frequently the policy is updated and the process for doing so.]",
  };
}
