import { describe, expect, it } from "vitest";
import { judgeReview, parseSecurityReview } from "../../../../src/gates/sprint/review.js";

const LINES = [
  "id: sprint-07",
  "goal: A goal",
  "security_review:",
  "  range: 75d1494..ecb6e55",
  "  findings:",
  "    - id: F7-1",
  "      severity: high",
  "      status: open",
  "      exploitable: true",
  "    - { id: F7-2, severity: low, status: open, exploitable: false, issue: 300 }",
  "  carried:",
  "    - { id: F7-1, by: Someone, on: 2027-01-08, in: https://example.org/a }",
  "stories: []",
];
const parse = (lines: string[], sprint = 7) =>
  parseSecurityReview(`---\n${lines.join("\n")}\n---\n`, sprint);

describe("parseSecurityReview", () => {
  it("reads the range, the findings and the approvals", () => {
    expect(parse(LINES)).toEqual({
      range: "75d1494..ecb6e55",
      findings: [
        { id: "F7-1", severity: "high", exploitable: true },
        { id: "F7-2", severity: "low", exploitable: false, issue: 300 },
      ],
      carried: new Set(["F7-1"]),
    });
  });

  it("refuses a comment at the end of any line, or before it at any indentation", () => {
    for (const [i, line] of LINES.entries()) {
      expect(() => parse(LINES.with(i, `${line} # note`)), line).toThrow(/comment/);
      for (const indent of ["", "  ", "    ", "      "])
        expect(() => parse(LINES.toSpliced(i, 0, `${indent}# note`)), line).toThrow(/comment/);
    }
    expect(() => parse([...LINES, "# note"])).toThrow(/comment/);
  });

  it("allows a comment in a file with no block, which it does not judge", () => {
    expect(parse(["id: sprint-07 # note"])).toBeUndefined();
  });

  it("refuses text after the pull request's number or after the range", () => {
    const pull = "https://github.com/o/r/pull/4";
    const fixed = (link: string) =>
      `    - { id: F7-2, severity: low, status: fixed, exploitable: false, fixed_in: "${link}", fixed_sprint: 7 }`;
    expect(parse(LINES.with(9, fixed(pull)))?.findings[1]?.fixed?.in).toBe(pull);
    for (const end of ["?a=b", "#a", "/files"])
      expect(() => parse(LINES.with(9, fixed(pull + end)))).toThrow(/F7-2: fixed_in/);
    for (const range of [
      "75d1494..ecb6e55 text",
      "text 75d1494..ecb6e55",
      "75d1494..ecb6e55..main",
    ])
      expect(() => parse(LINES.with(3, `  range: ${range}`))).toThrow(/range/);
  });

  it("refuses anchors, aliases and tags", () => {
    expect(() => parse(LINES.with(1, "goal: &a A goal"))).toThrow(/anchor/);
    expect(() => parse(LINES.with(1, "goal: !!str A goal"))).toThrow(/tag/);
    expect(() => parse(LINES.with(1, "goal: *a"))).toThrow(/not valid YAML|could not be read/);
  });

  it("names the line of a YAML error in the file, without quoting it", () => {
    expect(() => parse(LINES.with(1, "goal: 'secret"))).toThrow(/^The front matter is not valid/);
    expect(() => parse(LINES.with(1, "goal: a: secret"))).toThrow(/line 3, column \d+\.$/);
    expect(() => parse(LINES.with(1, "goal: a: secret"))).not.toThrow(/secret/);
  });

  it("refuses a front matter over 256 KiB or that is no mapping", () => {
    expect(() => parse([...LINES, `x: ${"y".repeat(256 * 1024)}`])).toThrow(/256 KiB/);
    expect(() => parse(["- a"])).toThrow(/not a mapping/);
  });

  it("refuses hidden characters in a title and in an approval's name", () => {
    const title = `    - { id: F7-2, severity: low, status: open, exploitable: false, title: "a\u202eb" }`;
    expect(() => parse(LINES.with(9, title))).toThrow(/F7-2: title/);
    const by = `    - { id: F7-1, by: "So\u200bme", on: 2027-01-08, in: https://example.org/a }`;
    expect(() => parse(LINES.with(11, by))).toThrow(/F7-1: by/);
  });
});

describe("judgeReview", () => {
  const finding = { id: "F7-1", severity: "critical", exploitable: true } as const;

  it("fails with the ids of the open high and critical findings that are not carried", () => {
    const review = { range: "a..b", findings: [finding], carried: new Set<string>() };
    expect(judgeReview(review)).toEqual({
      ok: false,
      lines: [
        "open high or critical, and not carried with the maintainer's approval: F7-1 (critical)",
        "F7-1: critical, open (recorded privately)",
      ],
    });
    expect(judgeReview({ ...review, carried: new Set(["F7-1"]) }).ok).toBe(true);
  });

  it("says where a public finding is filed and where a fixed one was fixed", () => {
    const { ok, lines } = judgeReview({
      range: "a..b",
      findings: [
        { id: "F7-2", severity: "low", exploitable: false, issue: 300 },
        { ...finding, fixed: { in: "https://github.com/o/r/pull/4", sprint: 8 } },
      ],
      carried: new Set(),
    });
    expect(ok).toBe(true);
    expect(lines).toEqual([
      "2 findings in a..b, no high or critical one open",
      "F7-2: low, open (#300)",
      "F7-1: critical, fixed in https://github.com/o/r/pull/4 (sprint 8)",
    ]);
  });
});
