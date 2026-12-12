// Acceptance tests for S-054: the pull request judge checks the locked-tests report against a hash
// that the test job publishes, and names changes to the files and keys it trusts.
// Locked oracle: do not edit after the spec commit.
//
// AC1 reads `.github/workflows/ci.yml`, as S-024's and S-046's tests do. The test job is the job
// with `actions/upload-artifact`, the judge is the job with `uses: ./action`. The test job's one
// output names a step's output; that step runs here in bash, as the runner would, with
// RUNNER_TEMP and GITHUB_OUTPUT set. The judge's step that reads `needs.<test job>.outputs.<name>`
// runs with that value. Expressions are limited to `runner.temp`, `github.workspace` and that
// `needs` value; any other throws, so that a step cannot lean on a value this file does not give.
//
// AC2 and AC3 build a temp git repository offline (main: the base commit; topic: the pull
// request's commits) and run `node dist/cli.js check pr` with a `pull_request` event payload, and
// `node dist/cli.js check tests` with a Vitest JSON report. The checks rest on exit codes and on
// which paths and keys appear in the output, never on the wording of a message.
//
// Decisions pinned here (see the story Notes):
//   - AC2's label is `judge-change-approved`; `oracle-change-approved` does not stand in for it;
//     with the label the check passes and still names each change;
//   - AC2 names workflow.yaml keys one level below `oracle`, `limits` and `gates`, so that an
//     unchanged sibling key is not named;
//   - AC3 compares the head with the merge base, under the base's `include`.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const CLI = resolve("dist/cli.js");
const LABEL = "judge-change-approved";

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

function temp(prefix = "spl-s054-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// ---------------------------------------------------------------------------------------------
// AC1: the report's hash, published by the test job and checked by the judge
// ---------------------------------------------------------------------------------------------

interface Step {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  shell?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "working-directory"?: string;
}
interface Job {
  needs?: string | string[];
  outputs?: Record<string, string>;
  steps?: Step[];
}

function jobs(): Record<string, Job> {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"));
  return ci.jobs as Record<string, Job>;
}

function findJob(test: (job: Job) => boolean): [string, Job] {
  const found = Object.entries(jobs()).filter(([, job]) => test(job));
  expect(found.length).toBe(1);
  return found[0] as [string, Job];
}

const testsJob = () =>
  findJob((job) => (job.steps ?? []).some((s) => s.uses?.startsWith("actions/upload-artifact@")));
const gateJob = () => findJob((job) => (job.steps ?? []).some((s) => s.uses === "./action"));

/** Replaces each `${{ expr }}` by `ctx[expr]`; an expression `ctx` lacks throws. */
function interpolate(text: unknown, ctx: Record<string, string>): string {
  return String(text ?? "").replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_m, expr: string) => {
    if (!(expr in ctx)) throw new Error(`unsupported expression: ${expr}`);
    return ctx[expr] as string;
  });
}

/** The test job's one output: its name and the step id and step output it reads. */
function published(): { job: string; output: string; step: string; stepOutput: string } {
  const [id, job] = testsJob();
  const entries = Object.entries(job.outputs ?? {});
  expect(entries.length).toBe(1);
  const [[output, value]] = entries as [[string, string]];
  const m = /^\$\{\{\s*steps\.([\w-]+)\.outputs\.([\w-]+)\s*\}\}$/.exec(String(value).trim());
  expect(m, String(value)).not.toBeNull();
  return { job: id, output, step: m?.[1] ?? "", stepOutput: m?.[2] ?? "" };
}

interface StepRun {
  code: number;
  out: string;
  /** The GITHUB_OUTPUT file's `name=value` lines. */
  outputs: Map<string, string>;
}

function runStep(step: Step, ctx: Record<string, string>, runnerTemp: string): StepRun {
  expect(step.uses).toBeUndefined();
  expect(step.shell ?? "bash").toBe("bash");
  const workspace = ctx["github.workspace"] as string;
  const outputFile = join(runnerTemp, "github-output");
  writeFileSync(outputFile, "");
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: runnerTemp,
    RUNNER_TEMP: runnerTemp,
    GITHUB_WORKSPACE: workspace,
    GITHUB_OUTPUT: outputFile,
  };
  for (const [k, v] of Object.entries(step.env ?? {})) env[k] = interpolate(v, ctx);
  const script = join(runnerTemp, "step.sh");
  writeFileSync(script, interpolate(step.run, ctx));
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", script], {
    cwd: resolve(workspace, interpolate(step["working-directory"] ?? ".", ctx)),
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  const outputs = new Map<string, string>();
  for (const line of readFileSync(outputFile, "utf8").split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) outputs.set(line.slice(0, at), line.slice(at + 1));
  }
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, outputs };
}

