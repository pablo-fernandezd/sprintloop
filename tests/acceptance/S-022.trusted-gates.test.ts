// Acceptance tests for S-022: run the PR gates and the locked tests from trusted code.
// Locked oracle: do not edit after the spec commit.
//
// AC1 builds temp git repositories offline (git config isolated) and runs
// `node dist/cli.js check tests --report <file> --base <sha> --dir <repo>` on Vitest JSON
// reports. The reports are real ones from the pinned Vitest, minimised to the fields the check
// reads (tests/fixtures/locked/S-022/reports/), with `<ROOT>` in place of the project folder:
//   - all-locked-pass.json: every test passes except tests/unit/u.test.ts ("unit one" failed);
//   - mixed.json: S-901 "alpha two" failed, S-902 "beta three" skipped and "beta four" todo
//     (the file's own status is passed), S-903 failed to load, S-904 has no tests.
//
// AC2 and AC3 parse `.github/workflows/ci.yml` and `action/action.yml` and run a job's steps the
// way the runner would, in a temp workspace (changed for S-024, approved by Pablo 2026-12-04: the
// head's tests run in one job, and the `spl-gates` job judges their report):
//   - the head checkout is the folder at the `path` of the job's first checkout: a copy of
//     `action/`, a stub `dist/cli.js` (the head's build), real tests and a link to this
//     repository's node_modules;
//   - the checkout of the base commit (the step whose `ref` is the event's base sha) is a folder
//     at its `path`: a stub `dist/cli.js` (the base's build), a Vitest config with a setup file,
//     and a copy of `action/` (a base with S-022) or none (a base from before S-022);
//   - `npm` is a stub that logs; Vitest is the real one; `actions/upload-artifact` records its
//     `path`; `actions/download-artifact` writes the given report into its `path`, under the
//     uploaded file's name; other `actions/*` steps are skipped; `./action` is read from the
//     workspace when its step starts.
// The stubs log every call with its working folder, so the tests check where `spl` was built,
// which build ran which command, on which folder, and in what order. Expressions are limited to
// `inputs.*`, `github.*`, `runner.temp`, `env.*`, string literals, `||`, `==` and `!=`.
//
// AC4 runs `node dist/cli.js check pr` on a temp repository, as S-010's tests do.
//
// Decisions pinned here (see the story Notes):
//   - the locked set is the files at HEAD under the union of the base's and HEAD's
//     oracle.protected_paths that match the `include` of the base's vitest.config.ts (Vitest's
//     default pattern when the base has no config); a config whose `include` is not a list of
//     string literals fails closed;
//   - report paths are absolute or relative to --dir, and are matched through real paths;
//   - the `spl-gates` job runs no code of the head (S-024);
//   - a base `spl` without `check tests` fails the `spl-gates` job, which never falls back to
//     the head's build (S-024);
//   - AC4 names every path under .github/workflows/ and action/ that differs between the merge
//     base and HEAD (both sides of a rename), and never changes the exit code.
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
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const CLI = resolve("dist/cli.js");
const REPORTS = resolve("tests/fixtures/locked/S-022/reports");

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

function temp(prefix = "spl-s022-"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function write(dir: string, files: Record<string, string | null>) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) {
      rmSync(full, { force: true, recursive: true });
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

function commit(dir: string, subject: string, files: Record<string, string | null>) {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", subject);
}

function workflowYaml(protectedPaths: string[]): string {
  return [
    "version: 1",
    "states:",
    "  - id: in_progress",
    "transitions: []",
    "gates: {}",
    "oracle:",
    "  protected_paths:",
    ...protectedPaths.map((p) => `    - ${JSON.stringify(p)}`),
    "limits:",
    "  max_pr_changed_lines: 600",
    "",
  ].join("\n");
}

function vitestConfig(include: string[]): string {
  return [
    'import { defineConfig } from "vitest/config";',
    "",
    `export default defineConfig({ test: { include: ${JSON.stringify(include)} } });`,
    "",
  ].join("\n");
}

function story(id: string): string {
  return [
    "---",
    `id: ${id}`,
    `title: "Fixture ${id}"`,
    "epic: E1",
    "status: in_progress",
    "risk: low",
    "sprint: 1",
    "depends_on: []",
    "scope:",
    '  include: ["src/**"]',
    "---",
    "",
    "## Acceptance criteria",
    "",
    "- **AC1.** Given a, When b, Then c.",
    "",
  ].join("\n");
}

interface Run {
  code: number | null;
  out: string;
}

function cli(args: string[], env: Record<string, string> = {}): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...GIT_ENV, ...env },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The path or title as a whole token. */
const token = (s: string) => new RegExp(`(?<![\\w./-])${escapeRe(s)}(?![\\w/-])`);
/** The output line that holds `s`, or "" when none does. */
const lineWith = (out: string, s: string) =>
  out.split("\n").find((line) => token(s).test(line)) ?? "";

