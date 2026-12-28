import assert from "node:assert/strict";
import test from "node:test";
import { alignTargetYears, formatQuantitativeTargetSentence, getTargetYearMismatches, includeCurrentYear, isCompleteQuantitativeYear, normalizeQuantitativeTarget, syncQuantitativeAreas, syncTargetYear, targetHasNumericMeasure, targetRequiresPercentage, validateQuantitativeTarget } from "./quantitative";

test("new quantitative focus areas start without placeholder target rows", () => {
  const areas = syncQuantitativeAreas([], ["Supplier Code of Conduct", "Supplier Due Diligence"]);

  assert.deepEqual(areas, [
    { area: "Supplier Code of Conduct", targets: [] },
    { area: "Supplier Due Diligence", targets: [] },
  ]);
});

test("quantitative targets accept percentages, numeric units, and explicit zero values", () => {
  assert.equal(targetRequiresPercentage("Reduce supplier compliance by 20%"), true);
  assert.equal(validateQuantitativeTarget({ target: "Reduce supplier compliance by 20%", baseline: "FY 2022-23", deadline: "FY 2029-30", reportingFrequency: "Target period" }).length, 0);
  assert.equal(targetRequiresPercentage("Reduce energy consumption by 500 kWh per site"), false);
  assert.equal(targetHasNumericMeasure("Reduce energy consumption by 500 kWh per site"), true);
  assert.equal(targetHasNumericMeasure("Maintain zero reportable incidents"), true);
  assert.equal(validateQuantitativeTarget({ target: "Maintain zero reportable incidents", baseline: "FY 2022-23", deadline: "FY 2029-30", reportingFrequency: "Target period" }).length, 0);
  assert.match(validateQuantitativeTarget({ target: "Increase supplier compliance", baseline: "FY 2022-23", deadline: "FY 2029-30", reportingFrequency: "Target period" })[0], /percentage.*numeric/i);
  assert.match(validateQuantitativeTarget({ target: "Improve supplier compliance by FY 2029-30", baseline: "FY 2022-23", deadline: "FY 2029-30", reportingFrequency: "Target period" })[0], /percentage.*numeric/i);
});

test("target rendering puts baseline and achievement year in one sentence without duplicate timing", () => {
  const target = normalizeQuantitativeTarget({ target: "Reduce emissions by 30%", baseline: "FY 2022-23", deadline: "FY 2029-30", subtopics: ["Scope 1", "Scope 2", ""] }, "FY");
  assert.equal(formatQuantitativeTargetSentence(target), "Reduce emissions by 30%, by FY 2029-30, measured from the FY 2022-23 baseline." );
  assert.deepEqual(target.subtopics, ["Scope 1", "Scope 2"]);
  assert.equal(formatQuantitativeTargetSentence(normalizeQuantitativeTarget({ target: "Reduce emissions by 30% by FY 2029-30", baseline: "FY 2022-23" }, "FY")), "Reduce emissions by 30% by FY 2029-30, measured from the FY 2022-23 baseline.");
  assert.equal(formatQuantitativeTargetSentence(normalizeQuantitativeTarget({ target: "Conduct 2 annual audits", reportingFrequency: "Annually" }, "FY")), "Conduct 2 annual audits, reported annually.");
  assert.equal(formatQuantitativeTargetSentence(normalizeQuantitativeTarget({ target: "Conduct 2 audits reported annually", reportingFrequency: "Annually" }, "FY")), "Conduct 2 audits reported annually");
});

test("reporting basis keeps annual targets date-free and target-period rows date-based", () => {
  const annual = normalizeQuantitativeTarget({ target: "Complete 2 annual reviews", reportingFrequency: "Annually" }, "FY");
  assert.equal(annual.reportingFrequency, "Annually");
  assert.equal(annual.baseline, "");
  assert.equal(annual.deadline, "");

  const targetPeriod = normalizeQuantitativeTarget({ target: "Complete 2 reviews", reportingFrequency: "Target period" }, "FY");
  assert.equal(targetPeriod.reportingFrequency, "Target period");
  assert.match(targetPeriod.baseline, /^FY /);
  assert.match(targetPeriod.deadline, /^FY /);
});

const WATER = "Raise the share of total water withdrawal met by treated process wastewater reuse from a 5% baseline in FY 2026-27 to 25% by FY 2034-35.";
const CONSENT = "Bring the number of treated effluent discharge consent limit breaches across all manufacturing sites to zero from the FY 2023-24 baseline, with full compliance sustained by FY 2027-28.";