/** A runner: its temp folder and workspace, and the context the steps read. */
function runner(): { runnerTemp: string; ctx: Record<string, string> } {
  const runnerTemp = temp("spl-s054-rt-");
  const workspace = temp("spl-s054-ws-");
  return { runnerTemp, ctx: { "runner.temp": runnerTemp, "github.workspace": workspace } };
}

/** Runs the test job's hash step on `report` (null: no report) and returns the published value. */
function publish(report: string | null): string | undefined {
  const { job, step: stepId, stepOutput } = published();
  const steps = jobs()[job]?.steps ?? [];
  const at = steps.findIndex((s) => s.id === stepId);
  const step = steps[at] as Step;
  const { runnerTemp, ctx } = runner();
  const upload = steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
  const path = resolve(ctx["github.workspace"] as string, interpolate(upload?.with?.path, ctx));
  mkdirSync(dirname(path), { recursive: true });
  if (report !== null) writeFileSync(path, report);
  const r = runStep(step, ctx, runnerTemp);
  expect(r.code, r.out).toBe(0);
  const value = r.outputs.get(stepOutput);
  return value === "" ? undefined : value;
}

/** Runs the judge's hash check on a downloaded `report` with the published `value`. */
function check(report: string, value: string | undefined): StepRun {
  const { job, output } = published();
  const [, gate] = gateJob();
  const key = `needs.${job}.outputs.${output}`;
  const steps = gate.steps ?? [];
  const at = steps.findIndex((s) => JSON.stringify(s.env ?? {}).includes(key));
  const step = steps[at] as Step;
  const { runnerTemp, ctx } = runner();
  ctx[key] = value ?? "";
  const download = steps.find((s) => s.uses?.startsWith("actions/download-artifact@"));
  const upload = (testsJob()[1].steps ?? []).find((s) =>
    s.uses?.startsWith("actions/upload-artifact@"),
  );
  const folder = resolve(ctx["github.workspace"] as string, interpolate(download?.with?.path, ctx));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, basename(String(upload?.with?.path ?? "").trim())), report);
  return runStep(step, ctx, runnerTemp);
}

const REPORT_A = '{"testResults": [{"name": "a"}]}\n';
const REPORT_B = '{"testResults": [{"name": "b"}]}\n';

