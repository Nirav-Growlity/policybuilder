import assert from "node:assert/strict";
import test from "node:test";
import { POLICY_PROFILES } from "./constants";
import { importedPolicyToPolicy } from "./docx/import-to-policy";
import { initialPolicy } from "./initial-policy";
import { newPolicySections } from "./section-order";
import { getWorkflowSteps } from "./sections";
import { useBuilder } from "./store";
import type { ImportedPolicyContext, PolicySection, PolicyType } from "./types";

const kinds = (sections: PolicySection[] = []) => sections.map(({ kind }) => kind);
const sorted = (sections: PolicySection[]) => [...sections].sort((a, b) => a.id.localeCompare(b.id));

test("preface and scope come first, review and revision last, and the rest mixes, for every type of policy", () => {
  for (const type of Object.keys(POLICY_PROFILES) as PolicyType[]) {
    const before = initialPolicy(type).sections!;
    const seen = new Set<string>();
    for (let run = 0; run < 60; run += 1) {
      const after = newPolicySections(before);
      assert.deepEqual(sorted(after), sorted(before).map((section) => section.kind === "focus" ? { ...section, enabled: false } : section), "nothing is lost, and only the focus areas start hidden");
      assert.deepEqual(kinds(after).slice(0, 2), ["preface", "scope"]);
      assert.deepEqual(kinds(after).slice(-2), ["review", "revision"]);
      seen.add(kinds(after).join());
    }
    assert.ok(seen.size > 50, `${type}: ${seen.size} different orders in 60`);
  }
});

test("each section in between comes up in each of their places about equally often", () => {
  const before = initialPolicy().sections!;
  const between = ["declaration", "focus", "qualitative", "quantitative", "sdg", "responsibilities", "monitoring"];
  const counts = new Map<string, number>();
  for (let run = 0; run < 14_000; run += 1) {
    kinds(newPolicySections(before)).slice(2, -2).forEach((kind, place) => counts.set(`${kind} ${place}`, (counts.get(`${kind} ${place}`) ?? 0) + 1));
  }
  assert.deepEqual([...counts.keys()].sort(), between.flatMap((kind) => between.map((_, place) => `${kind} ${place}`)).sort());
  for (const [key, count] of counts) assert.ok(count > 1_700 && count < 2_300, `${key}: ${count} of 14000`);
});

test("a new policy gets its order once, and editing or opening one never changes it", () => {
  const { startPolicy, updatePolicy, setPolicy } = useBuilder.getState();
  const orders = new Set<string>();
  for (let run = 0; run < 20; run += 1) {
    startPolicy("environmental");
    orders.add(kinds(useBuilder.getState().policy.sections).join());
  }
  assert.ok(orders.size > 10, "each new policy is shuffled anew");
  const { policy } = useBuilder.getState();
  assert.ok(getWorkflowSteps(policy).includes("focus"), "the areas are still chosen in their own step");
  updatePolicy((current) => ({ sections: current.sections!.map((section) => ({ ...section, enabled: true })) }));
  updatePolicy(() => ({ monitoring: "We review the readings each month." }));
  assert.ok(useBuilder.getState().policy.sections!.every((section) => section.enabled), "a section that is shown again stays so");
  assert.deepEqual(kinds(useBuilder.getState().policy.sections), kinds(policy.sections));
  const older = initialPolicy("environmental");
  setPolicy(older);
  assert.deepEqual(useBuilder.getState().policy.sections, older.sections);
});

test("a document that is loaded into a new policy keeps its own order", () => {
  const section = (title: string, kind: string, text: string) => ({ id: `import-${kind}`, title, kind, level: 1, text, blocks: [{ type: "paragraph", text }] });
  const reference = { fileName: "policy.docx", title: "Environmental Policy", policyType: "environmental", text: "", importedAt: "2026-12-31T00:00:00Z", sections: [
    section("Scope", "scope", "This policy applies to all sites."),
    section("Monitoring", "monitoring", "We review the readings each month."),
    section("Policy Declaration", "declaration", "We protect the environment."),
  ] } as unknown as ImportedPolicyContext;
  const orders = new Set<string>();
  for (let run = 0; run < 10; run += 1) {
    const policy = { ...initialPolicy(), sections: newPolicySections(initialPolicy().sections) };
    orders.add(kinds(importedPolicyToPolicy(reference, policy).patch.sections).join());
  }
  assert.equal(orders.size, 1);
  // The document decides what is shown as well.
  const withAreas = { ...reference, sections: [...reference.sections, section("Key Focus Areas", "focus", "Water stewardship")] } as unknown as ImportedPolicyContext;
  const shown = importedPolicyToPolicy(withAreas, { ...initialPolicy(), sections: newPolicySections(initialPolicy().sections) }).patch.sections!;
  assert.equal(shown.find(({ kind }) => kind === "focus")!.enabled, true);
  const [order] = orders;
  assert.ok(order.indexOf("scope") < order.indexOf("monitoring") && order.indexOf("monitoring") < order.indexOf("declaration"), order);
});
