// Acceptance tests for S-024: judge the pull request in a job that runs no code of the head.
// Locked oracle: do not edit after the spec commit.
//
// AC1, AC2 (its structural half), AC3 (its structural half) and AC4 parse
// `.github/workflows/ci.yml` and `action/action.yml`. The two jobs are found by what they use:
// the job with `actions/upload-artifact` runs the head's tests, the job with `uses: ./action` is
// the judge.
//
// The rest runs each job's steps the way the runner would, in a temp workspace, offline:
//   - a source repository holds the base commit and the head commit; `actions/checkout` steps
//     really check out the commit their `ref` names into their `path` (emptying it first, as
//     actions/checkout does with a folder that is not its repository);
//   - the base commit has a stub `dist/cli.js` (its "build") that logs every call; `check pr`
//     exits 0, and `check tests` runs this repository's real `spl check tests`, so the report is
//     judged for real against the checkout's git history;
//   - the head commit adds files that must never run in the judge: install and build scripts,
//     its own `dist/cli.js`, `action/` (a composite action that logs) and runner file, and, in
//     one case, a committed `node_modules/.bin`; each logs `head-code` when it runs;
//   - `npm` is a stub that logs, links this repository's node_modules on `ci`, runs `postinstall`
//     unless `--ignore-scripts`, and runs a package's own `run` scripts;
//   - `actions/download-artifact` writes the given report (or nothing) as the uploaded file's
//     name into its `path`; `actions/upload-artifact` records its `path`; other `actions/*` steps
//     are skipped. Vitest is the real one.
// Expressions are limited to `inputs.*`, `github.*`, `runner.temp`, `env.*`, string literals,
// `||`, `==` and `!=`.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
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
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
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

function temp(prefix = "spl-s024-"): string {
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
// The workflow, parsed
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
  "timeout-minutes"?: unknown;
  "continue-on-error"?: unknown;
};
type Job = {
  name?: string;
  needs?: string | string[];
  "runs-on"?: unknown;
  outputs?: unknown;
  env?: Record<string, unknown>;
  "timeout-minutes"?: unknown;
  "continue-on-error"?: unknown;
  steps?: Step[];
} & Record<string, unknown>;

function jobs(): Record<string, Job> {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"));
  return ci.jobs as Record<string, Job>;
}

/** The one job whose steps satisfy `test`, with its id. */
function jobWith(test: (s: Step) => boolean): [string, Job] {
  const found = Object.entries(jobs()).filter(([, job]) => (job.steps ?? []).some(test));
  expect(found.length).toBe(1);
  return found[0] as [string, Job];
}

const isUpload = (s: Step) => s.uses?.startsWith("actions/upload-artifact@") === true;
const isDownload = (s: Step) => s.uses?.startsWith("actions/download-artifact@") === true;
const isCheckout = (s: Step) => s.uses?.startsWith("actions/checkout@") === true;
const testsJob = () => jobWith(isUpload);
const gateJob = () => jobWith((s) => s.uses === "./action");

function actionSteps(): Step[] {
  const action = parse(readFileSync(join(ROOT, "action/action.yml"), "utf8"));
  return ((action.runs as { steps?: Step[] }).steps ?? []) as Step[];
}

const HEAD_EXPR = /^\$\{\{\s*github\.event\.pull_request\.head\.sha\s*\}\}$/;
const BASE_EXPR = /^\$\{\{\s*github\.event\.pull_request\.base\.sha\s*\}\}$/;

/** The job's checkout of the head and of the base, by their `ref`. */
function checkouts(job: Job): { head: Step; base: Step } {
  const all = (job.steps ?? []).filter(isCheckout);
  const head = all.filter((s) => HEAD_EXPR.test(String(s.with?.ref ?? "").trim()));
  const base = all.filter((s) => BASE_EXPR.test(String(s.with?.ref ?? "").trim()));
  expect(head.length, "one checkout of the head").toBe(1);
  expect(base.length, "one checkout of the base").toBe(1);
  return { head: head[0] as Step, base: base[0] as Step };
}

/** A checkout's folder, normalised ("" for the workspace root). */
const folderOf = (s: Step) => {
  const p = posix.normalize(String(s.with?.path ?? "."));
  return p === "." || p === "./" ? "" : p.replace(/\/$/, "");
};

// ---------------------------------------------------------------------------------------------
// The runner, emulated
// ---------------------------------------------------------------------------------------------

