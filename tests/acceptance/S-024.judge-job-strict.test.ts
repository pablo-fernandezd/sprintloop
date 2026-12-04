// Reviewer strict tests for S-024 (second-model review, ADR 0008). Not the story's writer.
// Mutants that the locked S-024 tests let through, each of which breaks a criterion:
//   M1. `continue-on-error: true` on the action's report-check step or its `check pr` step: the
//       job passes whatever those steps do (AC3 fails open). The locked harness stops at the first
//       non-zero step and ignores the key.
//   M2. `continue-on-error: true` (or an `if` with failure()) on any step of the judging job
//       (the base-action copy, the download): same effect for AC3.
//   M3. `working-directory` of an action or judging step set to the head, or a `cd` into it before
//       `node`: a `node` call in the head checkout (AC2). The locked tests check only the
//       working folder of `npm` calls and of the judging job's own steps, not of the action's.
// Only what the criteria require is asserted.
import { readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Step {
  uses?: string;
  run?: string;
  if?: unknown;
  name?: string;
  with?: Record<string, unknown>;
  "working-directory"?: string;
  "continue-on-error"?: unknown;
}
interface Job {
  steps?: Step[];
  "continue-on-error"?: unknown;
  if?: unknown;
}

const ci = parse(readFileSync(resolve(".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const action = parse(readFileSync(resolve("action/action.yml"), "utf8")) as {
  runs: { steps: Step[] };
};
const gate = Object.values(ci.jobs).find((j) => (j.steps ?? []).some((s) => s.uses === "./action"));
const checkout = (gate?.steps ?? []).find((s) => s.uses?.startsWith("actions/checkout@"));
const head = posix.normalize(String(checkout?.with?.path ?? ""));
const judgeSteps = [...(gate?.steps ?? []), ...action.runs.steps];

describe("S-024 (strict 2): the judge's steps cannot fail open and none runs in the head", () => {
  it("finds the judging job and the head folder", () => {
    expect(gate).toBeDefined();
    expect(head).not.toBe("");
    expect(head).not.toBe(".");
  });

  it("no step of the judging job or of the action has continue-on-error, and the job has none", () => {
    expect(gate?.["continue-on-error"] ?? false).toBe(false);
    for (const s of judgeSteps) {
      const v = s["continue-on-error"];
      expect(v === undefined || v === false, JSON.stringify(s)).toBe(true);
    }
  });

  it("no step of the judging job or of the action runs only after a failure", () => {
    for (const s of judgeSteps) {
      expect(String(s.if ?? ""), JSON.stringify(s)).not.toMatch(/failure\(\)/);
    }
  });

  it("no step of the judging job or of the action runs in, or changes into, the head checkout", () => {
    for (const s of judgeSteps) {
      const wd = String(s["working-directory"] ?? "");
      expect(wd, JSON.stringify(s)).not.toMatch(/inputs\.dir/);
      if (wd !== "") expect(posix.normalize(wd.replace(/^\.\//, ""))).not.toBe(head);
      expect(String(s.run ?? ""), JSON.stringify(s)).not.toMatch(
        new RegExp(
          `\\b(cd|pushd)\\s+(-P\\s+)?["']?(\\$\\{?SPL_DIR|\\$\\{\\{\\s*inputs\\.dir|\\./)?${head}\\b`,
        ),
      );
      expect(String(s.run ?? ""), JSON.stringify(s)).not.toMatch(
        /\b(cd|pushd)\s+(-P\s+)?["']?\$\{?(SPL_DIR|\{\{\s*inputs\.dir)/,
      );
    }
  });
});