test("changing the baseline and deadline moves the years written in the description", () => {
  const rebased = syncTargetYear(WATER, "baseline", "FY 2026-27", "FY 2025-26");
  assert.equal(rebased, WATER.replace("FY 2026-27", "FY 2025-26"));
  assert.equal(
    syncTargetYear(rebased, "deadline", "FY 2034-35", "FY 2031-32"),
    "Raise the share of total water withdrawal met by treated process wastewater reuse from a 5% baseline in FY 2025-26 to 25% by FY 2031-32."
  );
  assert.equal(
    syncTargetYear(syncTargetYear(CONSENT, "baseline", "FY 2023-24", "FY 2025-26"), "deadline", "FY 2027-28", "FY 2029-30"),
    CONSENT.replace("FY 2023-24", "FY 2025-26").replace("FY 2027-28", "FY 2029-30")
  );
});

test("syncing a year is idempotent and leaves text without that year alone", () => {
  const once = syncTargetYear(WATER, "deadline", "FY 2034-35", "FY 2031-32");
  assert.equal(syncTargetYear(once, "deadline", "FY 2034-35", "FY 2031-32"), once);
  assert.equal(syncTargetYear(once, "deadline", "FY 2031-32", "FY 2031-32"), once);
  const plain = "Reduce Scope 1 emissions by 30%";
  assert.equal(syncTargetYear(plain, "deadline", "FY 2030-31", "FY 2031-32"), plain);
  assert.equal(syncTargetYear(plain, "baseline", "FY 2022-23", "FY 2023-24"), plain);
});

test("milestone sentences change only the year that matches", () => {
  const text = "Cut emissions 30% by FY 2027-28 and 50% by FY 2030-31, from the FY 2022-23 baseline.";
  assert.equal(syncTargetYear(text, "deadline", "FY 2030-31", "FY 2032-33"), "Cut emissions 30% by FY 2027-28 and 50% by FY 2032-33, from the FY 2022-23 baseline.");
  assert.equal(syncTargetYear(text, "deadline", "FY 2027-28", "FY 2028-29"), "Cut emissions 30% by FY 2028-29 and 50% by FY 2030-31, from the FY 2022-23 baseline.");
  // A previous value the text never mentions moves the last deadline, not the baseline.
  assert.equal(syncTargetYear(text, "deadline", "FY 2040-41", "FY 2033-34"), "Cut emissions 30% by FY 2027-28 and 50% by FY 2033-34, from the FY 2022-23 baseline.");
});

test("a year after compared to or relative to is a baseline, not a deadline", () => {
  const text = "Reduce emissions 40% by FY 2030-31 compared to FY 2022-23.";
  assert.equal(syncTargetYear(text, "baseline", "FY 2022-23", "FY 2023-24"), "Reduce emissions 40% by FY 2030-31 compared to FY 2023-24.");
  assert.equal(syncTargetYear(text, "deadline", "FY 2030-31", "FY 2031-32"), "Reduce emissions 40% by FY 2031-32 compared to FY 2022-23.");
  assert.equal(syncTargetYear("Cut waste 20% relative to 2019 levels by 2030.", "baseline", "2019", "2021"), "Cut waste 20% relative to 2021 levels by 2030.");
  assert.equal(syncTargetYear("Grow from FY 2024-25 to FY 2030-31.", "deadline", "FY 2030-31", "FY 2031-32"), "Grow from FY 2024-25 to FY 2031-32.");
});

test("bare quantities are never read as years", () => {
  const kwh = "Reduce use by 2000 kWh per site by FY 2030-31";
  assert.equal(syncTargetYear(kwh, "baseline", "2000", "2022"), kwh);
  assert.equal(syncTargetYear(kwh, "deadline", "FY 2030-31", "FY 2032-33"), "Reduce use by 2000 kWh per site by FY 2032-33");
  const staff = "Train staff from 2000 employees to 3000 employees by FY 2030-31";
  assert.equal(syncTargetYear(staff, "baseline", "2000", "FY 2023-24"), staff);
  assert.equal(syncTargetYear("Reach 2030 sites", "deadline", "2030", "2032"), "Reach 2030 sites");
  // Without a baseline year in the text, the sentence still appends one rather than treating 2000 as it.
  assert.equal(
    formatQuantitativeTargetSentence({ target: "Save 2000 kWh per site", baseline: "FY 2022-23", deadline: "FY 2029-30", reportingFrequency: "Target period" }),
    "Save 2000 kWh per site, by FY 2029-30, measured from the FY 2022-23 baseline."
  );
});