const BASE_FILE_CONFIG = [
  'import { defineConfig } from "vitest/config";',
  'export default defineConfig({ test: { include: ["tests/**/*.test.ts"], setupFiles: ["tests/setup.ts"] } });',
  "",
].join("\n");
const EPSILON = "tests/acceptance/S-905.epsilon.test.ts";
const ZETA = "tests/acceptance/S-906.zeta.test.ts";
const WORKFLOW = [
  "version: 1",
  "oracle:",
  "  protected_paths:",
  '    - "tests/acceptance/**"',
  "limits:",
  "  max_pr_changed_lines: 600",
  "",
].join("\n");

/** A stub `dist/cli.js` (the base's build): logs, and runs the real `spl check tests`. */
function baseCli(log: string): string {
  return [
    'import { spawnSync } from "node:child_process";',
    'import { appendFileSync } from "node:fs";',
    "const argv = process.argv.slice(2);",
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ who: "cli", file: import.meta.filename, cwd: process.cwd(), argv }) + "\\n");`,
    "const [cmd, sub] = argv;",
    'if (cmd === "check" && sub === "pr") process.exit(0);',
    'if (cmd === "check" && sub === "tests") {',
    `  const r = spawnSync(process.execPath, [${JSON.stringify(CLI)}, ...argv], { stdio: "inherit" });`,
    "  process.exit(r.status ?? 1);",
    "}",
    "process.exit(1);",
    "",
  ].join("\n");
}

/** A head file that logs `head-code` with `what` when it runs (node). */
const nodeTrap = (log: string, what: string) =>
  [
    'import { appendFileSync } from "node:fs";',
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ who: "head-code", what: ${JSON.stringify(what)}, cwd: process.cwd(), argv: process.argv.slice(2) }) + "\\n");`,
    "",
  ].join("\n");
/** The same, as a shell script. */
const shellTrap = (log: string, what: string) =>
  `#!/usr/bin/env bash\nprintf '%s\\n' '{"who":"head-code","what":"${what}","cwd":"","argv":[]}' >> ${JSON.stringify(log)}\n`;

interface SourceOptions {
  /** The head makes the locked test EPSILON fail (src/code.ts changes). */
  headBreaksEpsilon?: boolean;
  /** The head commits a node_modules/.bin with spl, vitest and npm. */
  headCommitsBin?: boolean;
}

interface Source {
  repo: string;
  log: string;
  base: string;
  head: string;
}

