import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { securityFindings } from "../../../src/report/security.js";

let root: string;
let folder: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "spl-report-security-"));
  folder = join(root, ".sprint", "sprints");
  mkdirSync(folder, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const block = (id: string) =>
  `---\nsecurity_review: { range: 75d1494..ecb6e55, findings: [{ id: ${id}, severity: low, status: open, exploitable: false }] }\n---\n`;

describe("securityFindings", () => {
  it("leaves out a broken file that never names the block, and names one that does", () => {
    writeFileSync(join(folder, "sprint-01.md"), "no front matter\n");
    expect(securityFindings(root, 1)).toEqual({ rows: [], problems: [] });
    writeFileSync(join(folder, "sprint-02.md"), "---\nsecurity_review: {\n---\n");
    const { rows, problems } = securityFindings(root, 1);
    expect(rows).toEqual([]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^\.sprint\/sprints\/sprint-02\.md: security_review: /);
  });

  it("counts a block whose key is written with an escape", () => {
    const text = block("F2-1").replace("security_review", '"security\\x5freview"');
    expect(text).not.toContain("security_review");
    writeFileSync(join(folder, "sprint-02.md"), text);
    const { rows, problems } = securityFindings(root, 2);
    expect(problems).toEqual([]);
    expect(rows.find((r) => r.severity === "low")).toMatchObject({ recorded: 1, open: 1 });
  });

  it("prints the block's problems like the check does", () => {
    const text = block("F2-1").replace("status:", '"a\\n::b\\e": 1, status:');
    writeFileSync(join(folder, "sprint-02.md"), text);
    const [problem = ""] = securityFindings(root, 2).problems;
    expect(problem).toMatch(/F2-1.*a\?/);
    expect(problem).not.toMatch(/\p{Cc}|::/u);
  });

  it("names two files for one sprint and counts neither", () => {
    writeFileSync(join(folder, "sprint-2.md"), block("F2-1"));
    writeFileSync(join(folder, "sprint-02.md"), block("F2-1"));
    writeFileSync(join(folder, "sprint-03.md"), block("F3-1"));
    const { rows, problems } = securityFindings(root, 3);
    expect(problems).toHaveLength(2);
    expect(problems.join("\n")).toMatch(/sprint-02\.md.*same sprint\n.*sprint-2\.md.*same sprint/);
    expect(rows.find((r) => r.severity === "low")?.open).toBe(1);
  });

  it("names a folder in a sprint file's place and still counts the others", () => {
    mkdirSync(join(folder, "sprint-01.md"));
    writeFileSync(join(folder, "sprint-02.md"), block("F2-1"));
    const { rows, problems } = securityFindings(root, 3);
    expect(problems).toEqual([
      ".sprint/sprints/sprint-01.md: security_review: must be a regular file",
    ]);
    expect(rows.find((r) => r.severity === "low")).toEqual({ severity: "low", fixed: 0, open: 1 });
  });
});
