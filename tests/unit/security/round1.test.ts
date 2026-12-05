// Round 1 review fixes of S-043 (#149).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { severeAdvisories } from "../../../src/security/audit.js";
import { printable } from "../../../src/security/common.js";
import { checkSarif } from "../../../src/security/sarif.js";
import { checkSecrets, scanDiff } from "../../../src/security/secrets.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), "spl-r1-"));
  dirs.push(d);
  return d;
}
const token = `${"gh"}p_${"Q1w2".repeat(9)}`;

describe("allowlist YAML problems", () => {
  it("fail without quoting the allowlist on stdout or stderr", () => {
    const d = temp();
    writeFileSync(join(d, "allow.yaml"), 'allow: []\nx: !!foo "SECRETVALUE123"\n');
    writeFileSync(join(d, "report.json"), '{"auditReportVersion":2,"vulnerabilities":{}}');
    const r = spawnSync(
      process.execPath,
      [
        resolve("dist/cli.js"),
        "security",
        "audit",
        "--report",
        join(d, "report.json"),
        "--allowlist",
        join(d, "allow.yaml"),
      ],
      { encoding: "utf8" },
    );
    expect(r.status).toBe(1);
    expect(`${r.stdout}${r.stderr}`).not.toContain("SECRETVALUE");
    expect(`${r.stdout}${r.stderr}`).toMatch(/line 2/);
  });
});

describe("printable", () => {
  it("breaks both workflow command forms in a file name", () => {
    const d = temp();
    const text = `diff --git a/x b/x\n--- a/x\n+++ b/src/x##[warning]forged::add-mask::y\n@@ -0,0 +1 @@\n+${token}\n`;
    writeFileSync(join(d, "pr.diff"), text);
    const line = checkSecrets(join(d, "pr.diff")).lines[0] ?? "";
    const shown = printable(line);
    expect(shown).not.toContain("##[");
    expect(shown).not.toContain("::");
    expect(shown.replace(/⁠/g, "")).toContain("src/x##[warning]forged::add-mask::y");
  });
});

describe("unexpected severities", () => {
  const via = (severity: string) => ({
    name: "a",
    severity,
    url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc",
  });
  it("refuse an audit severity outside npm's five levels", () => {
    const r = {
      auditReportVersion: 2,
      vulnerabilities: { a: { severity: "High", via: [via("High")] } },
    };
    expect(() => severeAdvisories(r)).toThrow();
    const r2 = {
      auditReportVersion: 2,
      vulnerabilities: { a: { severity: "low", via: [via("severe")] } },
    };
    expect(() => severeAdvisories(r2)).toThrow();
  });
  for (const sev of ["", null, "7,5", "high"]) {
    it(`refuse a SARIF security-severity of ${JSON.stringify(sev)}`, () => {
      const d = temp();
      const doc = {
        version: "2.1.0",
        runs: [
          {
            tool: { driver: { rules: [{ id: "r", properties: { "security-severity": sev } }] } },
            results: [{ ruleId: "r" }],
          },
        ],
      };
      writeFileSync(join(d, "x.sarif"), JSON.stringify(doc));
      expect(() => checkSarif(d)).toThrow(/not a number/);
    });
  }
});

describe("diff parser fixes", () => {
  it("drops the tab git adds after a path with a space", () => {
    const text = `diff --git a/a b.txt b/a b.txt\n--- a/a b.txt\t\n+++ b/a b.txt\t\n@@ -0,0 +1 @@\n+${token}\n`;
    expect(scanDiff(text)[0]?.file).toBe("a b.txt");
  });
  it("fails a hunk that has no file", () => {
    expect(() => scanDiff(`diff --git a/x b/x\n@@ -0,0 +1 @@\n+${token}\n`)).toThrow();
  });
  it("gives npm's own message when the report is an error", () => {
    const r = { message: "request to registry failed", error: { code: "ENOTFOUND" } };
    expect(() => severeAdvisories(r)).toThrow(/ENOTFOUND request to registry failed/);
  });
});

describe("bootstrap only on a base from before the job", () => {
  it("fails a base that runs spl-security but has no src/security", () => {
    const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
    const step = (ci.jobs.security.steps as { run?: string }[]).find((s) =>
      /SPL_CLI=/.test(s.run ?? ""),
    );
    const root = temp();
    const ws = join(root, "ws");
    for (const d of ["base/src", "base/.github/workflows", "head/src/security"])
      mkdirSync(join(ws, d), { recursive: true });
    writeFileSync(
      join(ws, "base/.github/workflows/ci.yml"),
      "jobs:\n  security:\n    name: spl-security\n",
    );
    writeFileSync(join(root, "env"), "");
    writeFileSync(join(root, "step.sh"), step?.run ?? "exit 0");
    const r = spawnSync(
      "bash",
      ["--noprofile", "--norc", "-eo", "pipefail", join(root, "step.sh")],
      {
        cwd: ws,
        encoding: "utf8",
        env: {
          PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
          RUNNER_TEMP: root,
          GITHUB_ENV: join(root, "env"),
        },
      },
    );
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain("::error");
    expect(readFileSync(join(root, "env"), "utf8")).not.toContain("SPL_CLI");
  });
});
