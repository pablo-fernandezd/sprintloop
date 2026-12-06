import { describe, expect, it } from "vitest";
import { isDate, parseAllowlist, severeAdvisories } from "../../../src/security/audit.js";

const via = (name: string, severity: string, id = "GHSA-aaaa-bbbb-cccc") => ({
  name,
  severity,
  title: "t",
  url: `https://github.com/advisories/${id}`,
});

describe("isDate", () => {
  it("accepts real dates only", () => {
    expect(isDate("2028-02-29")).toBe(true);
    expect(isDate("2027-02-29")).toBe(false);
    expect(isDate("2027-1-01")).toBe(false);
  });
});

describe("parseAllowlist", () => {
  const entry =
    "{package: p, advisory: GHSA-aaaa-bbbb-cccc, reason: r, owner: o, expires: 2027-01-01}";
  it("reads an empty list and a full entry", () => {
    expect(parseAllowlist("allow: []\n")).toEqual([]);
    expect(parseAllowlist(`allow:\n  - ${entry}\n`)[0]?.owner).toBe("o");
  });
  it("refuses a number where a string belongs, and a list at the top", () => {
    expect(() =>
      parseAllowlist(`allow:\n  - ${entry.replace("owner: o", "owner: 7")}\n`),
    ).toThrow();
    expect(() => parseAllowlist("- allow\n")).toThrow();
  });
});

describe("severeAdvisories", () => {
  const report = (vulnerabilities: Record<string, unknown>) => ({
    auditReportVersion: 2,
    vulnerabilities,
  });
  it("traces a package that is vulnerable through another one", () => {
    const r = report({
      a: { severity: "high", via: [via("a", "high")] },
      b: { severity: "high", via: ["a"] },
    });
    expect(severeAdvisories(r).map((x) => x.pkg)).toEqual(["a"]);
  });
  it("fails a cycle of high packages with no advisory", () => {
    const r = report({ a: { severity: "high", via: ["b"] }, b: { severity: "high", via: ["a"] } });
    expect(() => severeAdvisories(r)).toThrow(/no such advisory/);
  });
  it("keeps one advisory reported on two packages once", () => {
    const r = report({
      a: { severity: "critical", via: [via("a", "critical")] },
      b: { severity: "critical", via: [via("a", "critical"), "a"] },
    });
    expect(severeAdvisories(r)).toHaveLength(1);
  });
});