test("the text's own year style is kept", () => {
  assert.equal(syncTargetYear("Reach 25% by 2030-31.", "deadline", "FY 2030-31", "FY 2032-33"), "Reach 25% by 2032-33.");
  assert.equal(syncTargetYear("Reach 25% by FY2030-31.", "deadline", "FY 2030-31", "FY 2032-33"), "Reach 25% by FY2032-33.");
  assert.equal(syncTargetYear("Reach 25% by FY 2030–31.", "deadline", "FY 2030-31", "FY 2032-33"), "Reach 25% by FY 2032–33.");
  assert.equal(syncTargetYear("Reach 25% by 2030-2031.", "deadline", "FY 2030-31", "FY 2032-33"), "Reach 25% by 2032-2033.");
  assert.equal(syncTargetYear("Reach 25% by 2030.", "deadline", "2030", "2033"), "Reach 25% by 2033.");
  assert.equal(syncTargetYear("Reach 25% by 2030.", "deadline", "FY 2030-31", "FY 2033-34"), "Reach 25% by 2033.");
  assert.equal(syncTargetYear("Reach 25% by FY 2030-31.", "deadline", "FY 2030-31", "2033"), "Reach 25% by FY 2033-34.");
  assert.equal(syncTargetYear("Reach 25% by FY 2099-00.", "deadline", "FY 2099-00", "FY 2098-99"), "Reach 25% by FY 2098-99.");
});

test("the sentence never adds a second year for a role the text already covers", () => {
  const disagreeing = { target: WATER, baseline: "FY 2025-26", deadline: "FY 2031-32", reportingFrequency: "Target period" as const };
  assert.equal(formatQuantitativeTargetSentence(disagreeing), WATER);
  const consent = { target: CONSENT, baseline: "FY 2025-26", deadline: "FY 2029-30", reportingFrequency: "Target period" as const };
  assert.equal(formatQuantitativeTargetSentence(consent), CONSENT);
  // A baseline year in "5% baseline in FY 2026-27" is not the achievement year.
  assert.equal(
    formatQuantitativeTargetSentence({ target: "Reach 5% baseline in FY 2026-27", baseline: "FY 2026-27", deadline: "FY 2030-31", reportingFrequency: "Target period" }),
    "Reach 5% baseline in FY 2026-27, with achievement by FY 2030-31."
  );
  assert.equal(
    formatQuantitativeTargetSentence({ target: "Reach 25% by FY 2034-35", baseline: "FY 2025-26", deadline: "FY 2031-32", reportingFrequency: "Target period" }),
    "Reach 25% by FY 2034-35, measured from the FY 2025-26 baseline."
  );
});

test("rows whose description disagrees with the selected years can be realigned", () => {
  const row = { target: WATER, baseline: "FY 2025-26", deadline: "FY 2031-32", reportingFrequency: "Target period" as const };
  assert.deepEqual(getTargetYearMismatches(row), { baseline: true, deadline: true });
  const aligned = alignTargetYears(row);
  assert.equal(aligned, "Raise the share of total water withdrawal met by treated process wastewater reuse from a 5% baseline in FY 2025-26 to 25% by FY 2031-32.");
  assert.deepEqual(getTargetYearMismatches({ ...row, target: aligned }), { baseline: false, deadline: false });
  assert.deepEqual(getTargetYearMismatches({ ...row, target: "Reduce waste 20%" }), { baseline: false, deadline: false });
  assert.deepEqual(getTargetYearMismatches({ ...row, reportingFrequency: "Annually" }), { baseline: false, deadline: false });
  const milestones = { target: "Cut 30% by FY 2027-28 and 50% by FY 2030-31.", baseline: "FY 2022-23", deadline: "FY 2030-31", reportingFrequency: "Target period" as const };
  assert.deepEqual(getTargetYearMismatches(milestones), { baseline: false, deadline: false });
});

