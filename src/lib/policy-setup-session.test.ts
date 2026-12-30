import assert from "node:assert/strict";
import test from "node:test";
import { beginPolicySetup, continuesPolicySetup, isPolicySetupInProgress } from "./policy-setup-session";

test("only a reload of the builder, or going back to it, continues the choices for a new policy", () => {
  const at = (type: PerformanceNavigationTiming["type"], path: string) => continuesPolicySetup({ type, name: `http://localhost:3000${path}` });
  assert.equal(at("reload", "/builder?type=ethics"), true);
  assert.equal(at("back_forward", "/builder?type=ethics"), true);
  assert.equal(at("navigate", "/builder?type=ethics"), false, "a link or an address is a new policy");
  assert.equal(at("reload", "/templates"), false, "so is a link on a page that was reloaded");
});

test("without session storage every start is new", () => {
  assert.equal(isPolicySetupInProgress(beginPolicySetup()), false);
});
