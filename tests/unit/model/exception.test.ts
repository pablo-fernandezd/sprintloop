import { describe, expect, it } from "vitest";
import { describeException, parseException } from "../../../src/model/exception.js";

const STATES = ["in_progress", "merged"];
const SHA = "a".repeat(40);

const text = (fields: string) =>
  `---\nid: X-001\nstory: S-001\n${fields}approved_by: A person\napproved_on: 2024-02-29\napproved_in: https://example.invalid/card\n---\nWhy.\n`;
const oracle = (commit = SHA, files = "    - a.txt\n") =>
  text(`rule: oracle_lock\ncase:\n  commit: ${commit}\n  files:\n${files}`);

const issues = (t: string) => {
  const r = parseException(t, STATES);
  if (r.ok) return "ok";
  return typeof r.issues === "string" ? r.issues : r.issues.map((i) => i.path.join(".")).join(",");
};

describe("parseException", () => {
  it("accepts both rules, a SHA-256 commit and a leap day", () => {
    expect(issues(oracle())).toBe("ok");
    expect(issues(oracle("b".repeat(64)))).toBe("ok");
    expect(issues(text("rule: status_transition\ncase: { from: in_progress, to: merged }\n"))).toBe(
      "ok",
    );
  });

  it("rejects a SHA of the wrong length or case, and a day that does not exist", () => {
    expect(issues(oracle("a".repeat(41)))).toBe("case.commit");
    expect(issues(oracle("A".repeat(40)))).toBe("case.commit");
    expect(issues(oracle().replace("2024-02-29", "2026-02-29"))).toBe("approved_on");
  });

  it("rejects an empty approver, a link to another scheme, and a missing rule", () => {
    expect(issues(oracle().replace("A person", '" "'))).toBe("approved_by");
    expect(issues(oracle().replace("https://", "ftp://"))).toContain("approved_in");
    expect(issues(oracle().replace("https://", "https:"))).toBe("approved_in");
    expect(issues(oracle().replace("rule: oracle_lock\n", ""))).toBe("rule");
  });

  it("reports text without front matter", () => {
    expect(issues("id: X-001\n")).toContain("front matter");
  });
});

describe("describeException", () => {
  it("names the id, rule, approver, date and link", () => {
    const r = parseException(oracle(), STATES);
    if (!r.ok) throw new Error("expected a valid record");
    expect(describeException(r.value)).toBe(
      "X-001 (oracle_lock, approved by A person on 2024-02-29, https://example.invalid/card)",
    );
  });
});
