// Stricter acceptance tests for S-064, written by the pull request's security reviewer in round 1
// (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what AC2 already
// requires: in pilot.md's stop rule, the budget is the account's usage report, and the records'
// sums are a cross-check, never what the person compares with the cap.
//
// The locked file looks for the words; these tests look at which thing each sentence makes the
// budget and which it makes the cross-check, so that a rule which keeps the words but adds up the
// records as the budget fails.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const PILOT = join(resolve("."), "docs/bench/pilot.md");

/** The text of pilot.md's stop rule, up to the next heading of the same or a higher level. */
function stopRule(): string {
  const lines = readFileSync(PILOT, "utf8").split("\n");
  const start = lines.findIndex((l) => /^## The budget's stop rule/.test(l));
  expect(start, "pilot.md has the stop rule").toBeGreaterThanOrEqual(0);
  const end = lines.findIndex((l, i) => i > start && /^#{1,2} /.test(l));
  return lines
    .slice(start + 1, end < 0 ? lines.length : end)
    .join("\n")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ");
}

/** Sentences: a full stop, question or exclamation mark followed by a space ends one. */
const sentences = (text: string) =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

const RECORDS = /\brecords?\b|review\.by_role|\bsum\b|\badd(s|ed)? up\b/i;

describe("S-064 AC2 (strict): the budget is the usage report, and the records only check it", () => {
  it("names the usage report, not a sum of the records, as what the budget is", () => {
    const text = stopRule();
    expect(text).toMatch(/\bbudget is the (account's )?usage report\b/i);
    for (const s of sentences(text)) {
      const m = /\b(?:the )?budget is (?!not\b)([^,;:]*)/i.exec(s);
      if (m) expect(m[1], s).not.toMatch(RECORDS);
    }
  });

  it("makes the records the cross-check, never the usage report", () => {
    const withCheck = sentences(stopRule()).filter((s) => /cross-check/i.test(s));
    expect(withCheck.length).toBeGreaterThan(0);
    for (const s of withCheck) {
      const before = s.slice(0, s.search(/cross-check/i));
      expect(before, s).toMatch(RECORDS);
      expect(before, s).not.toMatch(/usage report/i);
    }
  });

  it("compares no sum of the records with the cap", () => {
    for (const s of sentences(stopRule())) {
      if (/\b(stop|stops|reach|reaches)\b[^.]*\bcap\b|\bcap\b[^.]*\breached\b/i.test(s))
        expect(s, s).not.toMatch(RECORDS);
    }
  });
});
