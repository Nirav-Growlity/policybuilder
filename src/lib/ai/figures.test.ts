import assert from "node:assert/strict";
import test from "node:test";
import { sameFigures } from "./figures";

/** Rewrites that keep the facts: an edit may make them. */
const HARMLESS: [string, string][] = [
  ["Recycle 1,000 tonnes", "Recycle 1000 tonnes"],
  ["Cut waste by 20 %", "Cut waste by 20%"],
  ["Cut waste by 20 percent", "Cut waste by 20%"],
  ["Cut waste by twenty percent", "Cut waste by 20%"],
  ["Plant 1,00,000 trees", "Plant 100,000 trees"],
  ["Follow ISO 14001:2015", "Follow ISO 14001: 2015"],
  ["By FY 2029-30, cut waste by 5%", "Cut waste by 5% by FY 2029-30"],
  ["Cut CO2 by 5%", "Cut CO₂ by 5%"],
  ["We review the readings.", "The readings are reviewed."],
  // Short forms of large numbers
  ["Make 500k units", "Make 500,000 units"],
  ["Spend ₹50k on training", "Spend ₹50,000 on training"],
  ["Plant 10K trees", "Plant 10 thousand trees"],
  ["Invest ₹5 L in solar", "Invest ₹5 lakh in solar"],
  ["Invest ₹2.5 cr in solar", "Invest ₹2.5 crore in solar"],
  ["Invest $5m in solar", "Invest $5 million in solar"],
  ["Invest $5mn in solar", "Invest $5 million in solar"],
  ["Invest $2b in solar", "Invest $2bn in solar"],
  ["Invest ₹50 lakh", "Invest ₹0.5 crore"],
  // Periods and bases
  ["Plant 100 trees per year", "Plant 100 trees every year"],
  ["Plant 100 trees per year", "Plant 100 trees annually"],
  ["Plant 100 trees a year", "Each year, we plant 100 trees"],
  ["Every year, plant 100 trees and hold 4 audits", "Plant 100 trees and hold 4 audits each year"],
  ["Hold 4 audits per quarter", "Hold four audits each quarter"],
  ["Hold 4 audits a quarter", "Hold 4 audits quarterly"],
  ["Hold 1 audit per site", "Hold one audit at each site"],
  ["Hold 2 audits at every site", "Hold 2 audits at all our sites"],
  ["Use 5 kWh per tonne", "Use 5 kWh/t"],
  ["Hold audits twice a year", "Hold audits two times per year"],
  ["Meet once a month", "Meet monthly"],
  ["We train staff every year.", "We train staff annually to keep their skills current."],
  ["Train 100% of staff within a year", "Train 100% of staff within one year"],
  ["Audit suppliers every other year", "Audit suppliers every 2 years"],
  ["Give 8 hours of training per employee per year", "Every year, give each employee 8 hours of training per employee"],
  // Forms of a word, and one
  ["We will halved waste by FY 2029-30", "We will halve waste by FY 2029-30"],
  ["Cut waste in half", "Halve waste"],
  ["We doubles recycling", "We double recycling"],
  ["Hold 1 meeting", "Hold one meeting"],
  ["Hold 1 or 2 meetings", "Hold one or two meetings"],
  ["Audit 1 of our sites", "Audit one of our sites"],
  ["No one works alone", "Nobody works alone"],
  ["Use a third-party auditor", "Use third-party auditors"],
];

/** Changes of fact: the row keeps the user's text. */
const CHANGED: [string, string][] = [
  ["Cut waste by 20%", "Cut waste by 25%"],
  ["Cut waste by 20%", "Cut waste"],
  ["Cut waste", "Cut waste by 20%"],
  ["Cut waste by 20%", "Cut waste by 20 tonnes"],
  ["Use 500 kWh", "Use 500 MWh"],
  ["By FY 2029-30, cut waste by 5%", "By FY 2030-31, cut waste by 5%"],
  ["Follow ISO 14001", "Follow ISO 45001"],
  ["Cut 5% and 5%", "Cut 5%"],
  ["Cut 2.5%", "Cut 25%"],
  // Short forms of large numbers
  ["Make 500k units", "Make 500 units"],
  ["Spend ₹50k on training", "Spend ₹50 on training"],
  ["Plant 10K trees", "Plant 10 trees"],
  ["Plant 10k trees", "Plant 10 million trees"],
  ["Invest ₹5 L in solar", "Invest ₹5 in solar"],
  ["Invest ₹5 L in solar", "Invest ₹5 crore in solar"],
  ["Invest ₹5 cr in solar", "Invest ₹5 lakh in solar"],
  ["Invest $5m in solar", "Invest $5 in solar"],
  ["Invest $5mn in solar", "Invest $5bn in solar"],
  ["Invest $2b in solar", "Invest $2m in solar"],
  ["Lay 5 m of pipe", "Lay 5 million of pipe"],
  // Periods and bases
  ["Plant 100 trees per year", "Plant 100 trees per month"],
  ["Hold 4 audits per year", "Hold 4 audits per quarter"],
  ["Plant 100 trees a year", "Plant 100 trees a month"],
  ["Plant 100 trees every year", "Plant 100 trees"],
  ["Plant 100 trees", "Plant 100 trees every year"],
  ["Plant 100 trees annually", "Plant 100 trees weekly"],
  ["Plant 100 trees per year and hold 4 audits per month", "Plant 100 trees per month and hold 4 audits per year"],
  ["Cut waste by 5% and hold 4 audits per year", "Hold 4 audits and cut waste by 5% per year"],
  ["Hold 1 audit per site", "Hold 1 audit per supplier"],
  ["Use 5 kWh per tonne", "Use 5 kWh per unit"],
  ["Use 5 kWh/t", "Use 5 kWh/m2"],
  ["Hold audits twice a year", "Hold audits twice a month"],
  ["Hold audits twice a year", "Hold audits once a year"],
  ["Meet monthly", "Meet weekly"],
  ["Meet half-yearly", "Meet yearly"],
  ["Meet bi-weekly", "Meet bi-monthly"],
  ["Train staff within a year", "Train staff within a month"],
  ["Cut waste by a quarter", "Cut waste by a third"],
  // Forms of a word, and one
  ["We will halve waste", "We will double waste"],
  ["Halve waste", "Cut waste"],
  ["Hold one meeting", "Hold two meetings"],
  ["Audit one of our sites", "Audit two of our sites"],
  ["Audit one of our sites", "Audit our sites"],
  ["Audit 1 of 5 sites", "Audit 5 sites"],
  ["No one works alone", "One person works alone"],
  ["No one is harmed", "1 is harmed"],
];

test("another way of writing a figure is not a changed figure", () => {
  assert.ok(HARMLESS.length >= 30);
  assert.deepEqual(HARMLESS.filter(([before, after]) => !sameFigures(before, after) || !sameFigures(after, before)), []);
});

test("a changed, lost or added figure, unit, period or base is noticed", () => {
  assert.ok(CHANGED.length >= 30);
  assert.deepEqual(CHANGED.filter(([before, after]) => sameFigures(before, after) || sameFigures(after, before)), []);
});