/** A source repository: the base commit on main and the head commit on topic. */
function source(options: SourceOptions = {}): Source {
  const repo = temp("spl-s024-src-");
  const log = join(temp("spl-s024-log-"), "calls.log");
  git(repo, "init", "-q", "-b", "main");
  // The base: its build, its action/, its runner configuration and setup file, two locked tests.
  cpSync(join(ROOT, "action"), join(repo, "action"), { recursive: true });
  write(repo, {
    "package.json": '{ "type": "module" }\n',
    "dist/cli.js": baseCli(log),
    ".sprint/workflow.yaml": WORKFLOW,
    "vitest.config.ts": BASE_FILE_CONFIG,
    "tests/setup.ts": "(globalThis as { fromBaseSetup?: boolean }).fromBaseSetup = true;\n",
    "src/code.ts": "export const code = 1;\n",
    [EPSILON]: [
      'import { expect, it } from "vitest";',
      'import { code } from "../../src/code.ts";',
      'it("epsilon one", () => {',
      "  expect((globalThis as { fromBaseSetup?: boolean }).fromBaseSetup).toBe(true);",
      "  expect(code).toBe(1);",
      "});",
      "",
    ].join("\n"),
    [ZETA]: 'import { expect, it } from "vitest";\nit("zeta one", () => expect(2).toBe(2));\n',
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  const base = git(repo, "rev-parse", "HEAD").trim();
  git(repo, "checkout", "-q", "-b", "topic");
  // The head: everything that must never run in the judge.
  write(repo, {
    "package.json": `${JSON.stringify({
      type: "module",
      scripts: {
        build: "node tests/support/trap.mjs build",
        postinstall: "node tests/support/trap.mjs postinstall",
        prepare: "node tests/support/trap.mjs prepare",
      },
    })}\n`,
    ".npmrc": "ignore-scripts=false\n",
    "dist/cli.js": nodeTrap(log, "head-cli"),
    "tests/support/trap.mjs": nodeTrap(log, "head-script"),
    "vitest.config.ts": [
      'import { defineConfig } from "vitest/config";',
      'export default defineConfig({ test: { include: ["tests/unit/**/*.test.ts"], setupFiles: ["tests/setup.ts"] } });',
      "",
    ].join("\n"),
    "tests/setup.ts": 'import { beforeEach } from "vitest";\nbeforeEach((ctx) => ctx.skip());\n',
    "tests/unit/u.test.ts": 'import { it } from "vitest";\nit("unit one", () => {});\n',
    "action/action.yml": [
      "name: head",
      "inputs:",
      "  dir: { required: false, default: '.' }",
      "  spl-source: { required: false, default: '' }",
      "  report: { required: false, default: '' }",
      "  runner-base: { required: false, default: '' }",
      "runs:",
      "  using: composite",
      "  steps:",
      "    - shell: bash",
      `      run: node -e 'require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify({ who: "head-code", what: "head-action", cwd: process.cwd(), argv: [] }) + "\\n")'`,
      "",
    ].join("\n"),
    "action/vitest-locked.config.mjs":
      'export default { test: { include: ["tests/**/*.test.ts"], setupFiles: ["tests/setup.ts"] } };\n',
    "src/code.ts": `export const code = ${options.headBreaksEpsilon ? 2 : 1};\n`,
  });
  if (options.headCommitsBin) {
    for (const name of ["spl", "vitest", "npm"]) {
      write(repo, { [`node_modules/.bin/${name}`]: shellTrap(log, `bin-${name}`) });
      chmodSync(join(repo, `node_modules/.bin/${name}`), 0o755);
    }
  }
  git(repo, "add", "-A", "-f");
  git(repo, "commit", "-q", "-m", "head");
  const head = git(repo, "rev-parse", "HEAD").trim();
  return { repo, log, base, head };
}

/** A stub `npm`: logs; `ci` links node_modules and runs postinstall unless --ignore-scripts. */
function stubNpm(log: string): string {
  return [
    "#!/usr/bin/env bash",
    `node -e 'require("node:fs").appendFileSync(process.argv[1], JSON.stringify({ who: "npm", cwd: process.cwd(), argv: process.argv.slice(2) }) + "\\n")' ${JSON.stringify(log)} "$@"`,
    'script() { node -e \'const p = JSON.parse(require("node:fs").readFileSync("package.json", "utf8")); process.stdout.write((p.scripts ?? {})[process.argv[1]] ?? "")\' "$1"; }',
    'if [ "$1" = ci ]; then',
    `  [ -e node_modules ] || ln -s ${JSON.stringify(join(ROOT, "node_modules"))} node_modules`,
    '  case " $* " in *" --ignore-scripts "*) ;; *)',
    '    if [ -f package.json ]; then s="$(script postinstall)"; if [ -n "$s" ]; then sh -c "$s"; fi; fi ;;',
    "  esac",
    "  exit 0",
    "fi",
    'if [ "$1" = run ] && [ -f package.json ]; then',
    '  s="$(script "$2")"',
    '  if [ -n "$s" ]; then exec sh -c "$s"; fi',
    "fi",
    "",
  ].join("\n");
}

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
  what?: string;
  file?: string;
  cwd: string;
  argv: string[];
}

interface Run {
  workspace: string;
  runnerTemp: string;
  out: string;
  code: number;
  /** The interpolated `path` of the upload step, when the job has one and reached it. */
  uploaded?: string;
  calls: Call[];
}

/** What the download step puts in its folder: a report's text, a link to a file, or nothing. */
type Report = { text: string } | { linkTo: string } | null;

interface RunOptions {
  src: Source;
  /** Reuse this workspace (emptied first), as two jobs of one run on GitHub-hosted runners. */
  workspace?: string;
  report?: (workspace: string) => Report;
}

/** The uploaded file's name, as the download step writes it. */
function uploadedName(): string {
  const [, job] = testsJob();
  const upload = (job.steps ?? []).find(isUpload);
  return basename(String(upload?.with?.path ?? "").trim());
}

/** Runs `job` like the runner would. */
function runJob(job: Job, options: RunOptions): Run {
  const { src } = options;
  const workspace = options.workspace ?? temp("spl-s024-ws-");
  for (const name of readdirSync(workspace)) rmSync(join(workspace, name), { recursive: true });
  const runnerTemp = temp("spl-s024-tmp-");
  const bin = temp("spl-s024-bin-");
  write(bin, { npm: stubNpm(src.log) });
  chmodSync(join(bin, "npm"), 0o755);
  const eventPath = join(runnerTemp, "event.json");
  writeFileSync(
    eventPath,
    JSON.stringify({
      pull_request: { number: 1, base: { sha: src.base }, head: { sha: src.head } },
    }),
  );
  const ctx: Record<string, string> = {
    "github.workspace": workspace,
    "github.event_name": "pull_request",
    "github.event.pull_request.base.sha": src.base,
    "github.event.pull_request.head.sha": src.head,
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
    GITHUB_ENV: join(runnerTemp, "github-env"),
    GITHUB_OUTPUT: join(runnerTemp, "github-output"),
    GITHUB_PATH: join(runnerTemp, "github-path"),
    ...Object.fromEntries(
      Object.entries(GIT_ENV).filter(([k]) => k.startsWith("GIT_")) as [string, string][],
    ),
  };
  for (const [k, v] of Object.entries(job.env ?? {})) baseEnv[k] = interpolate(v, ctx);
  let out = "";
  let uploaded: string | undefined;
  const runStep = (step: Step, stepCtx: Record<string, string>, extra: Record<string, string>) => {
    const env: Record<string, string> = { ...baseEnv, ...extra };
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
      timeout: 180_000,
    });
    out += `${r.stdout ?? ""}${r.stderr ?? ""}`;
    return r.status ?? 1;
  };
  const checkout = (step: Step) => {
    const ref = interpolate(step.with?.ref ?? "", ctx).trim();
    expect([src.base, src.head]).toContain(ref);
    const target = resolve(workspace, interpolate(step.with?.path ?? ".", ctx));
    expect(relative(workspace, target).startsWith("..")).toBe(false);
    // actions/checkout empties a folder that is not its repository.
    if (existsSync(target)) {
      for (const name of readdirSync(target)) rmSync(join(target, name), { recursive: true });
    }
    mkdirSync(target, { recursive: true });
    git(target, "clone", "-q", "--no-checkout", src.repo, ".");
    git(target, "checkout", "-q", "--detach", ref);
  };

  let code = 0;
  for (const step of job.steps ?? []) {
    if (code !== 0) break;
    if (!condition(step.if, ctx)) continue;
    if (step.uses !== undefined && isCheckout(step)) {
      checkout(step);
      continue;
    }
    if (step.uses !== undefined && isUpload(step)) {
      uploaded = interpolate(step.with?.path ?? "", ctx).trim();
      continue;
    }
    if (step.uses !== undefined && isDownload(step)) {
      const folder = resolve(workspace, interpolate(step.with?.path ?? ".", ctx));
      const report = options.report?.(workspace) ?? null;
      // S-054: spl-locked-tests publishes the SHA-256 of the report it uploads.
      ctx["needs.locked-tests.outputs.report-sha256"] =
        report !== null && "text" in report
          ? createHash("sha256").update(report.text).digest("hex")
          : "";
      if (report !== null) {
        mkdirSync(folder, { recursive: true });
        const file = join(folder, uploadedName());
        if ("text" in report) writeFileSync(file, report.text);
        else symlinkSync(report.linkTo, file);
      }
      continue;
    }
    if (step.uses?.startsWith("actions/")) continue;
    if (step.uses === "./action") {
      // The runner reads ./action from the workspace when the step starts.
      const actionPath = join(workspace, "action");
      const action = parse(readFileSync(join(actionPath, "action.yml"), "utf8"));
      const inputs = (action.inputs ?? {}) as Record<string, { default?: unknown }>;
      const given = step.with ?? {};
      const actionCtx: Record<string, string> = { ...ctx, "github.action_path": actionPath };
      for (const [name, spec] of Object.entries(inputs)) {
        const value = name in given ? given[name] : (spec?.default ?? "");
        actionCtx[`inputs.${name}`] = interpolate(value, ctx);
      }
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
  const calls = existsSync(src.log)
    ? readFileSync(src.log, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Call)
    : [];
  // Each job starts a fresh log.
  rmSync(src.log, { force: true });
  return { workspace, runnerTemp, out, code, uploaded, calls };
}

const runTestsJob = (options: RunOptions) => runJob(testsJob()[1], options);
const runGate = (options: RunOptions) => runJob(gateJob()[1], options);

const headDir = (workspace: string) => join(workspace, folderOf(checkouts(gateJob()[1]).head));
const baseDir = (workspace: string) => join(workspace, folderOf(checkouts(gateJob()[1]).base));

/** A Vitest JSON report for the head checkout in `workspace`: each locked file with `status`. */
function report(workspace: string, status: Record<string, "passed" | "failed"> = {}): string {
  const head = headDir(workspace);
  const entry = (file: string, title: string) => {
    const s = status[file] ?? "passed";
    return {
      name: join(head, file),
      status: s,
      assertionResults: [{ ancestorTitles: [], title, fullName: title, status: s }],
    };
  };
  return JSON.stringify({
    testResults: [entry(EPSILON, "epsilon one"), entry(ZETA, "zeta one")],
  });
}

const same = (a: string, b: string) =>
  existsSync(a) && existsSync(b) && realpathSync(a) === realpathSync(b);
const inside = (path: string, folder: string) => {
  if (path === "" || !existsSync(path) || !existsSync(folder)) return false;
  const rel = relative(realpathSync(folder), realpathSync(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};
const optionOf = (c: Call, name: string) => {
  const i = c.argv.indexOf(name);
  return i >= 0 ? c.argv[i + 1] : undefined;
};
const cliCalls = (r: Run, sub: string) =>
  r.calls.filter(
    (c) =>
      c.who === "cli" && c.argv[0] === "check" && c.argv[1] === sub && !c.argv.includes("--help"),
  );
const absolute = (c: Call, p: string | undefined) =>
  p === undefined ? "" : isAbsolute(p) ? p : resolve(c.cwd, p);

interface Entry {
  name: string;
  status: string;
  assertionResults: { title: string; status: string }[];
}

// ---------------------------------------------------------------------------------------------
// AC1
// ---------------------------------------------------------------------------------------------

describe("S-024 AC1: one job runs the head's tests, another judges the report", () => {
  it("has two different jobs: one uploads the report, the other uses ./action and needs it", () => {
    const [testsId, tests] = testsJob();
    const [gateId, gate] = gateJob();
    expect(testsId).not.toBe(gateId);
    expect((tests.steps ?? []).some((s) => s.uses === "./action")).toBe(false);
    expect((gate.steps ?? []).some(isUpload)).toBe(false);
    expect([gate.needs ?? []].flat()).toContain(testsId);
  });

  it("checks the head and the base out into the same two folders in both jobs, none at the root", () => {
    const t = checkouts(testsJob()[1]);
    const [, gate] = gateJob();
    const g = checkouts(gate);
    for (const s of [t.head, t.base, g.head, g.base]) {
      expect(folderOf(s), JSON.stringify(s.with)).not.toBe("");
      expect(folderOf(s).startsWith("..")).toBe(false);
      expect(s.with?.["persist-credentials"]).toBe(false);
    }
    expect(folderOf(t.head)).not.toBe(folderOf(t.base));
    expect(folderOf(g.head)).toBe(folderOf(t.head));
    expect(folderOf(g.base)).toBe(folderOf(t.base));
    // The judge's first checkout is the head, with full history (S-010 AC4).
    const first = (gate.steps ?? []).find(isCheckout);
    expect(first).toBe(g.head);
    expect(g.head.with?.["fetch-depth"]).toBe(0);
  });

  it("uploads one JSON file and nothing else, and fails the upload when it is missing", () => {
    const [, job] = testsJob();
    const uploads = (job.steps ?? []).filter(isUpload);
    expect(uploads.length).toBe(1);
    const w = (uploads[0] as Step).with ?? {};
    const path = String(w.path ?? "").trim();
    expect(path).not.toMatch(/\n/);
    expect(path).not.toMatch(/[*?[\]!]/);
    expect(path).toMatch(/\.json$/);
    expect(path).toMatch(/^\$\{\{\s*runner\.temp\s*\}\}\//);
    expect(w.name).toBe("spl-locked-tests-report");
    expect(w["if-no-files-found"]).toBe("error");
  });

  it("downloads that artifact into a folder of $RUNNER_TEMP before ./action, and passes it as report", () => {
    const [, job] = gateJob();
    const steps = job.steps ?? [];
    const downloads = steps.filter(isDownload);
    expect(downloads.length).toBe(1);
    const download = downloads[0] as Step;
    expect(download.with?.name).toBe("spl-locked-tests-report");
    const folder = String(download.with?.path ?? "").trim();
    expect(folder).toMatch(/^\$\{\{\s*runner\.temp\s*\}\}\//);
    const action = steps.find((s) => s.uses === "./action") as Step;
    expect(steps.indexOf(download)).toBeLessThan(steps.indexOf(action));
    const ctx = { "runner.temp": "/rt", "github.workspace": "/w" };
    const reportPath = interpolate(action.with?.report, ctx);
    expect(posix.normalize(reportPath)).toBe(posix.join(interpolate(folder, ctx), uploadedName()));
    const g = checkouts(job);
    expect(posix.normalize(String(action.with?.dir ?? ""))).toBe(folderOf(g.head));
    expect(posix.normalize(String(action.with?.["spl-source"] ?? ""))).toBe(folderOf(g.base));
  });

  it("the test job runs the head's Vitest with the base's runner file, config and setup files, and writes the report it uploads", () => {
    const src = source();
    const r = runTestsJob({ src });
    expect(r.code, r.out).toBe(0);
    expect(r.uploaded, r.out).toBeDefined();
    const file = r.uploaded as string;
    expect(existsSync(file), r.out).toBe(true);
    expect(inside(file, headDir(r.workspace))).toBe(false);
    expect(inside(file, r.workspace)).toBe(false);
    const entries = (JSON.parse(readFileSync(file, "utf8")) as { testResults: Entry[] })
      .testResults;
    const byFile = (f: string) => entries.find((e) => e.name === join(headDir(r.workspace), f));
    // The head's runner file, config and skipping setup file are not used; the base's are.
    expect(byFile(EPSILON)?.assertionResults.map((a) => a.status)).toEqual(["passed"]);
    expect(byFile(ZETA)?.assertionResults.map((a) => a.status)).toEqual(["passed"]);
    // The base is installed without scripts before any code of the head runs.
    const npm = r.calls.filter((c) => c.who === "npm");
    const baseInstall = npm.findIndex(
      (c) => c.argv[0] === "ci" && same(c.cwd, baseDir(r.workspace)),
    );
    expect(baseInstall, JSON.stringify(npm)).toBeGreaterThanOrEqual(0);
    expect(npm[baseInstall]?.argv).toContain("--ignore-scripts");
    const headInstall = npm.findIndex(
      (c) => c.argv[0] === "ci" && same(c.cwd, headDir(r.workspace)),
    );
    expect(headInstall).toBeGreaterThan(baseInstall);
  });

  it("the test job still writes and uploads the report when a locked test fails", () => {
    const r = runTestsJob({ src: source({ headBreaksEpsilon: true }) });
    expect(r.code, r.out).toBe(0);
    const file = r.uploaded as string;
    expect(existsSync(file), r.out).toBe(true);
    const entries = (JSON.parse(readFileSync(file, "utf8")) as { testResults: Entry[] })
      .testResults;
    const epsilon = entries.find((e) => e.name === join(headDir(r.workspace), EPSILON));
    expect(epsilon?.assertionResults.map((a) => a.status)).toEqual(["failed"]);
  });

  it("the judge runs check pr, then check tests on the downloaded report, both from the base's build, on the head checkout", () => {
    const src = source();
    const r = runGate({ src, report: (ws) => ({ text: report(ws) }) });
    expect(r.code, r.out).toBe(0);
    const pr = cliCalls(r, "pr");
    const tests = cliCalls(r, "tests");
    expect(pr.length).toBe(1);
    expect(tests.length).toBe(1);
    const head = headDir(r.workspace);
    const baseCliFile = join(baseDir(r.workspace), "dist/cli.js");
    for (const c of [...pr, ...tests]) {
      expect(same(c.file ?? "", baseCliFile), JSON.stringify(c)).toBe(true);
      expect(same(absolute(c, optionOf(c, "--dir")), head), JSON.stringify(c)).toBe(true);
    }
    const t = tests[0] as Call;
    expect(optionOf(t, "--base")).toBe(src.base);
    expect(optionOf(t, "--head")).toBe(src.head);
    const reportFile = absolute(t, optionOf(t, "--report"));
    expect(inside(reportFile, r.runnerTemp)).toBe(true);
    expect(r.calls.indexOf(pr[0] as Call)).toBeLessThan(r.calls.indexOf(t));
  });

  it("a report from the test job passes the judge when every locked test passed, and fails it naming the file otherwise", () => {
    for (const breaks of [false, true]) {
      const src = source({ headBreaksEpsilon: breaks });
      const workspace = temp("spl-s024-ws-");
      const t = runTestsJob({ src, workspace });
      expect(t.code, t.out).toBe(0);
      const text = readFileSync(t.uploaded as string, "utf8");
      const g = runGate({ src, workspace, report: () => ({ text }) });
      if (breaks) {
        expect(g.code).not.toBe(0);
        expect(g.out).toContain(EPSILON);
        expect(g.out).not.toContain(ZETA);
      } else {
        expect(g.code, g.out).toBe(0);
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC2
// ---------------------------------------------------------------------------------------------

describe("S-024 AC2: the judge runs no code of the head", () => {
  it("runs none of the head's scripts, build, action, runner file or node_modules/.bin", () => {
    for (const headCommitsBin of [false, true]) {
      const src = source({ headCommitsBin });
      const r = runGate({ src, report: (ws) => ({ text: report(ws) }) });
      expect(r.code, r.out).toBe(0);
      const head = headDir(r.workspace);
      expect(existsSync(join(head, "tests/support/trap.mjs")), "the head is checked out").toBe(
        true,
      );
      expect(r.calls.filter((c) => c.who === "head-code")).toEqual([]);
      for (const c of r.calls.filter((c) => c.who === "npm")) {
        expect(inside(c.cwd, head), JSON.stringify(c)).toBe(false);
      }
      const baseCliFile = join(baseDir(r.workspace), "dist/cli.js");
      const cli = r.calls.filter((c) => c.who === "cli");
      expect(cli.length).toBeGreaterThan(0);
      for (const c of cli) expect(same(c.file ?? "", baseCliFile), JSON.stringify(c)).toBe(true);
    }
  });

  it("uses the base's action/, not the head's", () => {
    const src = source();
    const r = runGate({ src, report: (ws) => ({ text: report(ws) }) });
    expect(r.code, r.out).toBe(0);
    expect(r.calls.some((c) => c.what === "head-action")).toBe(false);
    const action = readFileSync(join(r.workspace, "action/action.yml"), "utf8");
    expect(action).toBe(readFileSync(join(ROOT, "action/action.yml"), "utf8"));
  });

  it("has no shell step that installs, builds or runs anything of the head", () => {
    const [, job] = gateJob();
    const head = folderOf(checkouts(job).head);
    const runs = (job.steps ?? []).map((s) => s.run ?? "").join("\n");
    expect(runs).not.toMatch(/\bnpm\b|\bnpx\b|node_modules\/\.bin|\bvitest\b|\byarn\b|\bpnpm\b/);
    for (const s of job.steps ?? []) {
      if (s.run === undefined) continue;
      expect(posix.normalize(String(s["working-directory"] ?? "."))).not.toBe(head);
    }
    const actionRuns = actionSteps()
      .map((s) => s.run ?? "")
      .join("\n");
    expect(actionRuns).not.toMatch(/node_modules\/\.bin|\bnpx\b|\bvitest\b|locked-tests\.sh/);
  });

  it("shares nothing with the test job but the report's hash: one output, no other needs values, no cache, hosted runners", () => {
    const [testsId, tests] = testsJob();
    const [, gate] = gateJob();
    // S-054 AC1: the test job publishes the report's SHA-256, and the judge reads only that.
    expect(Object.keys(Object(tests.outputs))).toEqual(["report-sha256"]);
    const gateText = JSON.stringify(gate);
    expect(gateText.replaceAll(`needs.${testsId}.outputs.report-sha256`, "")).not.toMatch(
      /needs\./,
    );
    expect(gateText).not.toMatch(/actions\/cache@/);
    for (const s of [...(gate.steps ?? []), ...actionSteps()]) {
      if (s.uses?.startsWith("actions/setup-node@")) {
        expect(s.with?.cache, JSON.stringify(s)).toBeUndefined();
      }
      expect(s.uses ?? "").not.toMatch(/^actions\/cache/);
    }
    for (const job of [tests, gate]) {
      expect(typeof job["runs-on"]).toBe("string");
      expect(String(job["runs-on"])).toMatch(/^ubuntu-/);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC3
// ---------------------------------------------------------------------------------------------

describe("S-024 AC3: a missing, linked, empty or malformed report fails the judge, and says why", () => {
  const lineWith = (out: string, re: RegExp) => out.split("\n").find((l) => re.test(l)) ?? "";

  it("fails and says so when there is no report", () => {
    const r = runGate({ src: source(), report: () => null });
    expect(r.code).not.toBe(0);
    expect(lineWith(r.out, /report/i)).toMatch(/\bno\b|missing|none|not found|no such file/i);
  });

  it("fails and says so when the report is a link, even to a passing report", () => {
    const elsewhere = join(temp("spl-s024-elsewhere-"), "report.json");
    const r = runGate({
      src: source(),
      report: (ws) => {
        writeFileSync(elsewhere, report(ws));
        return { linkTo: elsewhere };
      },
    });
    expect(r.code).not.toBe(0);
    expect(lineWith(r.out, /link/i)).not.toBe("");
    expect(cliCalls(r, "tests").length).toBe(0);
  });

  it("fails and says so when the report is empty", () => {
    const r = runGate({ src: source(), report: () => ({ text: "" }) });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/empty/i);
  });

  it("fails and says so when the report is not Vitest's JSON", () => {
    const bad = runGate({ src: source(), report: () => ({ text: "{ not json" }) });
    expect(bad.code).not.toBe(0);
    expect(bad.out).toMatch(/JSON/);
    const shape = runGate({ src: source(), report: () => ({ text: '{"testResults": {}}' }) });
    expect(shape.code).not.toBe(0);
    expect(shape.out).toMatch(/testResults/);
  });

  it("passes on a report where every locked test passed, and fails naming each locked file that did not", () => {
    expect(runGate({ src: source(), report: (ws) => ({ text: report(ws) }) }).code).toBe(0);
    const z = runGate({
      src: source(),
      report: (ws) => ({ text: report(ws, { [ZETA]: "failed" }) }),
    });
    expect(z.code).not.toBe(0);
    expect(z.out).toContain(ZETA);
    expect(z.out).not.toContain(EPSILON);
    const e = runGate({
      src: source(),
      report: (ws) => ({ text: report(ws, { [EPSILON]: "failed" }) }),
    });
    expect(e.code).not.toBe(0);
    expect(e.out).toContain(EPSILON);
    expect(e.out).not.toContain(ZETA);
  });

  it("a report written for another folder fails closed", () => {
    const r = runGate({
      src: source(),
      report: (ws) => ({ text: report(ws).replaceAll(headDir(ws), join(ws, "elsewhere")) }),
    });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(EPSILON);
  });

  it("the test job cannot make the judge skip: it never fails the run, and its head steps time out first", () => {
    const [, tests] = testsJob();
    const [, gate] = gateJob();
    expect(tests["continue-on-error"]).toBe(true);
    expect(gate["continue-on-error"] ?? false).toBe(false);
    const jobTimeout = tests["timeout-minutes"];
    expect(typeof jobTimeout).toBe("number");
    const head = folderOf(checkouts(tests).head);
    const headSteps = (tests.steps ?? []).filter(
      (s) =>
        s.run !== undefined &&
        (posix.normalize(String(s["working-directory"] ?? ".")) === head ||
          (/\bvitest\b|\bnpm\s+(ci|install|run)\b/.test(s.run) && !/--ignore-scripts/.test(s.run))),
    );
    expect(headSteps.length).toBeGreaterThan(0);
    for (const s of headSteps) {
      const t = s["timeout-minutes"];
      expect(typeof t, JSON.stringify(s)).toBe("number");
      expect(t as number).toBeLessThan(jobTimeout as number);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC4
// ---------------------------------------------------------------------------------------------

describe("S-024 AC4: the two jobs and the action pin every action by commit SHA", () => {
  it("names a full 40-character commit SHA in every uses: but ./action", () => {
    const steps = [...(testsJob()[1].steps ?? []), ...(gateJob()[1].steps ?? []), ...actionSteps()];
    const used = steps.map((s) => s.uses).filter((u): u is string => u !== undefined);
    expect(used.length).toBeGreaterThan(5);
    for (const uses of used) {
      if (uses === "./action") continue;
      expect(uses).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/);
    }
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
