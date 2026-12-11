// Strict acceptance tests for S-054 (ADR 0008), added by the clean-context review of PR #214,
// round 1. The locked tests let through three mutants that break an acceptance criterion:
//   - AC1: an `if:` on the judge's hash-check step that is false on `pull_request` (for example
//     `if: github.event_name == 'push'`) skips the check, so spl-gates judges any downloaded report.
//     S-054's file runs that step's script directly, and S-022's and S-024's job simulators honour
//     the `if:` and skip it, so every locked and strict test still passed.
//   - AC1: a check that compares only a prefix of the two values (`${got:0:8}`) passes a report
//     whose SHA-256 differs from the published one after that prefix: the locked tests compare two
//     reports whose hashes differ from the first digit.
//   - AC2: `spl check pr` with git's rename detection on (no `--no-renames`) lists only the new
//     name of a renamed file, so a renamed `.nvmrc` or a renamed setup file that the base's config
//     lists is not named, and the pull request passes without the label.
// Each test asserts only what the criteria already require.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const CLI = resolve("dist/cli.js");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s054c-"));
  dirs.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

// ---------------------------------------------------------------------------------------------
// AC1: the judge's hash check runs on every pull_request run
// ---------------------------------------------------------------------------------------------

interface Step {
  uses?: string;
  if?: unknown;
  env?: Record<string, string>;
  run?: string;
  with?: Record<string, unknown>;
}
interface Job {
  outputs?: Record<string, string>;
  steps?: Step[];
}

/** The test job, the judge, the `needs` key of the published hash, and the judge's step that reads it. */
function hashCheck(): { tests: Job; gate: Job; key: string; step: Step } {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"));
  const jobs = Object.entries(ci.jobs as Record<string, Job>);
  const tests = jobs.filter(([, j]) =>
    (j.steps ?? []).some((s) => s.uses?.startsWith("actions/upload-artifact@")),
  );
  const gates = jobs.filter(([, j]) => (j.steps ?? []).some((s) => s.uses === "./action"));
  expect(tests.length).toBe(1);
  expect(gates.length).toBe(1);
  const [testsId, testsJob] = tests[0] as [string, Job];
  const gate = (gates[0] as [string, Job])[1];
  const outputs = Object.keys(testsJob.outputs ?? {});
  expect(outputs.length).toBe(1);
  const key = `needs.${testsId}.outputs.${outputs[0]}`;
  const readers = (gate.steps ?? []).filter((s) =>
    Object.values(s.env ?? {}).some((v) => String(v).includes(key)),
  );
  expect(readers.length).toBe(1);
  return { tests: testsJob, gate, key, step: readers[0] as Step };
}

/** Replaces each `${{ expr }}` by `ctx[expr]`; an expression `ctx` lacks throws. */
function interpolate(text: unknown, ctx: Record<string, string>): string {
  return String(text ?? "").replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_m, expr: string) => {
    if (!(expr in ctx)) throw new Error(`unsupported expression: ${expr}`);
    return ctx[expr] as string;
  });
}

/** Runs the judge's hash check, as bash, on a downloaded `report` with the published `value`. */
function runCheck(report: string, value: string): { code: number; out: string } {
  const { tests, gate, key, step } = hashCheck();
  const runnerTemp = temp();
  const workspace = temp();
  const ctx: Record<string, string> = {
    "runner.temp": runnerTemp,
    "github.workspace": workspace,
    [key]: value,
  };
  const download = (gate.steps ?? []).find((s) => s.uses?.startsWith("actions/download-artifact@"));
  const upload = (tests.steps ?? []).find((s) => s.uses?.startsWith("actions/upload-artifact@"));
  const folder = resolve(workspace, interpolate(download?.with?.path, ctx));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, basename(String(upload?.with?.path ?? "").trim())), report);
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: runnerTemp,
    RUNNER_TEMP: runnerTemp,
    GITHUB_WORKSPACE: workspace,
  };
  for (const [k, v] of Object.entries(step.env ?? {})) env[k] = interpolate(v, ctx);
  const script = join(runnerTemp, "step.sh");
  writeFileSync(script, interpolate(step.run, ctx));
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", script], {
    cwd: workspace,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