// ---------------------------------------------------------------------------------------------
// AC1
// ---------------------------------------------------------------------------------------------

const ALPHA = "tests/acceptance/S-901.alpha.test.ts";
const BETA = "tests/acceptance/S-902.beta.test.ts";
const GAMMA = "tests/contract/S-903.gamma.test.ts";
const DELTA = "tests/acceptance/S-904.delta.check.ts";
const UNIT = "tests/unit/u.test.ts";
const ZETA = "tests/acceptance/S-906.zeta.test.ts";
const ETA = "tests/acceptance/S-907.eta.test.ts";
const HELPER = "tests/acceptance/helper.ts";
const LOCKED_DATA = "tests/fixtures/locked/S-901/input.json";
const DEFAULT_PATHS = ["tests/acceptance/**", "tests/fixtures/locked/**"];
const BOTH_PATTERNS = ["tests/**/*.test.ts", "tests/**/*.check.ts"];

interface Entry {
  name: string;
  status: string;
  assertionResults: { ancestorTitles: string[]; title: string; fullName: string; status: string }[];
}
interface Report {
  testResults: Entry[];
}

/** A fixture report with `<ROOT>` replaced by `root`. */
function report(name: "all-locked-pass" | "mixed", root: string): Report {
  const text = readFileSync(join(REPORTS, `${name}.json`), "utf8");
  return JSON.parse(text.replaceAll("<ROOT>", root)) as Report;
}

const entry = (r: Report, path: string) => {
  const found = r.testResults.find((e) => e.name.endsWith(`/${path}`));
  if (!found) throw new Error(`no entry for ${path}`);
  return found;
};
const without = (r: Report, ...paths: string[]): Report => ({
  testResults: r.testResults.filter((e) => !paths.some((p) => e.name.endsWith(`/${p}`))),
});
const replaced = (r: Report, path: string, next: Entry): Report => ({
  testResults: r.testResults.map((e) => (e.name.endsWith(`/${path}`) ? next : e)),
});

interface RepoOptions {
  basePaths?: string[];
  headPaths?: string[];
  /** The base's `include`; null: the base has no vitest.config.ts. */
  baseInclude?: string[] | null;
  baseConfigText?: string;
  headInclude?: string[];
  /** Folder of the project inside the repository ("" for the top). */
  sub?: string;
  /** HEAD adds the locked file ZETA and deletes the base's locked file ETA. */
  headOnly?: boolean;
}

/** A repository whose main is the base and whose checked-out `topic` is the head. */
function repo(options: RepoOptions = {}): { top: string; dir: string; base: string } {
  const top = temp();
  const sub = options.sub ?? "";
  const dir = sub === "" ? top : join(top, sub);
  const p = (path: string) => (sub === "" ? path : `${sub}/${path}`);
  git(top, "init", "-q", "-b", "main");
  const baseConfig =
    options.baseConfigText ??
    (options.baseInclude === null ? null : vitestConfig(options.baseInclude ?? BOTH_PATTERNS));
  commit(top, "chore: base", {
    [p(".sprint/workflow.yaml")]: workflowYaml(options.basePaths ?? DEFAULT_PATHS),
    ...(baseConfig === null ? {} : { [p("vitest.config.ts")]: baseConfig }),
    [p(ALPHA)]: "// alpha\n",
    [p(BETA)]: "// beta\n",
    [p(GAMMA)]: "// gamma\n",
    [p(DELTA)]: "// delta\n",
    [p(UNIT)]: "// unit\n",
    [p(HELPER)]: "export const helper = 1;\n",
    [p(LOCKED_DATA)]: "{}\n",
    ...(options.headOnly ? { [p(ETA)]: "// eta\n" } : {}),
  });
  const base = git(top, "rev-parse", "HEAD").trim();
  git(top, "checkout", "-q", "-b", "topic");
  commit(top, "chore: head", {
    [p(".sprint/workflow.yaml")]: workflowYaml(options.headPaths ?? DEFAULT_PATHS),
    [p("vitest.config.ts")]: vitestConfig(options.headInclude ?? BOTH_PATTERNS),
    [p("src/code.ts")]: "export const code = 1;\n",
    ...(options.headOnly ? { [p(ZETA)]: "// zeta\n", [p(ETA)]: null } : {}),
  });
  return { top, dir, base };
}