test("saved years outside the dropdown range are preserved, and FY/CY converts by start year", () => {
  const past = normalizeQuantitativeTarget({ target: "Reach 25%", baseline: "FY 2019-20", deadline: "FY 2026-27" }, "FY");
  assert.equal(past.baseline, "FY 2019-20");
  assert.equal(past.deadline, "FY 2026-27");
  const farOut = normalizeQuantitativeTarget({ target: "Reach 25%", baseline: "FY 2022-23", deadline: "FY 2060-61" }, "FY");
  assert.equal(farOut.deadline, "FY 2060-61");

  const toCalendar = normalizeQuantitativeTarget({ target: "Reach 25%", baseline: "FY 2022-23", deadline: "FY 2030-31" }, "CY");
  assert.equal(toCalendar.baseline, "2022");
  assert.equal(toCalendar.deadline, "2030");
  const toFiscal = normalizeQuantitativeTarget({ target: "Reach 25%", baseline: "2022", deadline: "2030" }, "FY");
  assert.equal(toFiscal.baseline, "FY 2022-23");
  assert.equal(toFiscal.deadline, "FY 2030-31");

  const fallback = normalizeQuantitativeTarget({ target: "Reach 25%", baseline: "soon", deadline: "" }, "FY");
  assert.match(fallback.baseline, /^FY \d{4}-\d{2}$/);
  assert.match(fallback.deadline, /^FY \d{4}-\d{2}$/);
  assert.equal(normalizeQuantitativeTarget({ target: "x", baseline: "FY 2022-29", deadline: "FY 2030" }, "FY").baseline, fallback.baseline);
});

test("year dropdowns include a row's current value when it is outside the standard options", () => {
  const options = ["FY 2027-28", "FY 2028-29", "FY 2030-31"];
  assert.deepEqual(includeCurrentYear(options, "FY 2026-27"), ["FY 2026-27", ...options]);
  assert.deepEqual(includeCurrentYear(options, "FY 2029-30"), ["FY 2027-28", "FY 2028-29", "FY 2029-30", "FY 2030-31"]);
  assert.deepEqual(includeCurrentYear(options, "FY 2060-61"), [...options, "FY 2060-61"]);
  assert.equal(includeCurrentYear(options, "FY 2028-29"), options);
  assert.equal(includeCurrentYear(options, ""), options);
});

test("a streamed year is only complete once fully written in the reporting format", () => {
  assert.equal(isCompleteQuantitativeYear("FY 2026-27", "FY"), true);
  assert.equal(isCompleteQuantitativeYear("FY 2026-2", "FY"), false);
  assert.equal(isCompleteQuantitativeYear("FY 2026", "FY"), false);
  assert.equal(isCompleteQuantitativeYear("2026", "CY"), true);
  assert.equal(isCompleteQuantitativeYear("202", "CY"), false);
});

test("a bare calendar year before the word baseline is the baseline year", () => {
  const text = "Train 2030 employees by 2030 from a 2024 baseline.";
  const synced = syncTargetYear(text, "baseline", "2024", "2023");
  assert.equal(synced, "Train 2030 employees by 2030 from a 2023 baseline.");
  assert.equal(formatQuantitativeTargetSentence({ target: synced, baseline: "2023", deadline: "2030", reportingFrequency: "Target period" }), synced);
});

test("a year written as the baseline year is a baseline mention", () => {
  const text = "Ensure 100% of active suppliers sign the code, with FY 2025-26 as the baseline year, by FY 2029-30.";
  assert.deepEqual(getTargetYearMismatches({ target: text, baseline: "FY 2023-24", deadline: "FY 2029-30", reportingFrequency: "Target period" }), { baseline: true, deadline: false });
  assert.equal(syncTargetYear(text, "baseline", "FY 2022-23", "FY 2023-24"), text.replace("FY 2025-26", "FY 2023-24"));
});

test("a range written with a non-breaking hyphen moves as a whole", () => {
  assert.equal(syncTargetYear("Cut waste by 10% from FY 2023\u201124 by FY 2029\u201130", "baseline", "FY 2023-24", "FY 2021-22"), "Cut waste by 10% from FY 2021\u201122 by FY 2029\u201130");
  assert.equal(syncTargetYear("Cut waste by 10% from FY 2023\u201124 by FY 2029\u201130", "deadline", "FY 2029-30", "FY 2031-32"), "Cut waste by 10% from FY 2023\u201124 by FY 2031\u201132");
});

test("a change between two quantities is never read as years", () => {
  for (const text of ["Reduce water use from 2000 to 1500 kL", "Reduce water use from 2000 to zero", "Reduce incidents from 2050 to 2000 by 2030", "Raise trained staff from 2020 to 2050 by 2030", "Raise output from 2000 to 2050 units"]) {
    assert.equal(syncTargetYear(text, "baseline", "2020", "2023"), text);
    assert.equal(alignTargetYears({ target: text, baseline: "2023", deadline: "2030", reportingFrequency: "Target period" }), text);
  }
  assert.equal(syncTargetYear("Cut waste by 10% from 2024 to 2030", "baseline", "2024", "2023"), "Cut waste by 10% from 2023 to 2030");
  assert.equal(syncTargetYear("Raise reuse from 2024 to reach 50%", "baseline", "2024", "2023"), "Raise reuse from 2023 to reach 50%");
});

