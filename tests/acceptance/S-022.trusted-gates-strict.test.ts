// Acceptance tests for S-022, strengthened by the clean-context reviewer of PR #70 (round 1)
// under ADR 0008. Locked oracle: do not edit after the commit that adds this file.
//
// They assert only what the acceptance criteria and the story's refinement already require:
//   - AC1: the locked files are the files under the protected paths that match the test pattern
//     of the base's runner configuration. Vitest reads `./tests/**/*.test.ts` as
//     `tests/**/*.test.ts`, and a configuration whose only `include:` is not the test one (here
//     `coverage.include`) runs Vitest's default test pattern. Either way a locked test file that
//     is missing from the report must fail the check (named, when the pattern is a literal list).
//     Zero locked test files pass, with a line that says so (the refinement).
//   - AC2: the locked tests run with the setup files of the base, its `globalSetup` files
//     included, and with the runner file of the trusted source (`--config` pointing at
//     `action/vitest-locked.config.mjs` of the base checkout), not the head action's copy.
//   - Bootstrap: only a trusted `spl` without `check tests` (or a trusted source without the
//     runner file) makes the job fall back to the head's build. A base `spl` that answers
//     `spl check tests --help` with its own usage and exit 0, as the real one does, does not.
//
// AC2 and the bootstrap run a job's steps the way the runner would, as the locked S-022 tests
// do: the head checkout is the folder at the `path` of the job's first checkout, with a copy of
// `action/`, the base checkout a folder at the base checkout's `path`, `npm` a stub that logs,
// `dist/cli.js` stubs that log, and Vitest the real one. Changed for S-024 (approved by Pablo,
// 2026-12-04): the AC2 tests run the job that runs the head's tests and uploads the report, and
// the bootstrap test runs the `spl-gates` job with a report where its download step puts it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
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

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function temp(prefix = "spl-s022s-"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function write(dir: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

interface Run {
  code: number | null;
  out: string;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const token = (s: string) => new RegExp(`(?<![\\w./-])${escapeRe(s)}(?![\\w/-])`);

// ---------------------------------------------------------------------------------------------
// AC1: the base's test pattern as the runner reads it
// ---------------------------------------------------------------------------------------------

const ALPHA = "tests/acceptance/S-901.alpha.test.ts";
const BETA = "tests/acceptance/S-902.beta.test.ts";

function workflowYaml(): string {
  return [
    "version: 1",
    "oracle:",
    "  protected_paths:",
    '    - "tests/acceptance/**"',
    '    - "tests/fixtures/locked/**"',
    "limits:",
    "  max_pr_changed_lines: 600",
    "",
  ].join("\n");
}

/** A repository whose main (the base) has `baseConfig` as vitest.config.ts; HEAD is `topic`. */
function repo(baseConfig: string): { dir: string; base: string } {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  write(dir, {
    ".sprint/workflow.yaml": workflowYaml(),
    "vitest.config.ts": baseConfig,
    [ALPHA]: "// alpha\n",
    [BETA]: "// beta\n",
    "src/code.ts": "export const code = 1;\n",
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: base");
  const base = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "checkout", "-q", "-b", "topic");
  write(dir, { "src/code.ts": "export const code = 2;\n" });
  git(dir, "commit", "-q", "-am", "chore: head");
  return { dir, base };
}

const passed = (dir: string, path: string) => ({
  name: join(dir, path),
  status: "passed",
  assertionResults: [{ ancestorTitles: [], title: `${path} one`, status: "passed" }],
});

function checkTests(dir: string, base: string, testResults: unknown[]): Run {
  const file = join(temp("spl-s022s-report-"), "report.json");
  writeFileSync(file, JSON.stringify({ testResults }));
  const r = spawnSync(
    process.execPath,
    [CLI, "check", "tests", "--report", file, "--base", base, "--dir", dir],
    { encoding: "utf8", env: GIT_ENV, timeout: 60_000 },
  );
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

describe("S-022 AC1 (strict): the locked set follows the base runner's test pattern", () => {
  it("reads an include that starts with ./ as Vitest does", () => {
    const { dir, base } = repo(
      [
        'import { defineConfig } from "vitest/config";',
        'export default defineConfig({ test: { include: ["./tests/**/*.test.ts"] } });',
        "",
      ].join("\n"),
    );
    const r = checkTests(dir, base, [passed(dir, ALPHA)]);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(token(BETA));
    expect(r.out).not.toMatch(token(ALPHA));
    const all = checkTests(dir, base, [passed(dir, ALPHA), passed(dir, BETA)]);
    expect(all.code, all.out).toBe(0);
  });

  it("does not take another option's include for the test pattern", () => {
    // Vitest runs its default test pattern here: both locked files are tests.
    for (const config of [
      'export default { test: { coverage: { include: ["src/**"] } } };\n',
      'export default { optimizeDeps: { include: ["yaml"] } };\n',
    ]) {
      const { dir, base } = repo(config);
      const r = checkTests(dir, base, [passed(dir, ALPHA)]);
      expect(r.code, `${config}\n${r.out}`).toBe(1);
    }
  });

  it("passes when no locked file is a test, with a line that says so", () => {
    // The refinement: zero locked files pass; deleting locked files is the oracle gate's job.
    const { dir, base } = repo('export default { test: { include: ["tests/**/*.spec.ts"] } };\n');
    const r = checkTests(dir, base, [passed(dir, ALPHA)]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/\b(no|0|zero)\b[^\n]*locked/i);
  });
});

// ---------------------------------------------------------------------------------------------
// AC2 and the bootstrap: the spl-gates job, run like the runner would
// ---------------------------------------------------------------------------------------------

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  if?: unknown;
  shell?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
  "working-directory"?: string;
};
type Job = { steps?: Step[] } & Record<string, unknown>;

function gateJob(): Job {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"));
  const jobs = Object.values(ci.jobs as Record<string, Job>).filter((job) =>
    (job.steps ?? []).some((s) => s.uses === "./action"),
  );
  expect(jobs.length).toBe(1);
  return jobs[0] as Job;
}

const BASE_SHA = "b".repeat(40);
const HEAD_SHA = "c".repeat(40);

function evaluate(expr: string, ctx: Record<string, string>): string | boolean {
  const e = expr.trim();
  const ors = splitTop(e, "||");
  if (ors.length > 1) {
    for (const part of ors) {
      const v = evaluate(part, ctx);
      if (v !== "" && v !== false) return v;
    }
    return "";
  }
  for (const op of ["!=", "=="]) {
    const sides = splitTop(e, op);
    if (sides.length === 2) {
      const [a, b] = sides.map((s) => evaluate(s ?? "", ctx));
      return op === "==" ? a === b : a !== b;
    }
  }
  if (/^'.*'$/.test(e)) return e.slice(1, -1).replaceAll("''", "'");
  if (e === "always()" || e === "success()" || e === "!cancelled()") return true;
  if (e === "true") return true;
  if (e === "false") return false;
  if (e in ctx) return ctx[e] as string;
  throw new Error(`unsupported expression: ${e}`);
}

function splitTop(e: string, op: string): string[] {
  const out: string[] = [];
  let quote = false;
  let start = 0;
  for (let i = 0; i < e.length; i++) {
    if (e[i] === "'") quote = !quote;
    else if (!quote && e.startsWith(op, i)) {
      out.push(e.slice(start, i));
      start = i + op.length;
      i += op.length - 1;
    }
  }
  out.push(e.slice(start));
  return out;
}

function interpolate(text: unknown, ctx: Record<string, string>): string {
  return String(text ?? "").replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expr: string) =>
    String(evaluate(expr, ctx)),
  );
}

function condition(cond: unknown, ctx: Record<string, string>): boolean {
  if (cond === undefined) return true;
  if (typeof cond === "boolean") return cond;
  const text = String(cond).trim();
  const inner = /^\$\{\{([\s\S]*)\}\}$/.exec(text)?.[1] ?? text;
  const v = evaluate(inner, ctx);
  return v !== false && v !== "";
}

interface Call {
  who: string;
  file?: string;
  cwd: string;
  argv: string[];
}

interface Workspace {
  /** The head checkout. */
  workspace: string;
  basePath: string;
  log: string;
  out: string;
  code: number;
  /** The interpolated `path` of the job's upload step, when it has one. */
  uploaded?: string;
}

const calls = (w: Workspace): Call[] =>
  existsSync(w.log)
    ? readFileSync(w.log, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Call)
    : [];

/** A stub `dist/cli.js` that logs each call and answers `check tests --help` with `help`. */
function stubCli(log: string, help: string): string {
  return [
    'import { appendFileSync } from "node:fs";',
    "const argv = process.argv.slice(2);",
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ who: "cli", file: import.meta.filename, cwd: process.cwd(), argv }) + "\\n");`,
    "const [cmd, sub] = argv;",
    'if (cmd === "check" && sub === "tests") {',
    `  if (argv.includes("--help")) { process.stdout.write(${JSON.stringify(help)}); process.exit(0); }`,
    "  process.exit(0);",
    "}",
    'if (cmd === "check" && sub === "pr") process.exit(0);',
    "process.exit(1);",
    "",
  ].join("\n");
}

/** What this repository's own `spl check tests --help` prints. */
function realHelp(): string {
  const r = spawnSync(process.execPath, [CLI, "check", "tests", "--help"], { encoding: "utf8" });
  expect(r.status).toBe(0);
  expect(r.stdout).toMatch(/^Usage: .*check tests/m);
  return r.stdout;
}

interface JobOptions {
  /** The base's vitest.config.ts and other files of the base checkout. */
  baseFiles: Record<string, string>;
  /** Files of the head checkout, on top of a locked test and its runner configuration. */
  headFiles: Record<string, string>;
  /** Replaces the head action's copy of the runner file. */
  headRunner?: string;
  /** What the base's `spl check tests --help` prints (exit 0). */
  baseHelp: string;
}

/** The job that runs the head's tests and uploads the report (S-024). */
function testsJob(): Job {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"));
  const jobs = Object.values(ci.jobs as Record<string, Job>).filter((job) =>
    (job.steps ?? []).some((s) => s.uses?.startsWith("actions/upload-artifact@")),
  );
  expect(jobs.length).toBe(1);
  return jobs[0] as Job;
}

/** The uploaded file's name, as the download step writes it. */
function uploadedName(): string {
  const upload = (testsJob().steps ?? []).find((s) =>
    s.uses?.startsWith("actions/upload-artifact@"),
  );
  return basename(String(upload?.with?.path ?? "report.json").trim());
}

function runGateJob(options: JobOptions): Workspace {
  return runJob(gateJob(), options);
}

function runLockedTestsJob(options: JobOptions): Workspace {
  return runJob(testsJob(), options);
}

function runJob(job: Job, options: JobOptions): Workspace {
  const steps = job.steps ?? [];
  const baseCheckout = steps.find(
    (s) =>
      s.uses?.startsWith("actions/checkout@") &&
      /github\.event\.pull_request\.base\.sha/.test(String(s.with?.ref ?? "")),
  );
  expect(baseCheckout, "a checkout of the pull request's base commit").toBeDefined();
  const basePath = String(baseCheckout?.with?.path ?? "");
  expect(basePath).not.toBe("");

  const workspace = temp("spl-s022s-ws-");
  const runnerTemp = temp("spl-s022s-tmp-");
  const bin = temp("spl-s022s-bin-");
  const log = join(runnerTemp, "calls.log");
  const base = join(workspace, basePath);
  const firstCheckout = steps.find((s) => s.uses?.startsWith("actions/checkout@"));
  const head = join(workspace, String(firstCheckout?.with?.path ?? "."));
  cpSync(join(ROOT, "action"), join(head, "action"), { recursive: true });
  write(head, {
    "package.json": '{ "type": "module" }\n',
    "dist/cli.js": stubCli(log, realHelp()),
    ...options.headFiles,
  });
  if (options.headRunner !== undefined) {
    write(head, { "action/vitest-locked.config.mjs": options.headRunner });
  }
  symlinkSync(join(ROOT, "node_modules"), join(head, "node_modules"));
  write(base, {
    "package.json": '{ "type": "module" }\n',
    "dist/cli.js": stubCli(log, options.baseHelp),
    ...options.baseFiles,
  });
  symlinkSync(join(ROOT, "node_modules"), join(base, "node_modules"));
  cpSync(join(ROOT, "action"), join(base, "action"), { recursive: true });
  write(bin, {
    npm: `#!/usr/bin/env bash\nnode -e 'require("node:fs").appendFileSync(process.argv[1], JSON.stringify({ who: "npm", cwd: process.cwd(), argv: process.argv.slice(2) }) + "\\n")' ${JSON.stringify(log)} "$@"\n`,
  });
  spawnSync("chmod", ["+x", join(bin, "npm")]);
  const eventPath = join(runnerTemp, "event.json");
  writeFileSync(
    eventPath,
    JSON.stringify({
      pull_request: { number: 1, base: { sha: BASE_SHA }, head: { sha: HEAD_SHA } },
    }),
  );

  const ctx: Record<string, string> = {
    "github.workspace": workspace,
    "github.event_name": "pull_request",
    "github.event.pull_request.base.sha": BASE_SHA,
    "github.event.pull_request.head.sha": HEAD_SHA,
    "runner.temp": runnerTemp,
  };
  const baseEnv: Record<string, string> = {
    PATH: `${isolationStubs(bin)}:${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: runnerTemp,
    CI: "true",
    GITHUB_WORKSPACE: workspace,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_EVENT_NAME: "pull_request",
    RUNNER_TEMP: runnerTemp,
    GITHUB_OUTPUT: join(runnerTemp, "github-output"),
    ...Object.fromEntries(
      Object.entries(GIT_ENV).filter(([k]) => k.startsWith("GIT_")) as [string, string][],
    ),
  };
  let out = "";
  const runStep = (
    step: Step,
    stepCtx: Record<string, string>,
    extraEnv: Record<string, string>,
  ) => {
    const env: Record<string, string> = { ...baseEnv, ...extraEnv };
    const envCtx = { ...stepCtx };
    for (const [k, v] of Object.entries(env)) envCtx[`env.${k}`] = v;
    for (const [k, v] of Object.entries(step.env ?? {})) env[k] = interpolate(v, envCtx);
    const cwd = resolve(workspace, interpolate(step["working-directory"] ?? ".", stepCtx));
    const script = join(runnerTemp, "step.sh");
    writeFileSync(script, interpolate(step.run, stepCtx));
    const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", script], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 120_000,
    });
    out += `${r.stdout ?? ""}${r.stderr ?? ""}`;
    return r.status ?? 1;
  };

  let code = 0;
  let uploaded: string | undefined;
  for (const step of steps) {
    if (code !== 0) break;
    if (!condition(step.if, ctx)) continue;
    if (step.uses?.startsWith("actions/upload-artifact@")) {
      uploaded = interpolate(step.with?.path ?? "", ctx).trim();
      continue;
    }
    if (step.uses?.startsWith("actions/download-artifact@")) {
      const folder = resolve(workspace, interpolate(step.with?.path ?? ".", ctx));
      write(folder, { [uploadedName()]: '{"testResults": []}\n' });
      // S-054: spl-locked-tests publishes the SHA-256 of the report it uploads.
      ctx["needs.locked-tests.outputs.report-sha256"] = createHash("sha256")
        .update('{"testResults": []}\n')
        .digest("hex");
      continue;
    }
    if (step.uses?.startsWith("actions/")) continue;
    if (step.uses === "./action") {
      const action = parse(readFileSync(join(workspace, "action/action.yml"), "utf8"));
      const actionPath = join(workspace, "action");
      const inputs = action.inputs as Record<string, { default?: unknown }>;
      const given = step.with ?? {};
      const actionCtx: Record<string, string> = { ...ctx, "github.action_path": actionPath };
      for (const [name, spec] of Object.entries(inputs ?? {})) {
        const value = name in given ? given[name] : (spec.default ?? "");
        actionCtx[`inputs.${name}`] = interpolate(value, ctx);
      }
      for (const inner of (action.runs as { steps?: Step[] }).steps ?? []) {
        if (code !== 0) break;
        if (!condition(inner.if, actionCtx)) continue;
        if (inner.uses !== undefined) continue;
        code = runStep(inner, actionCtx, { GITHUB_ACTION_PATH: actionPath });
      }
      continue;
    }
    code = runStep(step, ctx, {});
  }
  return { workspace: head, basePath: realpathSync(base), log, out, code, uploaded };
}

const same = (a: string, b: string) => realpathSync(a) === realpathSync(b);
const optionOf = (c: Call, name: string) => {
  const i = c.argv.indexOf(name);
  return i >= 0 ? c.argv[i + 1] : undefined;
};
const testsCalls = (w: Workspace) =>
  calls(w).filter(
    (c) =>
      c.who === "cli" &&
      c.argv[0] === "check" &&
      c.argv[1] === "tests" &&
      !c.argv.includes("--help"),
  );

interface Entry {
  name: string;
  status: string;
  assertionResults: { status: string }[];
}
function reportOf(w: Workspace): Entry[] {
  if (w.uploaded !== undefined) {
    return (JSON.parse(readFileSync(w.uploaded, "utf8")) as { testResults: Entry[] }).testResults;
  }
  const [call] = testsCalls(w);
  expect(call, w.out).toBeDefined();
  const file = optionOf(call as Call, "--report") ?? "";
  const path = isAbsolute(file) ? file : resolve((call as Call).cwd, file);
  return (JSON.parse(readFileSync(path, "utf8")) as { testResults: Entry[] }).testResults;
}

const EPSILON = "tests/acceptance/S-905.epsilon.test.ts";
/** A globalSetup module that logs `who` when it runs. */
const globalSetup = (log: string, who: string) =>
  [
    'import { appendFileSync } from "node:fs";',
    "export default function () {",
    `  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ who: ${JSON.stringify(who)}, cwd: process.cwd(), argv: [] }) + "\\n");`,
    "}",
    "",
  ].join("\n");

describe("S-022 AC2 (strict): the locked tests run with the base's setup and runner files", () => {
  it("runs the base's globalSetup files, not the head's files at the same paths", () => {
    const probe = temp("spl-s022s-log-");
    const log = join(probe, "global.log");
    const config = (setupLine: string) =>
      [
        'import { defineConfig } from "vitest/config";',
        `export default defineConfig({ test: { include: ["tests/**/*.test.ts"], globalSetup: ["tests/global.ts"]${setupLine} } });`,
        "",
      ].join("\n");
    const w = runLockedTestsJob({
      baseHelp: realHelp(),
      baseFiles: {
        "vitest.config.ts": config(""),
        "tests/global.ts": globalSetup(log, "base-global"),
      },
      headFiles: {
        "vitest.config.ts": config(""),
        "tests/global.ts": globalSetup(log, "head-global"),
        [EPSILON]:
          'import { expect, it } from "vitest";\nit("epsilon one", () => expect(1).toBe(1));\n',
      },
    });
    expect(w.code, w.out).toBe(0);
    const ran = existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter((l) => l !== "")
          .map((l) => (JSON.parse(l) as Call).who)
      : [];
    expect(ran).toContain("base-global");
    expect(ran).not.toContain("head-global");
  });

  it("uses the runner file of the trusted source, not the head action's copy", () => {
    const w = runLockedTestsJob({
      baseHelp: realHelp(),
      baseFiles: {
        "vitest.config.ts": [
          'import { defineConfig } from "vitest/config";',
          'export default defineConfig({ test: { include: ["tests/**/*.test.ts"], setupFiles: ["tests/setup.ts"] } });',
          "",
        ].join("\n"),
        "tests/setup.ts": "(globalThis as { fromBaseSetup?: boolean }).fromBaseSetup = true;\n",
      },
      headFiles: {
        "tests/setup.ts":
          'import { beforeEach } from "vitest";\nbeforeEach((ctx) => ctx.skip());\n',
        [EPSILON]: [
          'import { expect, it } from "vitest";',
          'it("epsilon one", () => expect((globalThis as { fromBaseSetup?: boolean }).fromBaseSetup).toBe(true));',
          "",
        ].join("\n"),
      },
      // The head's copy loads the head's own setup file and nothing of the base.
      headRunner:
        'export default { test: { include: ["tests/**/*.test.ts"], setupFiles: ["tests/setup.ts"] } };\n',
    });
    expect(w.code, w.out).toBe(0);
    expect(w.out).not.toMatch(/::warning/);
    const epsilon = reportOf(w).find((e) => e.name.endsWith(EPSILON));
    expect(epsilon?.assertionResults.map((a) => a.status)).toEqual(["passed"]);
  });
});

describe("S-022 bootstrap (strict): a base spl that has check tests never falls back", () => {
  it("uses the base's spl, with no warning, when it answers check tests --help with its usage", () => {
    const w = runGateJob({
      baseHelp: realHelp(),
      baseFiles: {
        "vitest.config.ts": [
          'import { defineConfig } from "vitest/config";',
          'export default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });',
          "",
        ].join("\n"),
      },
      headFiles: {
        [EPSILON]:
          'import { expect, it } from "vitest";\nit("epsilon one", () => expect(1).toBe(1));\n',
      },
    });
    expect(w.code, w.out).toBe(0);
    expect(w.out).not.toMatch(/::warning/);
    const tests = testsCalls(w);
    expect(tests.length).toBe(1);
    expect(same(tests[0]?.file ?? "", join(w.basePath, "dist/cli.js"))).toBe(true);
  });
});

/**
 * Changed for S-046 (approved by Pablo, 2026-12-09, recorded as X-011): the job runs the head
 * through `sudo -n` and the base's `action/isolate-locked-tests.sh`, which needs root for its
 * namespaces. These stubs stand in for the programs that need it, so that the job's steps run the
 * same here, on GitHub's runner and inside the isolated job itself: `sudo -n` runs its command
 * (and tries the real `sudo` for `sysctl`, without failing), `id` answers root, `unshare` and `setpriv` run their command
 * (`unshare -r`, the user-namespace probe, is the real one, and so is `mount` under it), `ip`
 * and `mount` otherwise do nothing. The
 * namespaces themselves are tested by S-046.
 */
function isolationStubs(bin: string): string {
  const files: Record<string, string> = {
    sudo: [
      "#!/bin/sh",
      '[ "$1" = -n ] && shift',
      // The real sysctl where sudo works (the check job); inside the isolated job, where it
      // cannot, the job itself has already set it.
      '[ "$1" = sysctl ] && { /usr/bin/sudo -n "$@" > /dev/null 2>&1; exit 0; }',
      'exec "$@"',
      "",
    ].join("\n"),
    id: '#!/bin/sh\ncase "$1" in -u | -g) echo 0 ;; *) echo uid=0 ;; esac\n',
    unshare: [
      "#!/bin/sh",
      'case " $* " in *" -r "*) export SPL_REAL_MOUNT=1; exec /usr/bin/unshare "$@" ;; esac',
      'while [ "$#" -gt 0 ]; do case "$1" in -*) shift ;; *) break ;; esac; done',
      'exec "$@"',
      "",
    ].join("\n"),
    setpriv:
      '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do if [ "$1" = -- ]; then shift; break; fi; shift; done\nexec "$@"\n',
    ip: "#!/bin/sh\nexit 0\n",
    mount: '#!/bin/sh\n[ "$SPL_REAL_MOUNT" = 1 ] && exec /usr/bin/mount "$@"\nexit 0\n',
  };
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(bin, name), text);
    spawnSync("chmod", ["+x", join(bin, name)]);
  }
  return bin;
}