describe("S-054 AC1 (strict): spl-gates cannot skip its check of the report's hash", () => {
  it("the step that reads the published hash has no `if:` that a pull_request run can make false", () => {
    const { step } = hashCheck();
    const cond = String(step.if ?? "")
      .replace(/^\s*\$\{\{|\}\}\s*$/g, "")
      .trim();
    // No condition, or one that holds whenever the earlier steps passed.
    expect(["", "success()", "always()", "!cancelled()", "! cancelled()"], cond).toContain(cond);
  });

  it("fails when the published value differs from the report's SHA-256 in one digit only", () => {
    const report = '{"testResults": [{"name": "a"}]}\n';
    const hash = createHash("sha256").update(report).digest("hex");
    expect(runCheck(report, hash).code).toBe(0);
    const flip = (c: string) => (c === "0" ? "1" : "0");
    for (const at of [0, 8, 32, 63]) {
      const value = `${hash.slice(0, at)}${flip(hash[at] as string)}${hash.slice(at + 1)}`;
      const r = runCheck(report, value);
      expect(r.code, `digit ${at}`).not.toBe(0);
      expect(r.out, `digit ${at}`).toContain(hash);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC2: a renamed trusted file is named by its old name
// ---------------------------------------------------------------------------------------------

function commit(dir: string, subject: string, changes: Record<string, string | null>) {
  for (const [path, content] of Object.entries(changes)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  git(dir, "add", "-A", "--", ...Object.keys(changes));
  git(dir, "commit", "-q", "--allow-empty", "-m", subject);
}

const WORKFLOW = [
  "version: 1",
  "states:",
  "  - id: backlog",
  "transitions: []",
  "gates:",
  "  dor:",
  "    description: Ready.",
  "oracle:",
  "  protected_paths:",
  '    - "tests/acceptance/**"',
  "limits:",
  "  max_pr_changed_lines: 600",
  "",
].join("\n");

const STORY = [
  "---",
  "id: S-901",
  'title: "Fixture S-901"',
  "epic: E1",
  "status: in_progress",
  "risk: low",
  "scope:",
  '  include: ["src/**"]',
  "---",
  "",
  "## Acceptance criteria",
  "",
  "- **AC1.** Given a, When b, Then c.",
  "",
].join("\n");

const CONFIG = [
  'import { defineConfig } from "vitest/config";',
  "",
  "export default defineConfig({",
  "  test: {",
  '    include: ["tests/**/*.test.ts"],',
  '    setupFiles: ["tests/setup/alpha.ts"],',
  "  },",
  "});",
  "",
].join("\n");

const ALPHA = "export const alphaSetup = 'the setup file that the base configuration lists';\n";

function repo(): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/stories/S-901.md": STORY,
    "vitest.config.ts": CONFIG,
    "tests/setup/alpha.ts": ALPHA,
    ".nvmrc": "22\n",
    "src/code.ts": "export const one = 1;\n",
  });
  git(dir, "checkout", "-q", "-b", "topic");
  return dir;
}

function checkPr(dir: string): { code: number; out: string } {
  const event = join(temp(), "event.json");
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "S-901: a change",
        body: "",
        labels: [],
        base: { sha: git(dir, "rev-parse", "main").trim() },
        head: { sha: git(dir, "rev-parse", "HEAD").trim() },
      },
    }),
  );
  const r = spawnSync(process.execPath, [CLI, "check", "pr", "--dir", dir, "--event", event], {
    encoding: "utf8",
    env: { ...GIT_ENV, GITHUB_ACTIONS: "true" },
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** Whether a line outside the size gate's lines names `needle`. */
function names(out: string, needle: string): boolean {
  let inSize = false;
  for (const line of out.split("\n")) {
    if (/^\S/.test(line)) inSize = /^[✓✗!] size:/.test(line);
    if (!inSize && line.includes(needle)) return true;
  }
  return false;
}

describe("S-054 AC2 (strict): a renamed trusted file is named by its old name", () => {
  it("fails and names .nvmrc when the pull request renames it", () => {
    const dir = repo();
    commit(dir, "feat(S-901): rename", { ".nvmrc": null, ".node-version": "22\n" });
    const r = checkPr(dir);
    expect(r.code, r.out).toBe(1);
    expect(names(r.out, '".nvmrc"'), r.out).toBe(true);
  });

  it("fails and names a setup file of the base's config when the pull request renames it", () => {
    const dir = repo();
    commit(dir, "feat(S-901): rename", {
      "tests/setup/alpha.ts": null,
      "tests/setup/alpha-moved.ts": ALPHA,
    });
    const r = checkPr(dir);
    expect(r.code, r.out).toBe(1);
    expect(names(r.out, '"tests/setup/alpha.ts"'), r.out).toBe(true);
  });
});