test("a reference year is a baseline however the comparison is phrased", () => {
  for (const phrase of ["20% below FY 2019-20", "20% against our FY 2019-20", "20% over FY 2019-20", "20% in comparison to FY 2019-20", "20% below 2019", "20% compared with our FY 2019-20 figure"]) {
    const row = { target: `Cut emissions ${phrase} by FY 2030-31`, baseline: "FY 2024-25", deadline: "FY 2030-31", reportingFrequency: "Target period" as const };
    assert.equal(formatQuantitativeTargetSentence(row), row.target, phrase);
    assert.equal(getTargetYearMismatches(row).baseline, true, phrase);
  }
});

test("a selected year is recognised before any wording, and an amount beside a unit is not", () => {
  assert.equal(syncTargetYear("Cut hazardous use by 10% by 2030 where feasible", "deadline", "FY 2030-31", "FY 2035-36"), "Cut hazardous use by 10% by 2035 where feasible");
  assert.equal(syncTargetYear("Digital invoicing by 2026, compared to 2023 documentation practices", "baseline", "2023", "2024"), "Digital invoicing by 2026, compared to 2024 documentation practices");
  assert.equal(syncTargetYear("Reduce energy use by 2030 MWh", "deadline", "2030", "2035"), "Reduce energy use by 2030 MWh");
  assert.equal(syncTargetYear("Reviews (%): Interim Target 2026: designed. Target 2027: 90% reviewed", "deadline", "2027", "2028"), "Reviews (%): Interim Target 2026: designed. Target 2028: 90% reviewed");
  assert.equal(syncTargetYear("Improve ratings by 30% by 2030, using 2022 as the reference year", "baseline", "2022", "2023"), "Improve ratings by 30% by 2030, using 2023 as the reference year");
});

test("a year stored as words keeps its value instead of falling back to the default", () => {
  const row = normalizeQuantitativeTarget({ target: "Cut waste by 10%", baseline: "Year 2022", deadline: "by year 2030" });
  assert.deepEqual([row.baseline, row.deadline], ["FY 2022-23", "FY 2030-31"]);
});

test("a deadline or comparison year counts whatever follows it, so no second one is printed", () => {
  const row = (target: string) => ({ target, baseline: "FY 2026-27", deadline: "FY 2028-29", reportingFrequency: "Target period" as const });
  assert.equal(formatQuantitativeTargetSentence(row("Cut waste by 10% by 2030 across all sites")), "Cut waste by 10% by 2030 across all sites, measured from the FY 2026-27 baseline.");
  assert.equal(getTargetYearMismatches(row("Cut waste by 10% by 2030 across all sites")).deadline, true);
  assert.equal(formatQuantitativeTargetSentence(row("Raise coverage from 30% in 2022 to 70%")), "Raise coverage from 30% in 2022 to 70%, with achievement by FY 2028-29.");
  assert.equal(syncTargetYear("Raise coverage from 30% in 2022 to 70%", "baseline", "2022", "2023"), "Raise coverage from 30% in 2023 to 70%");
  assert.equal(syncTargetYear("Improve uptime by 5% compared to 2023 infrastructure status", "baseline", "2024", "2025"), "Improve uptime by 5% compared to 2025 infrastructure status");
  assert.equal(syncTargetYear("By 2030 suppliers report quarterly", "deadline", "2030", "2032"), "By 2032 suppliers report quarterly");
});

test("amounts and the years of laws are not the target's own years", () => {
  assert.equal(syncTargetYear("Reduce to 2030 MT by 2030", "deadline", "2030", "2032"), "Reduce to 2030 MT by 2032");
  assert.equal(syncTargetYear("Save by 2030 man-hours by 2030", "deadline", "2030", "2032"), "Save by 2030 man-hours by 2032");
  assert.equal(formatQuantitativeTargetSentence({ target: "Comply 100% with the Environment Protection Act of 1986, by 2030", baseline: "2024", deadline: "2030", reportingFrequency: "Target period" }), "Comply 100% with the Environment Protection Act of 1986, by 2030, measured from the 2024 baseline.");
});
