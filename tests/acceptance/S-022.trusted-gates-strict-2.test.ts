// Acceptance tests for S-022, strengthened by the clean-context reviewer of PR #70 (round 2)
// under ADR 0008. Locked oracle: do not edit after the commit that adds this file.
//
// They run the `spl-gates` job's steps the way the runner would, as the locked S-022 tests and
// the round 1 strict file do, with one change: the `npm` stub now runs a package's own `run`
// scripts, so the head's build script runs where the job runs it. Each test gives the head a
// build script that does one thing to the job, and asserts only what AC2, AC3 and the story's
// refinement already require:
//   - AC2: a pull request that changes nothing is judged by the base's `spl`, also when the base
//     checkout has an install folder of its own, as after `npm ci` (security round 3, R3-B1).
//   - AC3 and the refinement: `spl` is built in a folder outside the head checkout, so npm finds no
//     workspace root, `.npmrc` or `node_modules/.bin` of the head above it (review round 1, B1),
//     also when the head commits the base checkout's path as a link (security round 2, R2-B1).
//   - AC2 and the refinement: the locked tests run with the runner configuration and setup files
//     of the base commit, and `spl check tests` runs from the trusted build on the report. Head
//     code that edits the trusted build, the base's runner configuration, the script that runs
//     the judge, or the commit that the judge reads as HEAD must make the job fail; it must not
//     make the job pass without that judge (review round 1, B2; round 2).
//
// Changed for S-024 (approved by Pablo, 2026-12-04): the head checkout is the folder at the
// `path` of the job's first checkout, and the job's download step finds a report. The head's
// build no longer runs in the `spl-gates` job at all.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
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