describe("S-054 AC1: the test job publishes the report's hash and the judge checks it", () => {
  it("publishes the SHA-256 of the report, from a step after the isolated one and before the upload", () => {
    const { job, step } = published();
    const steps = jobs()[job]?.steps ?? [];
    const at = steps.findIndex((s) => s.id === step);
    const isolated = steps.findIndex((s) => (s.run ?? "").includes("isolate-locked-tests.sh"));
    const upload = steps.findIndex((s) => s.uses?.startsWith("actions/upload-artifact@"));
    expect(isolated).toBeGreaterThanOrEqual(0);
    expect(at).toBeGreaterThan(isolated);
    expect(at).toBeLessThan(upload);
    expect(steps[at]?.run ?? "").not.toMatch(/\$\{\{/);
    expect(publish(REPORT_A)).toBe(sha256(REPORT_A));
    expect(publish(REPORT_B)).toBe(sha256(REPORT_B));
  });

  it("publishes no hash when the isolated step wrote no report", () => {
    expect(publish(null)).toBeUndefined();
  });

  it("the judge reads the output after the download and before ./action", () => {
    const { job, output } = published();
    const [gateId, gate] = gateJob();
    expect([gate.needs ?? []].flat()).toContain(job);
    const steps = gate.steps ?? [];
    const key = `needs.${job}.outputs.${output}`;
    const readers = steps.filter((s) => JSON.stringify(s).includes(key));
    expect(readers.length, gateId).toBe(1);
    const reader = readers[0] as Step;
    // The value reaches the script only through the step's env, never inside `run:`.
    expect(Object.values(reader.env ?? {}).some((v) => String(v).includes(key))).toBe(true);
    expect(reader.run ?? "").not.toMatch(/\$\{\{/);
    expect(reader.run ?? "").toMatch(/\{64\}/);
    const at = steps.indexOf(reader);
    expect(at).toBeGreaterThan(
      steps.findIndex((s) => s.uses?.startsWith("actions/download-artifact@")),
    );
    expect(at).toBeLessThan(steps.findIndex((s) => s.uses === "./action"));
  });

  it("passes a downloaded report whose hash is the one published, for two reports", () => {
    for (const report of [REPORT_A, REPORT_B]) {
      const r = check(report, publish(report));
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toMatch(/::error/);
    }
  });

  it("fails, naming both values, when the downloaded report is not the one hashed", () => {
    const value = publish(REPORT_A);
    const r = check(REPORT_B, value);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(sha256(REPORT_A));
    expect(r.out).toContain(sha256(REPORT_B));
    const back = check(REPORT_A, publish(REPORT_B));
    expect(back.code).not.toBe(0);
    expect(back.out).toContain(sha256(REPORT_A));
    expect(back.out).toContain(sha256(REPORT_B));
  });

  it("fails, naming the report's hash, when the output is missing", () => {
    for (const report of [REPORT_A, REPORT_B]) {
      const r = check(report, undefined);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain(sha256(report));
    }
  });

  it("fails when the output is not a SHA-256 of the report, in any case or with extra text", () => {
    for (const value of [sha256(REPORT_A).toUpperCase(), `${sha256(REPORT_A)} `, "0".repeat(64)]) {
      const r = check(REPORT_A, value);
      expect(r.code, value).not.toBe(0);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC4: ci.yml and docs/
// ---------------------------------------------------------------------------------------------

function markdown(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...markdown(path));
    else if (name.endsWith(".md")) out.push(path);
  }
  return out;
}

describe("S-054 AC4: ci.yml and docs/ say what the judge checks about the report", () => {
  it("ci.yml no longer carries S-046's known limit about the report", () => {
    const text = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(text).not.toMatch(/Known limit \(S-046\)/);
    expect(text).not.toMatch(/replace this job's report/);
    expect(text).not.toMatch(/not proof against/);
  });

  it("no file of docs/ says the report can be replaced, and one says the judge checks its SHA-256", () => {
    const files = markdown(join(ROOT, "docs"));
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/can replace the report( artifact)?/i);
    }
    const says = files.filter((file) =>
      readFileSync(file, "utf8")
        .split(/\n\s*\n/)
        .some((p) => /SHA-256/.test(p) && /spl-locked-tests/.test(p) && /spl-gates/.test(p)),
    );
    expect(says.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------------------------
// AC2 and AC3: temp repositories
// ---------------------------------------------------------------------------------------------

/** Writes (string) or deletes (null) files, then commits them with `subject`. */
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

interface WorkflowOptions {
  limit?: number;
  storyPoints?: number;
  paths?: string[];
  dorText?: string;
  ciText?: string;
  riskText?: string;
}

function workflow(o: WorkflowOptions = {}): string {
  return [
    "version: 1",
    "states:",
    "  - id: backlog",
    "  - id: in_progress",
    "transitions:",
    "  - { from: backlog, to: in_progress, gates: [] }",
    "gates:",
    "  dor:",
    `    description: ${o.dorText ?? "Ready."}`,
    "  ci_gates:",
    `    description: ${o.ciText ?? "Green."}`,
    "oracle:",
    "  protected_paths:",
    ...(o.paths ?? ["tests/acceptance/**", "tests/fixtures/locked/**"]).map((p) => `    - "${p}"`),
    "limits:",
    `  max_pr_changed_lines: ${o.limit ?? 600}`,
    `  max_story_points: ${o.storyPoints ?? 8}`,
    "risk:",
    `  note: ${o.riskText ?? "Plain."}`,
    "",
  ].join("\n");
}

function vitestConfig(setup: string, global: string, include = '["tests/**/*.test.ts"]'): string {
  return [
    'import { defineConfig } from "vitest/config";',
    "",
    "export default defineConfig({",
    "  test: {",
    `    include: ${include},`,
    `    setupFiles: ${setup},`,
    `    globalSetup: ${global},`,
    "  },",
    "});",
    "",
  ].join("\n");
}

const BASE_CONFIG = vitestConfig('["./tests/setup/alpha.ts"]', '"tests/setup/beta.ts"');

/** A repository with main (the base commit) and the branch `topic` checked out. */
function repo(base: Record<string, string> = {}): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    ".sprint/workflow.yaml": workflow(),
    ".sprint/stories/S-901.md": STORY,
    "vitest.config.ts": BASE_CONFIG,
    "tests/setup/alpha.ts": "export const alphaSetup = 1;\n",
    "tests/setup/beta.ts": "export default function () {}\n",
    "tests/setup/gamma.ts": "export const gammaHelper = 1;\n",
    ".nvmrc": "22\n",
    "src/code.ts": "export const one = 1;\n",
    ...base,
  });
  git(dir, "checkout", "-q", "-b", "topic");
  return dir;
}

interface PrRun {
  code: number;
  out: string;
}

function checkPr(dir: string, labels: string[] = [], baseSha?: string): PrRun {
  const event = join(temp("spl-s054-ev-"), "event.json");
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "S-901: a change",
        body: "",
        labels: labels.map((name) => ({ name })),
        base: { sha: baseSha ?? git(dir, "rev-parse", "main").trim() },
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

/**
 * Whether an output line names `needle`. The size gate's lines are left out: they always name
 * `limits.max_pr_changed_lines`, the limit they apply.
 */
function names(out: string, needle: string): boolean {
  let inSize = false;
  for (const line of out.split("\n")) {
    if (/^\S/.test(line)) inSize = /^[✓✗!] size:/.test(line);
    if (!inSize && line.includes(needle)) return true;
  }
  return false;
}

describe("S-054 AC2: spl check pr names changes to the files and keys the judge trusts", () => {
  it("with no such change, passes and prints only today's four gates, with no warning", () => {
    const dir = repo();
    commit(dir, "feat(S-901): code", {
      "src/code.ts": "export const one = 2;\n",
      // Not listed in setupFiles or globalSetup: not trusted.
      "tests/setup/gamma.ts": "export const gammaHelper = 2;\n",
      ".sprint/workflow.yaml": workflow({ riskText: "Changed." }),
    });
    const r = checkPr(dir);
    expect(r.code, r.out).toBe(0);
    const heads = r.out.split("\n").filter((l) => /^[✓✗!] /.test(l));
    expect(heads.map((l) => l.split(":")[0])).toEqual([
      "✓ oracle",
      "✓ size",
      "✓ story",
      "✓ workflow",
    ]);
    expect(r.out).not.toMatch(/::warning|::error/);
    for (const word of ["gamma", "vitest.config", ".nvmrc", "risk", "note"]) {
      expect(names(r.out, word), word).toBe(false);
    }
  });

  it("fails and names a changed vitest.config.ts, and a vitest.config.mjs the head adds", () => {
    const dir = repo();
    commit(dir, "feat(S-901): config", {
      "vitest.config.ts": BASE_CONFIG.replace("export default", "// tuned\nexport default"),
    });
    const r = checkPr(dir);
    expect(r.code).toBe(1);
    expect(names(r.out, "vitest.config.ts")).toBe(true);
    for (const word of ["alpha", "beta", ".nvmrc", "max_pr"])
      expect(names(r.out, word), word).toBe(false);

    const other = repo();
    commit(other, "feat(S-901): another config", {
      "vitest.config.mjs": "export default { test: {} };\n",
    });
    const r2 = checkPr(other);
    expect(r2.code).toBe(1);
    expect(names(r2.out, "vitest.config.mjs")).toBe(true);
    expect(names(r2.out, "vitest.config.ts")).toBe(false);
  });

  it("fails and names a changed setupFiles entry of the base's config, and nothing else", () => {
    const dir = repo();
    commit(dir, "feat(S-901): setup", { "tests/setup/alpha.ts": "export const alphaSetup = 2;\n" });
    const r = checkPr(dir);
    expect(r.code).toBe(1);
    expect(names(r.out, "tests/setup/alpha.ts")).toBe(true);
    for (const word of ["beta", "gamma", "vitest.config"])
      expect(names(r.out, word), word).toBe(false);
  });

  it("fails and names a changed globalSetup entry of the base's config, and nothing else", () => {
    const dir = repo();
    commit(dir, "feat(S-901): global setup", {
      "tests/setup/beta.ts": "export default () => {};\n",
    });
    const r = checkPr(dir);
    expect(r.code).toBe(1);
    expect(names(r.out, "tests/setup/beta.ts")).toBe(true);
    for (const word of ["alpha", "gamma", "vitest.config"])
      expect(names(r.out, word), word).toBe(false);
  });

  it("names a setup file that only the head's config lists, and one that the head deletes", () => {
    const dir = repo();
    commit(dir, "feat(S-901): new setup", {
      "vitest.config.ts": vitestConfig('["tests/setup/delta.ts"]', '["tests/setup/beta.ts"]'),
      "tests/setup/delta.ts": "export const deltaSetup = 1;\n",
      "tests/setup/alpha.ts": null,
    });
    const r = checkPr(dir);
    expect(r.code).toBe(1);
    for (const word of ["tests/setup/delta.ts", "tests/setup/alpha.ts", "vitest.config.ts"]) {
      expect(names(r.out, word), word).toBe(true);
    }
    expect(names(r.out, "tests/setup/beta.ts")).toBe(false);
  });

  it("fails and names a changed .nvmrc", () => {
    const dir = repo();
    commit(dir, "feat(S-901): node", { ".nvmrc": "24\n" });
    const r = checkPr(dir);
    expect(r.code).toBe(1);
    expect(names(r.out, ".nvmrc")).toBe(true);
    expect(names(r.out, "vitest.config")).toBe(false);
  });

  it("fails and names each changed limits, oracle or gates key, never an unchanged sibling", () => {
    const cases: [WorkflowOptions, string, string[]][] = [
      [
        { limit: 700 },
        "max_pr_changed_lines",
        ["max_story_points", "protected_paths", "dor", "ci_gates"],
      ],
      [{ storyPoints: 13 }, "max_story_points", ["max_pr_changed_lines", "protected_paths"]],
      [
        { paths: ["tests/acceptance/**", "tests/fixtures/locked/**", "tests/golden/**"] },
        "protected_paths",
        ["max_pr_changed_lines", "dor", "ci_gates"],
      ],
      [{ dorText: "Ready now." }, "dor", ["ci_gates", "max_pr_changed_lines", "protected_paths"]],
      [{ ciText: "All green." }, "ci_gates", ["max_pr_changed_lines", "protected_paths"]],
    ];
    for (const [options, named, others] of cases) {
      const dir = repo();
      commit(dir, "feat(S-901): workflow", { ".sprint/workflow.yaml": workflow(options) });
      const r = checkPr(dir);
      expect(r.code, named).toBe(1);
      expect(names(r.out, named), `${named}\n${r.out}`).toBe(true);
      for (const word of others) expect(names(r.out, word), `${named}: ${word}`).toBe(false);
      expect(names(r.out, "note"), named).toBe(false);
    }
  });

  it("passes with the label, still naming each change; oracle-change-approved does not stand in", () => {
    const dir = repo();
    commit(dir, "feat(S-901): several", {
      ".nvmrc": "24\n",
      "tests/setup/beta.ts": "export default () => {};\n",
      ".sprint/workflow.yaml": workflow({ limit: 500 }),
    });
    const labelled = checkPr(dir, [LABEL]);
    expect(labelled.code, labelled.out).toBe(0);
    for (const word of [".nvmrc", "tests/setup/beta.ts", "max_pr_changed_lines"]) {
      expect(names(labelled.out, word), word).toBe(true);
    }
    expect(checkPr(dir, ["oracle-change-approved"]).code).toBe(1);
    expect(checkPr(dir, [`${LABEL}s`, "approved"]).code).toBe(1);
    expect(checkPr(dir).code).toBe(1);
  });

  it("with the label, still fails quickly on a protected path of a bad shape", () => {
    for (const shape of [
      `${"a/".repeat(40)}*/**`,
      `${"a/".repeat(40)}b`,
      "tests/acceptance/*.ts",
    ]) {
      const dir = repo();
      commit(dir, "feat(S-901): paths", {
        ".sprint/workflow.yaml": workflow({
          paths: ["tests/acceptance/**", "tests/fixtures/locked/**", shape],
        }),
      });
      const started = Date.now();
      const r = checkPr(dir, [LABEL]);
      expect(r.code, shape).toBe(1);
      expect(Date.now() - started, shape).toBeLessThan(10_000);
    }
  });

  it("fails closed, even with the label, when the base's config lists setup files it cannot read", () => {
    for (const setup of ["sharedSetup", '["tests/setup/alpha.ts", sharedSetup]']) {
      const dir = repo({ "vitest.config.ts": vitestConfig(setup, '"tests/setup/beta.ts"') });
      commit(dir, "feat(S-901): code", { "src/code.ts": "export const one = 2;\n" });
      const r = checkPr(dir, [LABEL]);
      expect(r.code, setup).toBe(1);
    }
  });

  it("fails closed, even with the label, when the head's config lists setup files it cannot read", () => {
    for (const global of ["globalList", '["tests/setup/beta.ts", ...more]']) {
      const dir = repo();
      commit(dir, "feat(S-901): config", {
        "vitest.config.ts": vitestConfig('["tests/setup/alpha.ts"]', global),
      });
      const r = checkPr(dir, [LABEL]);
      expect(r.code, global).toBe(1);
    }
  });

  it("fails closed, even with the label, when the base's config is a link", () => {
    const dir = repo();
    git(dir, "checkout", "-q", "main");
    rmSync(join(dir, "vitest.config.ts"));
    symlinkSync("tests/setup/gamma.ts", join(dir, "vitest.config.ts"));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "chore: link");
    git(dir, "checkout", "-q", "-B", "topic");
    commit(dir, "feat(S-901): code", { "src/code.ts": "export const one = 2;\n" });
    expect(checkPr(dir, [LABEL]).code).toBe(1);
  });

  it("fails closed, even with the label, when workflow.yaml does not parse on either side", () => {
    const dir = repo();
    commit(dir, "feat(S-901): broken", { ".sprint/workflow.yaml": "limits: [\n" });
    expect(checkPr(dir, [LABEL, "oracle-change-approved"]).code).toBe(1);
    const other = repo({ ".sprint/workflow.yaml": "oracle: {\n" });
    commit(other, "feat(S-901): fixed", { ".sprint/workflow.yaml": workflow() });
    expect(checkPr(other, [LABEL, "oracle-change-approved"]).code).toBe(1);
  });

  it("fails closed, even with the label, on a git error (a base commit not in the clone)", () => {
    const dir = repo();
    commit(dir, "feat(S-901): code", { "src/code.ts": "export const one = 2;\n" });
    expect(checkPr(dir, [LABEL], "d".repeat(40)).code).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
// AC3: spl check tests names the locked files that drop out
// ---------------------------------------------------------------------------------------------

const LOCKED = {
  alpha: "tests/acceptance/S-901.alpha.test.ts",
  beta: "tests/acceptance/S-901.beta.test.ts",
  gamma: "tests/acceptance/S-902.gamma.test.ts",
  delta: "tests/acceptance/S-903.delta.test.ts",
};
const testFile = (title: string) => `import { it } from "vitest";\nit("${title}", () => {});\n`;

function testsRepo(): string {
  return repo({
    [LOCKED.alpha]: testFile("alpha one"),
    [LOCKED.beta]: testFile("beta one"),
    [LOCKED.gamma]: testFile("gamma one"),
  });
}

/** A Vitest JSON report in which each of `files` passed its one test. */
function report(dir: string, files: string[]): string {
  const path = join(temp("spl-s054-rep-"), "report.json");
  const titles: Record<string, string> = {
    [LOCKED.alpha]: "alpha one",
    [LOCKED.beta]: "beta one",
    [LOCKED.gamma]: "gamma one",
    [LOCKED.delta]: "delta one",
  };
  writeFileSync(
    path,
    JSON.stringify({
      testResults: files.map((f) => ({
        name: join(dir, f),
        status: "passed",
        assertionResults: [{ title: titles[f], status: "passed", ancestorTitles: [] }],
      })),
    }),
  );
  return path;
}

function checkTests(dir: string, files: string[], baseSha?: string): PrRun {
  const base = baseSha ?? git(dir, "rev-parse", "main").trim();
  const head = git(dir, "rev-parse", "HEAD").trim();
  const args = ["check", "tests", "--report", report(dir, files), "--base", base, "--head", head];
  const r = spawnSync(process.execPath, [CLI, ...args, "--dir", dir], {
    encoding: "utf8",
    env: GIT_ENV,
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

describe("S-054 AC3: spl check tests names the locked test files that drop out", () => {
  it("fails and names a locked file that the head deletes, and no other", () => {
    const dir = testsRepo();
    commit(dir, "feat(S-901): drop", { [LOCKED.beta]: null });
    const r = checkTests(dir, [LOCKED.alpha, LOCKED.gamma]);
    expect(r.code).toBe(1);
    expect(names(r.out, LOCKED.beta)).toBe(true);
    expect(names(r.out, LOCKED.alpha)).toBe(false);
    expect(names(r.out, LOCKED.gamma)).toBe(false);
  });

  it("fails and names a locked file that the head renames out of the base's include", () => {
    const dir = testsRepo();
    commit(dir, "feat(S-901): rename", {
      [LOCKED.gamma]: null,
      "tests/acceptance/S-902.gamma.test.ts.off": testFile("gamma one"),
    });
    const r = checkTests(dir, [LOCKED.alpha, LOCKED.beta]);
    expect(r.code).toBe(1);
    expect(names(r.out, LOCKED.gamma)).toBe(true);
    expect(names(r.out, LOCKED.alpha)).toBe(false);
    expect(names(r.out, LOCKED.beta)).toBe(false);
  });

  it("names every file that drops out when several do", () => {
    const dir = testsRepo();
    commit(dir, "feat(S-901): drop two", { [LOCKED.alpha]: null, [LOCKED.gamma]: null });
    const r = checkTests(dir, [LOCKED.beta]);
    expect(r.code).toBe(1);
    expect(names(r.out, LOCKED.alpha)).toBe(true);
    expect(names(r.out, LOCKED.gamma)).toBe(true);
    expect(names(r.out, LOCKED.beta)).toBe(false);
  });

  it("uses the base's include: the head's own config cannot drop a file", () => {
    const dir = testsRepo();
    commit(dir, "feat(S-901): narrower", {
      "vitest.config.ts": vitestConfig(
        '["./tests/setup/alpha.ts"]',
        '"tests/setup/beta.ts"',
        '["tests/**/S-901.*.test.ts"]',
      ),
    });
    const all = [LOCKED.alpha, LOCKED.beta, LOCKED.gamma];
    const r = checkTests(dir, all);
    expect(r.code, r.out).toBe(0);
    expect(names(r.out, LOCKED.gamma)).toBe(false);
  });

  it("passes, naming no file, when the head keeps every locked file or adds one", () => {
    const dir = testsRepo();
    commit(dir, "test(S-903): add", { [LOCKED.delta]: testFile("delta one") });
    const r = checkTests(dir, [LOCKED.alpha, LOCKED.beta, LOCKED.gamma, LOCKED.delta]);
    expect(r.code, r.out).toBe(0);
    for (const f of Object.values(LOCKED)) expect(names(r.out, f), f).toBe(false);
  });

  it("fails closed when the head shares no history with the base", () => {
    const dir = testsRepo();
    git(dir, "checkout", "-q", "--orphan", "lonely");
    git(dir, "rm", "-q", "-r", "--cached", ".");
    for (const name of readdirSync(dir))
      if (name !== ".git") rmSync(join(dir, name), { recursive: true });
    commit(dir, "chore: lonely", {
      ".sprint/workflow.yaml": workflow(),
      ".sprint/stories/S-901.md": STORY,
      "vitest.config.ts": BASE_CONFIG,
      [LOCKED.alpha]: testFile("alpha one"),
      [LOCKED.beta]: testFile("beta one"),
      [LOCKED.gamma]: testFile("gamma one"),
    });
    expect(existsSync(join(dir, LOCKED.alpha))).toBe(true);
    const r = checkTests(dir, [LOCKED.alpha, LOCKED.beta, LOCKED.gamma]);
    expect(r.code).toBe(1);
  });
});