function checkTests(dir: string, base: string, r: Report | string, dirArg = dir): Run {
  const file = join(temp("spl-s022-report-"), "report.json");
  writeFileSync(file, typeof r === "string" ? r : JSON.stringify(r));
  return cli(["check", "tests", "--report", file, "--base", base, "--dir", dirArg]);
}

describe("S-022 AC1: spl check tests proves that every locked test ran and passed", () => {
  it("passes when every test of every locked file passed, whatever other files did", () => {
    const { dir, base } = repo();
    const r = checkTests(dir, base, report("all-locked-pass", dir));
    expect(r.out).not.toMatch(token(UNIT));
    expect(r.code).toBe(0);
  });

  it("names each test that failed, was skipped or is todo, and each locked file with no tests", () => {
    const { dir, base } = repo();
    const r = checkTests(dir, base, report("mixed", dir));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(token(ALPHA));
    expect(r.out).toMatch(token(BETA));
    expect(r.out).toMatch(token(DELTA));
    expect(lineWith(r.out, "alpha two")).toMatch(/failed/);
    expect(lineWith(r.out, "beta three")).toMatch(/skipped/);
    expect(lineWith(r.out, "beta four")).toMatch(/todo/);
    // Tests that passed, and files that are not locked, are not named.
    expect(r.out).not.toMatch(token("alpha one"));
    expect(r.out).not.toMatch(token("beta one"));
    expect(r.out).not.toMatch(token(GAMMA));
    expect(r.out).not.toMatch(token(UNIT));
  });

  it("fails on a locked file whose only problem is a skipped or a todo test", () => {
    const { dir, base } = repo();
    const pass = report("all-locked-pass", dir);
    const mixed = report("mixed", dir);
    const r = checkTests(dir, base, replaced(pass, BETA, entry(mixed, BETA)));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(token(BETA));
    expect(r.out).not.toMatch(token(ALPHA));
    const skipOnly = structuredClone(entry(pass, ALPHA));
    for (const a of skipOnly.assertionResults) a.status = "skipped";
    const s = checkTests(dir, base, replaced(pass, ALPHA, skipOnly));
    expect(s.code).toBe(1);
    expect(s.out).toMatch(token(ALPHA));
    expect(s.out).not.toMatch(token(BETA));
  });

  it("names each locked file missing from the report, and only those", () => {
    const { dir, base } = repo();
    const r = checkTests(dir, base, without(report("all-locked-pass", dir), BETA));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(token(BETA));
    expect(r.out).not.toMatch(token(ALPHA));
    expect(r.out).not.toMatch(token(DELTA));
    const d = checkTests(dir, base, without(report("all-locked-pass", dir), DELTA, ALPHA));
    expect(d.code).toBe(1);
    expect(d.out).toMatch(token(DELTA));
    expect(d.out).toMatch(token(ALPHA));
    expect(d.out).not.toMatch(token(BETA));
  });

  it("fails on a locked file that passed with zero tests, or whose own status is not passed", () => {
    const { dir, base } = repo();
    const pass = report("all-locked-pass", dir);
    const empty = { ...entry(pass, ALPHA), assertionResults: [] };
    const r = checkTests(dir, base, replaced(pass, ALPHA, empty));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(token(ALPHA));
    expect(r.out).not.toMatch(token(BETA));
    const failedFile = { ...entry(pass, BETA), status: "failed" };
    const f = checkTests(dir, base, replaced(pass, BETA, failedFile));
    expect(f.code).toBe(1);
    expect(f.out).toMatch(token(BETA));
    expect(f.out).not.toMatch(token(ALPHA));
  });

  it("fails on a locked file that failed to load, and ignores one that is not locked", () => {
    const { dir, base } = repo({ headPaths: [...DEFAULT_PATHS, "tests/contract/**"] });
    const pass = report("all-locked-pass", dir);
    const broken = replaced(pass, GAMMA, entry(report("mixed", dir), GAMMA));
    const r = checkTests(dir, base, broken);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(token(GAMMA));
    const other = repo();
    const o = checkTests(
      other.dir,
      other.base,
      replaced(
        report("all-locked-pass", other.dir),
        GAMMA,
        entry(report("mixed", other.dir), GAMMA),
      ),
    );
    expect(o.code).toBe(0);
  });

  it("a duplicate entry for a locked file cannot hide a failure, in either order", () => {
    const { dir, base } = repo();
    const pass = report("all-locked-pass", dir);
    const bad = entry(report("mixed", dir), ALPHA);
    for (const testResults of [
      [...pass.testResults, bad],
      [bad, ...pass.testResults],
    ]) {
      const r = checkTests(dir, base, { testResults });
      expect(r.code).toBe(1);
      expect(lineWith(r.out, "alpha two")).toMatch(/failed/);
    }
  });

  it("locks the union of the base's and HEAD's protected paths: HEAD cannot shrink the set", () => {
    // HEAD drops tests/acceptance/** and adds tests/contract/**.
    const { dir, base } = repo({ headPaths: ["tests/fixtures/locked/**", "tests/contract/**"] });
    const pass = report("all-locked-pass", dir);
    const r = checkTests(dir, base, without(pass, BETA));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(token(BETA));
    const g = checkTests(dir, base, without(pass, GAMMA));
    expect(g.code).toBe(1);
    expect(g.out).toMatch(token(GAMMA));
    expect(checkTests(dir, base, pass).code).toBe(0);
  });

  it("takes the locked files from HEAD: a file the pull request adds counts, one it deletes does not", () => {
    const { dir, base } = repo({ headOnly: true });
    const pass = report("all-locked-pass", dir);
    const zeta = { ...entry(pass, ALPHA), name: join(dir, ZETA) };
    expect(checkTests(dir, base, { testResults: [...pass.testResults, zeta] }).code).toBe(0);
    const r = checkTests(dir, base, pass);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(token(ZETA));
    expect(r.out).not.toMatch(token(ETA));
  });

  it("uses the base's runner pattern: HEAD's vitest.config.ts cannot shrink the set", () => {
    const { dir, base } = repo({ headInclude: ["tests/unit/**/*.test.ts"] });
    const r = checkTests(dir, base, without(report("all-locked-pass", dir), ALPHA));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(token(ALPHA));
  });

  it("a locked file that the base's pattern does not match is not a test", () => {
    // Base: only *.check.ts files are tests; HEAD claims *.test.ts.
    const { dir, base } = repo({
      baseInclude: ["tests/**/*.check.ts"],
      headInclude: ["tests/**/*.test.ts"],
    });
    const pass = report("all-locked-pass", dir);
    expect(checkTests(dir, base, without(pass, ALPHA, BETA)).code).toBe(0);
    const r = checkTests(dir, base, without(pass, DELTA));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(token(DELTA));
    // The helper and the locked fixture never match a test pattern, so they are never missing.
    expect(r.out).not.toMatch(token(HELPER));
    expect(r.out).not.toMatch(token(LOCKED_DATA));
  });

  it("with no runner configuration in the base, uses Vitest's default pattern", () => {
    const { dir, base } = repo({ baseInclude: null, headInclude: ["tests/unit/**/*.test.ts"] });
    const pass = report("all-locked-pass", dir);
    // *.check.ts is not a test under the default pattern; *.test.ts is.
    expect(checkTests(dir, base, without(pass, DELTA)).code).toBe(0);
    const r = checkTests(dir, base, without(pass, BETA));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(token(BETA));
  });

  it("fails closed when the base's include is not a list of string literals", () => {
    const { dir, base } = repo({
      baseConfigText: [
        'import { defineConfig } from "vitest/config";',
        'const patterns = ["tests/**/*.test.ts"];',
        "export default defineConfig({ test: { include: patterns } });",
        "",
      ].join("\n"),
    });
    const r = checkTests(dir, base, report("all-locked-pass", dir));
    expect(r.code).toBe(1);
  });

  it("matches report paths that are absolute, relative to --dir, or reached through a symlink", () => {
    const { dir, base } = repo();
    const pass = report("all-locked-pass", dir);
    const relativeNames: Report = {
      testResults: pass.testResults.map((e) => ({ ...e, name: relative(dir, e.name) })),
    };
    expect(checkTests(dir, base, relativeNames).code).toBe(0);
    const link = join(temp(), "link");
    symlinkSync(dir, link);
    expect(checkTests(dir, base, pass, link).code).toBe(0);
    const viaLink: Report = {
      testResults: pass.testResults.map((e) => ({ ...e, name: join(link, relative(dir, e.name)) })),
    };
    expect(checkTests(dir, base, viaLink).code).toBe(0);
  });

  it("does not take a file of the same name in another folder for a locked file", () => {
    const { dir, base } = repo();
    const pass = report("all-locked-pass", dir);
    const moved = { ...entry(pass, BETA), name: join(dir, "copy", BETA) };
    const r = checkTests(dir, base, replaced(pass, BETA, moved));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(token(BETA));
  });

  it("works on a project in a subfolder: paths are relative to --dir", () => {
    const { dir, base } = repo({ sub: "project" });
    const pass = report("all-locked-pass", dir);
    expect(checkTests(dir, base, pass).code).toBe(0);
    const r = checkTests(dir, base, without(pass, ALPHA));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(token(ALPHA));
  });

  it("fails closed on a report or a base it cannot use", () => {
    const { dir, base } = repo();
    expect(checkTests(dir, base, "{ not json").code).toBe(1);
    expect(checkTests(dir, base, "{}").code).toBe(1);
    expect(checkTests(dir, base, '{"testResults": {}}').code).toBe(1);
    expect(checkTests(dir, base, '{"testResults": [{"name": 3}]}').code).toBe(1);
    const missing = cli([
      "check",
      "tests",
      "--report",
      join(temp(), "none.json"),
      "--base",
      base,
      "--dir",
      dir,
    ]);
    expect(missing.code).toBe(1);
    const pass = report("all-locked-pass", dir);
    expect(checkTests(dir, "0".repeat(40), pass).code).toBe(1);
    expect(checkTests(dir, "--output=x", pass).code).not.toBe(0);
    const noBase = cli(["check", "tests", "--report", join(REPORTS, "mixed.json"), "--dir", dir]);
    expect(noBase.code).not.toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// AC2 and AC3: the spl-gates job, run like the runner would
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

/** Evaluates the small expression language this file supports (see the header). */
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

interface Workspace {
  /** The head checkout. */
  workspace: string;
  basePath: string;
  log: string;
  temp: string;
  out: string;
  code: number;
  /** The interpolated `path` of the job's upload step, when it has one. */
  uploaded?: string;
}

interface Call {
  who: string;
  file?: string;
  cwd: string;
  argv: string[];
}

const calls = (w: Workspace): Call[] =>
  existsSync(w.log)
    ? readFileSync(w.log, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Call)
    : [];

/** A stub `dist/cli.js` that logs each call; `check tests --help` exits 0 only when `modern`. */
function stubCli(log: string, modern: boolean, testsExit = 0): string {
  return [
    'import { appendFileSync } from "node:fs";',
    "const argv = process.argv.slice(2);",
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ who: "cli", file: import.meta.filename, cwd: process.cwd(), argv }) + "\\n");`,
    "const [cmd, sub] = argv;",
    'if (cmd === "check" && sub === "tests") {',
    `  if (argv.includes("--help")) process.exit(${modern ? 0 : 1});`,
    `  process.exit(${testsExit});`,
    "}",
    'if (cmd === "check" && sub === "pr") process.exit(0);',
    "process.exit(1);",
    "",
  ].join("\n");
}

interface JobOptions {
  /** The base has S-022: `check tests` and a copy of `action/`. */
  modern: boolean;
  testsExit?: number;
  /** What the download step writes (a placeholder report by default); null: nothing. */
  report?: string | null;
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

/** Runs the spl-gates job like the runner would, in a fresh workspace. */
function runGateJob(options: JobOptions): Workspace {
  return runJob(gateJob(), options);
}

/** Runs the job that uploads the report like the runner would, in a fresh workspace. */
function runLockedTestsJob(options: JobOptions): Workspace {
  return runJob(testsJob(), options);
}

function runJob(job: Job, options: JobOptions): Workspace {
  const steps = job.steps ?? [];
  const checkouts = steps.filter((s) => s.uses?.startsWith("actions/checkout@"));
  const baseCheckout = checkouts.find((s) =>
    /github\.event\.pull_request\.base\.sha/.test(String(s.with?.ref ?? "")),
  );
  expect(baseCheckout, "a checkout of the pull request's base commit").toBeDefined();
  const basePath = String(baseCheckout?.with?.path ?? "");
  expect(basePath, "the base checkout has its own folder").not.toBe("");
  expect(resolve("/w", basePath)).not.toBe("/w");

  const workspace = temp("spl-s022-ws-");
  const runnerTemp = temp("spl-s022-tmp-");
  const bin = temp("spl-s022-bin-");
  const log = join(runnerTemp, "calls.log");
  const base = join(workspace, basePath);
  const head = join(workspace, String(checkouts[0]?.with?.path ?? "."));
  // The head checkout: ./action, the head's build, tests that check which setup ran.
  cpSync(join(ROOT, "action"), join(head, "action"), { recursive: true });
  write(head, {
    "package.json": '{ "type": "module" }\n',
    "dist/cli.js": stubCli(log, true, options.testsExit ?? 0),
    "vitest.config.ts": [
      'import { defineConfig } from "vitest/config";',
      'export default defineConfig({ test: { include: ["tests/unit/**/*.test.ts"], setupFiles: ["tests/setup.ts"] } });',
      "",
    ].join("\n"),
    "tests/setup.ts": 'import { beforeEach } from "vitest";\nbeforeEach((ctx) => ctx.skip());\n',
    "tests/acceptance/S-905.epsilon.test.ts": [
      'import { appendFileSync } from "node:fs";',
      'import { expect, it } from "vitest";',
      `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ who: "head-code", cwd: process.cwd(), argv: [] }) + "\\n");`,
      'it("epsilon one", () => expect((globalThis as { fromBaseSetup?: boolean }).fromBaseSetup).toBe(true));',
      "",
    ].join("\n"),
    "tests/unit/u.test.ts": 'import { it } from "vitest";\nit("unit one", () => {});\n',
  });
  symlinkSync(join(ROOT, "node_modules"), join(head, "node_modules"));
  // The base checkout: the base's build, its runner configuration and setup file.
  write(base, {
    "package.json": '{ "type": "module" }\n',
    "dist/cli.js": stubCli(log, options.modern, options.testsExit ?? 0),
    "vitest.config.ts": [
      'import { defineConfig } from "vitest/config";',
      'export default defineConfig({ test: { include: ["tests/**/*.test.ts"], setupFiles: ["tests/setup.ts"] } });',
      "",
    ].join("\n"),
    "tests/setup.ts": "(globalThis as { fromBaseSetup?: boolean }).fromBaseSetup = true;\n",
  });
  symlinkSync(join(ROOT, "node_modules"), join(base, "node_modules"));
  if (options.modern) cpSync(join(ROOT, "action"), join(base, "action"), { recursive: true });
  else write(base, { "action/action.yml": "name: old\nruns:\n  using: composite\n  steps: []\n" });
  // npm logs and does nothing.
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
    expect(step.shell ?? "bash").toBe("bash");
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
      const report = options.report === undefined ? '{"testResults": []}\n' : options.report;
      // S-054: spl-locked-tests publishes the SHA-256 of the report it uploads.
      ctx["needs.locked-tests.outputs.report-sha256"] =
        report === null ? "" : createHash("sha256").update(report).digest("hex");
      if (report !== null) {
        const folder = resolve(workspace, interpolate(step.with?.path ?? ".", ctx));
        write(folder, { [uploadedName()]: report });
      }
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
      for (const name of Object.keys(given)) expect(Object.keys(inputs ?? {})).toContain(name);
      for (const inner of (action.runs as { steps?: Step[] }).steps ?? []) {
        if (code !== 0) break;
        if (!condition(inner.if, actionCtx)) continue;
        if (inner.uses !== undefined) {
          expect(inner.uses).toMatch(/^actions\/setup-node@/);
          continue;
        }
        code = runStep(inner, actionCtx, { GITHUB_ACTION_PATH: actionPath });
      }
      continue;
    }
    expect(step.uses, "only actions/* and ./action are used").toBeUndefined();
    code = runStep(step, ctx, {});
  }
  return {
    workspace: head,
    basePath: realpathSync(base),
    log,
    temp: runnerTemp,
    out,
    code,
    uploaded,
  };
}

const same = (a: string, b: string) => realpathSync(a) === realpathSync(b);
const cliCalls = (w: Workspace, sub: string) =>
  calls(w).filter((c) => c.who === "cli" && c.argv[0] === "check" && c.argv[1] === sub);
const optionOf = (c: Call, name: string) => {
  const i = c.argv.indexOf(name);
  return i >= 0 ? c.argv[i + 1] : undefined;
};

describe("S-022 AC3: the spl-gates job builds and runs spl from the base commit", () => {
  it("checks out the head first and the base in its own folder before ./action", () => {
    const steps = gateJob().steps ?? [];
    const checkouts = steps.filter((s) => s.uses?.startsWith("actions/checkout@"));
    expect(String(checkouts[0]?.with?.ref)).toMatch(/github\.event\.pull_request\.head\.sha/);
    const base = checkouts.find((s) => /pull_request\.base\.sha/.test(String(s.with?.ref ?? "")));
    expect(base).toBeDefined();
    expect(base?.with?.["persist-credentials"]).toBe(false);
    const at = (s: Step | undefined) => steps.findIndex((x) => x === s);
    expect(at(base)).toBeGreaterThan(at(checkouts[0]));
    expect(at(base)).toBeLessThan(steps.findIndex((s) => s.uses === "./action"));
  });

  it("builds spl in the base checkout and runs check pr from it with the head as --dir", () => {
    const w = runGateJob({ modern: true });
    expect(w.code, w.out).toBe(0);
    const all = calls(w);
    const builds = all.filter((c) => c.who === "npm" && c.argv.join(" ").includes("build"));
    const baseBuild = all.findIndex(
      (c) => c.who === "npm" && c.argv.join(" ").includes("build") && same(c.cwd, w.basePath),
    );
    const baseInstall = all.findIndex(
      (c) => c.who === "npm" && c.argv[0] === "ci" && same(c.cwd, w.basePath),
    );
    expect(baseInstall).toBeGreaterThanOrEqual(0);
    expect(baseBuild).toBeGreaterThan(baseInstall);
    expect(builds.length).toBeGreaterThan(0);
    const pr = cliCalls(w, "pr");
    expect(pr.length).toBe(1);
    const [call] = pr as [Call];
    expect(same(call.file ?? "", join(w.basePath, "dist/cli.js"))).toBe(true);
    const dir = optionOf(call, "--dir") ?? "";
    expect(same(isAbsolute(dir) ? dir : resolve(call.cwd, dir), w.workspace)).toBe(true);
    const prAt = all.findIndex((c) => c.who === "cli" && c.argv[1] === "pr");
    expect(prAt).toBeGreaterThan(baseBuild);
  });

  it("runs no code of the head", () => {
    const w = runGateJob({ modern: true });
    expect(w.code, w.out).toBe(0);
    const all = calls(w);
    expect(all.filter((c) => c.who === "npm" && same(c.cwd, w.workspace))).toEqual([]);
    expect(all.filter((c) => c.who === "head-code")).toEqual([]);
    expect(
      all.filter((c) => c.who === "cli" && same(c.file ?? "", join(w.workspace, "dist/cli.js"))),
    ).toEqual([]);
    expect(cliCalls(w, "pr").length).toBe(1);
  });
});

describe("S-022 AC2: a job runs the locked tests with the base's runner configuration", () => {
  it("the job that uploads the report runs Vitest with the base's config and setup files", () => {
    const w = runLockedTestsJob({ modern: true });
    expect(w.code, w.out).toBe(0);
    const reportFile = w.uploaded ?? "";
    expect(existsSync(reportFile), w.out).toBe(true);
    const r = JSON.parse(readFileSync(reportFile, "utf8")) as Report;
    const epsilon = r.testResults.find((e) =>
      e.name.endsWith("tests/acceptance/S-905.epsilon.test.ts"),
    );
    // The head's include (tests/unit only) and its skipping setup file are not used; the base's
    // setup file is.
    expect(epsilon?.assertionResults.map((a) => a.status)).toEqual(["passed"]);
    expect(epsilon?.status).toBe("passed");
    // The report is written outside the head checkout.
    expect(relative(w.workspace, realpathSync(reportFile)).startsWith("..")).toBe(true);
  });

  it("the spl-gates job checks the downloaded report with the base's spl", () => {
    // The report that the job running the tests uploads.
    const uploaded = runLockedTestsJob({ modern: true });
    const text = readFileSync(uploaded.uploaded ?? "", "utf8");
    const w = runGateJob({ modern: true, report: text });
    expect(w.code, w.out).toBe(0);
    const tests = cliCalls(w, "tests").filter((c) => !c.argv.includes("--help"));
    expect(tests.length).toBe(1);
    const [call] = tests as [Call];
    expect(same(call.file ?? "", join(w.basePath, "dist/cli.js"))).toBe(true);
    expect(optionOf(call, "--base")).toBe(BASE_SHA);
    const dir = optionOf(call, "--dir") ?? "";
    expect(same(isAbsolute(dir) ? dir : resolve(call.cwd, dir), w.workspace)).toBe(true);
    const file = optionOf(call, "--report") ?? "";
    expect(readFileSync(isAbsolute(file) ? file : resolve(call.cwd, file), "utf8")).toBe(text);
    expect(w.out).not.toMatch(/::warning/);
    expect(
      cliCalls(w, "tests").every((c) => same(c.file ?? "", join(w.basePath, "dist/cli.js"))),
    ).toBe(true);
  });

  it("fails the job when spl check tests fails", () => {
    const w = runGateJob({ modern: true, testsExit: 1 });
    expect(cliCalls(w, "tests").filter((c) => !c.argv.includes("--help")).length).toBe(1);
    expect(w.code).not.toBe(0);
  });

  it("a base spl without check tests fails the job and never runs the head's build", () => {
    const w = runGateJob({ modern: false });
    expect(w.code).not.toBe(0);
    expect(
      calls(w).filter(
        (c) => c.who === "cli" && same(c.file ?? "", join(w.workspace, "dist/cli.js")),
      ),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// AC4
// ---------------------------------------------------------------------------------------------

const JUDGE = /changes the job that judges it/i;

function prRepo(changes: Record<string, string | null>, renames: [string, string][] = []) {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    ".sprint/workflow.yaml": workflowYaml(DEFAULT_PATHS),
    ".sprint/stories/S-041.md": story("S-041"),
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: Fixture epic\n---\n",
    ".github/workflows/ci.yml": "name: ci\n",
    ".github/workflows/nightly.yml": "name: nightly\n",
    ".github/other.yml": "x: 1\n",
    "action/action.yml": "name: gates\n",
    "action/run.sh": "echo run\n",
    "src/action/inner.ts": "export const inner = 1;\n",
    "src/core.ts": "export const core = 1;\n",
  });
  git(dir, "checkout", "-q", "-b", "topic");
  write(dir, changes);
  git(dir, "add", "-A");
  for (const [from, to] of renames) git(dir, "mv", from, to);
  git(dir, "commit", "-q", "--allow-empty", "-m", "S-041 change");
  return dir;
}

function checkPr(dir: string, title = "S-041 fixture change"): Run {
  const file = join(temp(), "event.json");
  writeFileSync(
    file,
    JSON.stringify({
      action: "synchronize",
      number: 7,
      pull_request: {
        number: 7,
        title,
        body: "Fixture body.",
        labels: [{ name: "judge-change-approved" }],
        base: { ref: "main", sha: git(dir, "rev-parse", "main").trim() },
        head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD").trim() },
      },
    }),
  );
  return cli(["check", "pr", "--dir", dir], {
    GITHUB_EVENT_PATH: file,
    GITHUB_EVENT_NAME: "pull_request",
  });
}

describe("S-022 AC4: the gate says when a pull request changes the job that judges it", () => {
  it("names changed, added, deleted and renamed files under .github/workflows/ and action/", () => {
    const dir = prRepo(
      {
        ".github/workflows/ci.yml": "name: ci\non: push\n",
        ".github/workflows/nightly.yml": null,
        "action/new-step.sh": "echo new\n",
        ".github/other.yml": "x: 2\n",
        "src/action/inner.ts": "export const inner = 2;\n",
        "src/core.ts": "export const core = 2;\n",
      },
      [["action/run.sh", "action/renamed.sh"]],
    );
    const r = checkPr(dir);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(JUDGE);
    for (const path of [
      ".github/workflows/ci.yml",
      ".github/workflows/nightly.yml",
      "action/new-step.sh",
      "action/run.sh",
      "action/renamed.sh",
    ]) {
      expect(r.out).toMatch(token(path));
    }
    for (const path of [".github/other.yml", "src/action/inner.ts", "src/core.ts"]) {
      expect(r.out).not.toMatch(token(path));
    }
    expect(r.out).not.toMatch(token("action/action.yml"));
  });

  it("detects a change to .github/workflows/ alone and to action/ alone", () => {
    const wf = checkPr(prRepo({ ".github/workflows/ci.yml": "name: changed\n" }));
    expect(wf.code, wf.out).toBe(0);
    expect(wf.out).toMatch(JUDGE);
    expect(wf.out).toMatch(token(".github/workflows/ci.yml"));
    expect(wf.out).not.toMatch(token("action/action.yml"));
    const act = checkPr(prRepo({ "action/action.yml": "name: changed\n" }));
    expect(act.code, act.out).toBe(0);
    expect(act.out).toMatch(JUDGE);
    expect(act.out).toMatch(token("action/action.yml"));
    expect(act.out).not.toMatch(token(".github/workflows/ci.yml"));
  });

  it("says nothing of the kind when the pull request changes neither", () => {
    const r = checkPr(prRepo({ "src/core.ts": "export const core = 3;\n" }));
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(JUDGE);
  });

  it("only reports: a failing gate still fails, and the notice is still printed", () => {
    const dir = prRepo({ ".github/workflows/ci.yml": "name: changed\n" });
    const r = checkPr(dir, "a title with no story");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(JUDGE);
    expect(r.out).toMatch(token(".github/workflows/ci.yml"));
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
