import assert from "node:assert/strict";
import test from "node:test";
import { reviewMechanismText, stripPlaceholderReviewDateLines } from "./review-dates";
import type { Policy } from "./types";

const print = (reviewMechanism: string, dates: Partial<Policy["company"]> = {}) =>
  reviewMechanismText({ reviewMechanism, company: dates as Policy["company"] });
const SET = { lastReviewDate: "2026-01-02", reviewDate: "2027-01-02" };

test("no wording of an unset review date is printed", () => {
  for (const line of ["Next Review Date: [To be confirmed]", "Review Date: [To be confirmed]", "Next scheduled review: TBD", "**Date of next review:** [date]", "Last reviewed on: TBC", "The next review is due on [To be confirmed]."]) {
    assert.equal(print(`We review this policy annually.\n${line}`), "We review this policy annually.", line);
    assert.equal(stripPlaceholderReviewDateLines(`We review this policy annually.\n${line}`), "We review this policy annually.", line);
  }
  assert.equal(print("The Board reviews this policy annually, with the next review on [To be confirmed]. Changes are logged."), "The Board reviews this policy annually. Changes are logged.");
});

test("setting dates replaces typed dates but keeps prose that starts with the same label", () => {
  const prose = "Next review: The Board reviews this policy annually and after 2 major incidents.";
  assert.equal(print(prose, SET), `${prose}\nLast Review Date: 02-01-2026\nNext Review Date: 02-01-2027`);
  assert.equal(print("We review annually.\nNext Review Date: 12th January 2027", SET), "We review annually.\nLast Review Date: 02-01-2026\nNext Review Date: 02-01-2027");
  assert.equal(print("We review annually.\nNext Review Date: 12 January 2027"), "We review annually.\nNext Review Date: 12 January 2027");
});

test("text holding only date lines still prints the set dates, and empty text stays hidden", () => {
  assert.equal(print("Next Review Date: [To be confirmed]", SET), "Last Review Date: 02-01-2026\nNext Review Date: 02-01-2027");
  assert.equal(print("Next Review Date: [To be confirmed]"), "");
  assert.equal(print("", SET), "");
});

test("other bracketed text is left for the author", () => {
  const text = "The [Committee name] reviews this policy annually.\nContact [name to be added].";
  assert.equal(print(text), text);
});

test("an author's bracketed text after a review label is kept", () => {
  for (const text of ["Review - (a) Board every year; (b) site committee (monthly)", "Review: (annually, by the Board of Directors)"]) {
    assert.equal(print(text), text);
    assert.equal(print(text, SET), `${text}\nLast Review Date: 02-01-2026\nNext Review Date: 02-01-2027`);
  }
  assert.equal(print("We review annually.\nNext Review Date: [insert the next review date]"), "We review annually.");
});

test("only the clause holding a placeholder is removed", () => {
  assert.equal(print("This policy was last reviewed on 1 January 2026, and the next review is due on [To be confirmed], subject to Board approval."), "This policy was last reviewed on 1 January 2026, subject to Board approval.");
  assert.equal(print("The next review is due on [TBC], and the Board logs every change."), "The Board logs every change.");
  assert.equal(print("It was last reviewed on [date] and the next review is due on 5 May 2027."), "The next review is due on 5 May 2027.");
  assert.equal(print("The Board reviews this policy annually and the next review is due on [TBC]."), "The Board reviews this policy annually.");
});

test("long runs of spaces in a date line stay fast", () => {
  const started = performance.now();
  print(`Next Review Date:${" ".repeat(20000)}x${" ".repeat(20000)}y`);
  assert.ok(performance.now() - started < 500);
});
