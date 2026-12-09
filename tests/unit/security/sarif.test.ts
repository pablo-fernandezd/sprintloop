import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkSarif } from "../../../src/security/sarif.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function folder(doc: unknown): string {
  const d = mkdtempSync(join(tmpdir(), "spl-sarif-"));
  dirs.push(d);
  writeFileSync(join(d, "x.sarif"), JSON.stringify(doc));
  return d;
}
const run = (sev: unknown, results: unknown[]) => ({
  version: "2.1.0",
  runs: [
    {
      tool: { driver: { rules: [{ id: "r", properties: { "security-severity": sev } }] } },
      results,
    },
  ],
});

describe("checkSarif", () => {
  it("passes a run with no results", () => {
    expect(checkSarif(folder(run("9.0", []))).failures).toBe(0);
  });
  it("fails a severity that is not a number", () => {
    expect(() => checkSarif(folder(run("high", [{ ruleId: "r" }])))).toThrow(/not a number/);
  });
  it("finds the rule through result.rule.id when ruleId is missing", () => {
    expect(checkSarif(folder(run("8.0", [{ rule: { id: "r" } }]))).failures).toBe(1);
  });
});