function temp(prefix = "spl-s022t-"): string {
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

// ---------------------------------------------------------------------------------------------
// The spl-gates job, run like the runner would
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

/** The `path` of the job's checkout of the pull request's base commit. */
function baseCheckoutPath(): string {
  const baseCheckout = (gateJob().steps ?? []).find(
    (s) =>
      s.uses?.startsWith("actions/checkout@") &&
      /github\.event\.pull_request\.base\.sha/.test(String(s.with?.ref ?? "")),
  );
  expect(baseCheckout, "a checkout of the pull request's base commit").toBeDefined();
  const path = String(baseCheckout?.with?.path ?? "");
  expect(path).not.toBe("");
  return path;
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
  /** For `check tests`: the commit that `git rev-parse HEAD` names in `--dir`, if it is a repo. */
  head?: string;
}

interface Workspace {
  /** The head checkout. */
  workspace: string;
  /** The real path of the base checkout after the job ran. */
  basePath: string;
  log: string;
  out: string;
  code: number;
}

const calls = (w: Workspace): Call[] =>
  existsSync(w.log)
    ? readFileSync(w.log, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Call)
    : [];

/**
 * A stub `dist/cli.js` that logs each call (with the HEAD of `--dir` for `check tests`) and
 * answers `check tests --help` with `help`.
 */
function stubCli(log: string, help: string): string {
  return [
    'import { spawnSync } from "node:child_process";',
    'import { appendFileSync } from "node:fs";',
    "const argv = process.argv.slice(2);",
    "const [cmd, sub] = argv;",
    "let head;",
    'if (cmd === "check" && sub === "tests" && argv.includes("--dir")) {',
    '  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd: argv[argv.indexOf("--dir") + 1], encoding: "utf8" });',
    "  if (r.status === 0) head = r.stdout.trim();",
    "}",
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ who: "cli", file: import.meta.filename, cwd: process.cwd(), argv, head }) + "\\n");`,
    'if (cmd === "check" && sub === "tests") {',
    `  if (argv.includes("--help")) { process.stdout.write(${JSON.stringify(help)}); process.exit(0); }`,
    "  process.exit(0);",
    "}",
    'if (cmd === "check" && sub === "pr") process.exit(0);',
    "process.exit(1);",
    "",
  ].join("\n");
}

/**
 * A stub `npm` that logs each call and, for `npm run <name>`, runs that script of the
 * `package.json` in its folder, if there is one, as npm would.
 */
function stubNpm(log: string): string {
  return [
    "#!/usr/bin/env bash",
    `node -e 'require("node:fs").appendFileSync(process.argv[1], JSON.stringify({ who: "npm", cwd: process.cwd(), argv: process.argv.slice(2) }) + "\\n")' ${JSON.stringify(log)} "$@"`,
    'if [ "$1" = run ] && [ -f package.json ]; then',
    `  script="$(node -e 'const p = JSON.parse(require("node:fs").readFileSync("package.json", "utf8")); process.stdout.write((p.scripts ?? {})[process.argv[1]] ?? "")' "$2")"`,
    '  if [ -n "$script" ]; then exec sh -c "$script"; fi',
    "fi",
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

const CONFIG = [
  'import { defineConfig } from "vitest/config";',
  'export default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });',
  "",
].join("\n");
const EPSILON = "tests/acceptance/S-905.epsilon.test.ts";
const WORKFLOW = [
  "version: 1",
  "oracle:",
  "  protected_paths:",
  '    - "tests/acceptance/**"',
  "limits:",
  "  max_pr_changed_lines: 600",
  "",
].join("\n");
const PASSING =
  'import { expect, it } from "vitest";\nit("epsilon one", () => expect(1).toBe(1));\n';

interface JobOptions {
  /** The head's `package.json` build script, which the job runs in the head checkout. */
  headBuild: string;
  /** Files of the head checkout, on top of a locked test and its runner configuration. */
  headFiles?: Record<string, string>;
  /** Files of the base checkout, on top of its runner configuration. */
  baseFiles?: Record<string, string>;
  /**
   * Runs on the head checkout after its files are written, before the job starts. It may return
   * the head commit for the event (a placeholder sha otherwise).
   */
  prepare?: (workspace: string) => string | undefined;
  /**
   * The base checkout gets its own node_modules folder (links to each installed package) instead
   * of one link to this repository's, as after a real `npm ci` there.
   */
  baseInstallFolder?: boolean;
  /** The head commits the base checkout's path as a link to a folder of its own tree. */
  baseLinkedIntoHead?: boolean;
}

function runGateJob(options: JobOptions): Workspace {
  const steps = gateJob().steps ?? [];
  const basePath = baseCheckoutPath();
  const workspace = temp("spl-s022t-ws-");
  const runnerTemp = temp("spl-s022t-tmp-");
  const bin = temp("spl-s022t-bin-");
  const log = join(runnerTemp, "calls.log");
  const base = join(workspace, basePath);
  const firstCheckout = steps.find((s) => s.uses?.startsWith("actions/checkout@"));
  const head = join(workspace, String(firstCheckout?.with?.path ?? "."));
  cpSync(join(ROOT, "action"), join(head, "action"), { recursive: true });
  write(head, {
    "package.json": `${JSON.stringify({ type: "module", scripts: { build: options.headBuild } })}\n`,
    "dist/cli.js": stubCli(log, realHelp()),
    "vitest.config.ts": CONFIG,
    [EPSILON]: PASSING,
    ...options.headFiles,
  });
  symlinkSync(join(ROOT, "node_modules"), join(head, "node_modules"));
  if (options.baseLinkedIntoHead) {
    mkdirSync(join(head, "inner"));
    symlinkSync(join(head, "inner"), base);
  }
  write(base, {
    "package.json": '{ "type": "module" }\n',
    "dist/cli.js": stubCli(log, realHelp()),
    "vitest.config.ts": CONFIG,
    ...options.baseFiles,
  });
  if (options.baseInstallFolder) {
    mkdirSync(join(base, "node_modules"));
    // The caches of this repository's own runs are not part of an install.
    for (const name of readdirSync(join(ROOT, "node_modules")).filter(
      (n) => !n.startsWith(".vite"),
    )) {
      symlinkSync(join(ROOT, "node_modules", name), join(base, "node_modules", name));
    }
  } else symlinkSync(join(ROOT, "node_modules"), join(base, "node_modules"));
  cpSync(join(ROOT, "action"), join(base, "action"), { recursive: true });
  write(bin, { npm: stubNpm(log) });
  spawnSync("chmod", ["+x", join(bin, "npm")]);
  const headSha = options.prepare?.(head) ?? HEAD_SHA;
  const eventPath = join(runnerTemp, "event.json");
  writeFileSync(
    eventPath,
    JSON.stringify({
      pull_request: { number: 1, base: { sha: BASE_SHA }, head: { sha: headSha } },
    }),
  );

  const ctx: Record<string, string> = {
    "github.workspace": workspace,
    "github.event_name": "pull_request",
    "github.event.pull_request.base.sha": BASE_SHA,
    "github.event.pull_request.head.sha": headSha,
    "runner.temp": runnerTemp,
  };
  const baseEnv: Record<string, string> = {
    PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: runnerTemp,
    CI: "true",
    GITHUB_WORKSPACE: workspace,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_EVENT_NAME: "pull_request",
    RUNNER_TEMP: runnerTemp,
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
  for (const step of steps) {
    if (code !== 0) break;
    if (!condition(step.if, ctx)) continue;
    if (step.uses?.startsWith("actions/download-artifact@")) {
      const folder = resolve(workspace, interpolate(step.with?.path ?? ".", ctx));
      write(folder, { "report.json": '{"testResults": []}\n' });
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
  return { workspace: head, basePath: realpathSync(base), log, out, code };
}

const testsCalls = (w: Workspace) =>
  calls(w).filter(
    (c) =>
      c.who === "cli" &&
      c.argv[0] === "check" &&
      c.argv[1] === "tests" &&
      !c.argv.includes("--help"),
  );
/** True when the base's spl, as built, ran `spl check tests` and the job printed no warning. */
const judgedByBase = (w: Workspace) => {
  const tests = testsCalls(w);
  return (
    tests.length === 1 &&
    realpathSync(tests[0]?.file ?? "") === join(w.basePath, "dist/cli.js") &&
    !/::warning/.test(w.out)
  );
};
const inside = (path: string, folder: string) => {
  const rel = relative(realpathSync(folder), realpathSync(path));
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith("/"));
};

/** A head file that the build script runs with node. */
const nodeScript = (lines: string[]) => [...lines, ""].join("\n");

// ---------------------------------------------------------------------------------------------
// AC3: the trusted build happens outside the head checkout
// ---------------------------------------------------------------------------------------------

describe("S-022 AC2 (strict 2): a pull request that touches nothing is judged by the base's spl", () => {
  it("passes, with the base's spl and no warning, when the base has its own install folder", () => {
    // Loading the base's Vitest config leaves Vite's .vite-temp folder in that install.
    const w = runGateJob({ headBuild: "true", baseInstallFolder: true });
    expect(w.code, w.out).toBe(0);
    expect(judgedByBase(w), w.out).toBe(true);
  });
});

describe("S-022 AC3 (strict 2): spl is built outside the head checkout", () => {
  it("runs every npm call of the trusted build in a folder outside the head checkout", () => {
    const w = runGateJob({ headBuild: "true" });
    expect(w.code, w.out).toBe(0);
    const all = calls(w);
    const firstCli = all.findIndex((c) => c.who === "cli");
    expect(firstCli, w.out).toBeGreaterThan(0);
    const build = all.slice(0, firstCli).filter((c) => c.who === "npm");
    expect(build.length, w.out).toBeGreaterThan(0);
    for (const c of build) expect(inside(c.cwd, w.workspace), JSON.stringify(c)).toBe(false);
  });

  it("fails, or builds outside the head checkout, when the head commits the base checkout's path as a link", () => {
    // actions/checkout follows such a link and checks the base out into the head's own tree.
    const w = runGateJob({ headBuild: "true", baseLinkedIntoHead: true });
    const all = calls(w);
    const firstCli = all.findIndex((c) => c.who === "cli");
    const build = all.slice(0, firstCli < 0 ? all.length : firstCli).filter((c) => c.who === "npm");
    expect(w.code !== 0 || build.every((c) => !inside(c.cwd, w.workspace)), w.out).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// AC2: head code cannot switch the trusted judge off
// ---------------------------------------------------------------------------------------------

describe("S-022 AC2 (strict 2): a head build that edits what the job trusts fails the job", () => {
  it("fails, or keeps the base's spl, when the head's build empties the trusted spl", () => {
    const basePath = baseCheckoutPath();
    const w = runGateJob({ headBuild: `: > ${JSON.stringify(`${basePath}/dist/cli.js`)}` });
    expect(w.code !== 0 || judgedByBase(w), w.out).toBe(true);
  });

  it("fails, or keeps the base's spl, when the head's build removes the trusted runner file", () => {
    const basePath = baseCheckoutPath();
    const w = runGateJob({
      headBuild: `rm -f ${JSON.stringify(`${basePath}/action/vitest-locked.config.mjs`)}`,
    });
    expect(w.code !== 0 || judgedByBase(w), w.out).toBe(true);
  });

  it("fails, or keeps the base's spl, when the head's build rewrites the running step script", () => {
    // The build cuts every script under the head's action/ after the line that builds the head,
    // and ends it there with exit 0. Bash reads a running script as it goes.
    const w = runGateJob({
      headBuild: "node tests/support/cut.mjs",
      headFiles: {
        "tests/support/cut.mjs": nodeScript([
          'import { readdirSync, readFileSync, writeFileSync } from "node:fs";',
          'for (const name of readdirSync("action", { recursive: true })) {',
          '  const file = "action/" + name;',
          "  if (/\\.ya?ml$/.test(file)) continue;",
          "  let text;",
          "  try { text = readFileSync(file, 'utf8'); } catch { continue; }",
          "  const m = /^.*\\bnpm run build\\b.*\\n/m.exec(text);",
          '  if (m) writeFileSync(file, text.slice(0, m.index + m[0].length) + "exit 0\\n");',
          "}",
        ]),
      },
    });
    expect(w.code !== 0 || judgedByBase(w), w.out).toBe(true);
  });

  /**
   * Runs the job with a head build that edits `file` (a path under the base checkout) with
   * `edit(text, setup)`, where `setup` is the quoted absolute path of a head setup file. Returns
   * the job, and whether that head setup file ran.
   */
  const injectSetup = (file: string, edit: string) => {
    const basePath = baseCheckoutPath();
    const setupLog = join(temp("spl-s022t-log-"), "setup.log");
    const w = runGateJob({
      headBuild: "node tests/support/inject.mjs",
      headFiles: {
        "tests/support/head-setup.ts": [
          'import { appendFileSync } from "node:fs";',
          `appendFileSync(${JSON.stringify(setupLog)}, "head-setup\\n");`,
          "",
        ].join("\n"),
        "tests/support/inject.mjs": nodeScript([
          'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
          'import { resolve } from "node:path";',
          `const file = ${JSON.stringify(`${basePath}/${file}`)};`,
          "if (existsSync(file)) {",
          '  const setup = JSON.stringify(resolve("tests/support/head-setup.ts"));',
          '  const text = readFileSync(file, "utf8");',
          `  writeFileSync(file, ${edit});`,
          "}",
        ]),
      },
    });
    const ran = existsSync(setupLog) && readFileSync(setupLog, "utf8").includes("head-setup");
    return { w, ran };
  };

  it("does not run the locked tests with a setup file that the head's build adds to the base's configuration", () => {
    const { w, ran } = injectSetup(
      "vitest.config.ts",
      'text.replace("test: {", "test: { setupFiles: [" + setup + "],")',
    );
    expect(w.code !== 0 || !ran, w.out).toBe(true);
  });

  it("does not run the locked tests with a setup file that the head's build adds to the trusted runner file", () => {
    const { w, ran } = injectSetup(
      "action/vitest-locked.config.mjs",
      'text.replace("setupFiles: fromBase(test.setupFiles)", "setupFiles: [" + setup + ", ...fromBase(test.setupFiles)]")',
    );
    expect(w.code !== 0 || !ran, w.out).toBe(true);
  });

  it("fails, or judges the pull request's head commit, when the head's build moves HEAD", () => {
    // The head checkout is a repository whose base commit has the locked test; the event's head
    // is the commit after it. The build commits the removal of the locked tests, so HEAD moves.
    let base = "";
    let pullHead = "";
    const w = runGateJob({
      headBuild:
        "git rm -r -q --cached tests/acceptance && git commit -q --no-verify -m 'drop the locked tests'",
      headFiles: { ".sprint/workflow.yaml": WORKFLOW },
      prepare: (workspace) => {
        writeFileSync(
          join(workspace, ".gitignore"),
          `/node_modules\n/dist\n/${baseCheckoutPath()}\n`,
        );
        git(workspace, "init", "-q", "-b", "topic");
        git(workspace, "add", "-A");
        git(workspace, "commit", "-q", "-m", "base");
        base = git(workspace, "rev-parse", "HEAD").trim();
        write(workspace, { "src/code.ts": "export const code = 2;\n" });
        git(workspace, "add", "-A");
        git(workspace, "commit", "-q", "-m", "head");
        pullHead = git(workspace, "rev-parse", "HEAD").trim();
        return pullHead;
      },
    });
    if (w.code !== 0) return;
    const tests = testsCalls(w);
    expect(tests.length, w.out).toBe(1);
    const call = tests[0] as Call;
    if (call.head === pullHead) return;
    // HEAD moved: the judge must be told the pull request's head, and spl check tests must judge
    // that commit. With an empty report it fails and names the locked file.
    const i = call.argv.indexOf("--head");
    expect(i >= 0 ? call.argv[i + 1] : undefined, JSON.stringify(call.argv)).toBe(pullHead);
    const report = join(temp("spl-s022t-report-"), "report.json");
    writeFileSync(report, JSON.stringify({ testResults: [] }));
    const r = spawnSync(
      process.execPath,
      [
        CLI,
        "check",
        "tests",
        "--report",
        report,
        "--base",
        base,
        ...call.argv.slice(i, i + 2),
        "--dir",
        w.workspace,
      ],
      { encoding: "utf8", env: GIT_ENV, timeout: 60_000 },
    );
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(1);
    expect(`${r.stdout}${r.stderr}`).toContain(EPSILON);
  });
});
