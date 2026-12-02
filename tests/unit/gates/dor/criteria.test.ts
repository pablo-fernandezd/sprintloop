import { describe, expect, it } from "vitest";
import { acceptanceCriteria, isGivenWhenThen } from "../../../../src/gates/dor/criteria.js";

describe("acceptanceCriteria", () => {
  it("returns the list items under the Acceptance criteria heading only", () => {
    const body = [
      "## Story",
      "- outside",
      "## Acceptance criteria",
      "- **AC1.** first",
      "- **AC2.** second,",
      "  continued",
      "## Notes",
      "- outside too",
    ].join("\n");
    expect(acceptanceCriteria(body)).toEqual(["- **AC1.** first", "- **AC2.** second, continued"]);
  });

  it("keeps deeper headings inside the section and stops at a same-level heading", () => {
    const body = "## acceptance criteria\n### Edge\n1. one\n\nplain\n## Next\n- no";
    expect(acceptanceCriteria(body)).toEqual(["1. one", "plain"]);
  });

  it("ignores headings inside fenced code blocks", () => {
    const body = "## Story\n```\n## Acceptance criteria\n- fake\n```\n";
    expect(acceptanceCriteria(body)).toEqual([]);
  });

  it("returns nothing when there is no such section", () => {
    expect(acceptanceCriteria("## Story\nGiven a, When b, Then c")).toEqual([]);
  });
});

describe("isGivenWhenThen", () => {
  it.each([
    ["Given a, When b, Then c", true],
    ["given a, when b, then c", true],
    ["Given a, Then c", false],
    ["When b, Then c, Given a", false],
    ["Givens a, Whenever b, Thence c", false],
  ])("%s -> %s", (text, expected) => {
    expect(isGivenWhenThen(text)).toBe(expected);
  });
});
