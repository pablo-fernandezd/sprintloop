// Stricter acceptance tests for S-024, written by the clean-context reviewer of PR #114 under
// ADR 0008. Locked oracle once committed: do not edit.
//
// They assert only what S-024's criteria already require, and kill these mutants, which pass
// every locked test of S-010, S-022 and S-024 and the checks of `S-024.judge-job-strict.test.ts`:
//   - B1: the test job never builds the head (AC1: "installs and builds the head in `head`");
//   - B3: the test job runs the Vitest of the base's install, not the head's (AC1: "runs the
//     head's Vitest there");
//   - H5: when the base's `action.yml` does not mention `spl check tests` (a base from before
//     S-022), the copy step falls back to the head's `action/` instead of failing, so the
//     head's action runs in the judge (AC2: "no file of the head runs"; AC1: "makes `./action`
//     the base's `action/`");
//   - T5: the head's work is split over two steps of 15 minutes each in a job of 20, so a head
//     that hangs both reaches the job's timeout, which cancels the job and skips the judge (AC3:
//     "its head step a `timeout-minutes` below the job's, so `spl-gates` still runs").
//
// The harness below is a copy of the one in `S-024.judge-job.test.ts` (that file exports
// nothing): it runs each job's steps the way the runner would, in a temp workspace, offline, with
// isolated git config. The head of the B3 test also commits a `vitest` package whose binary logs
// its call, and the H5 test moves the base to a commit whose `action/` is from before S-022.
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
import { basename, dirname, join, posix, relative, resolve } from "node:path";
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

// ---------------------------------------------------------------------------------------------
// Strict tests
// ---------------------------------------------------------------------------------------------

/** The head checkout of the test job. */
const testsHeadDir = (workspace: string) =>
  join(workspace, folderOf(checkouts(testsJob()[1]).head));

/** Adds to the head commit a `vitest` package whose binary logs `head-vitest` with its argv. */
function withHeadVitest(src: Source): Source {
  write(src.repo, {
    "node_modules/vitest/package.json": `${JSON.stringify({
      name: "vitest",
      type: "module",
      bin: { vitest: "vitest.mjs" },
    })}\n`,
    "node_modules/vitest/vitest.mjs": [
      "#!/usr/bin/env node",
      'import { appendFileSync } from "node:fs";',
      `appendFileSync(${JSON.stringify(src.log)}, JSON.stringify({ who: "head-code", what: "head-vitest", cwd: process.cwd(), argv: process.argv.slice(2) }) + "\\n");`,
      "",
    ].join("\n"),
  });
  chmodSync(join(src.repo, "node_modules/vitest/vitest.mjs"), 0o755);
  mkdirSync(join(src.repo, "node_modules/.bin"), { recursive: true });
  symlinkSync("../vitest/vitest.mjs", join(src.repo, "node_modules/.bin/vitest"));
  git(src.repo, "add", "-A", "-f");
  git(src.repo, "commit", "-q", "-m", "head vitest");
  return { ...src, head: git(src.repo, "rev-parse", "HEAD").trim() };
}

/** Moves `main` to a base commit whose `action/` is from before S-022 (no `spl check tests`). */
function withOldBase(src: Source): Source {
  git(src.repo, "checkout", "-q", "main");
  write(src.repo, {
    "action/action.yml": [
      "name: old",
      "inputs:",
      "  dir: { required: false, default: '.' }",
      "  spl-source: { required: false, default: '' }",
      "runs:",
      "  using: composite",
      "  steps:",
      "    - shell: bash",
      '      run: node "$GITHUB_ACTION_PATH/../dist/cli.js" check pr --dir .',
      "",
    ].join("\n"),
  });
  git(src.repo, "add", "-A");
  git(src.repo, "commit", "-q", "-m", "old base");
  const base = git(src.repo, "rev-parse", "HEAD").trim();
  git(src.repo, "checkout", "-q", "topic");
  return { ...src, base };
}

describe("S-024 AC1 (strict 2): the test job builds the head and runs the head's own Vitest", () => {
  it("runs the head's build script in the head checkout, after the head's install", () => {
    const r = runTestsJob({ src: source() });
    expect(r.code, r.out).toBe(0);
    const head = testsHeadDir(r.workspace);
    const npm = r.calls.filter((c) => c.who === "npm");
    const install = npm.findIndex((c) => c.argv[0] === "ci" && same(c.cwd, head));
    expect(install, JSON.stringify(npm)).toBeGreaterThanOrEqual(0);
    const build = npm.findIndex(
      (c) =>
        (c.argv[0] === "run" || c.argv[0] === "run-script") &&
        c.argv.includes("build") &&
        same(c.cwd, head),
    );
    expect(build, JSON.stringify(npm)).toBeGreaterThan(install);
    expect(r.calls.some((c) => c.what === "head-script" && c.argv.includes("build"))).toBe(true);
  });

  // Changed for S-046 (X-011, approved by Pablo on 2026-12-09): the tests run on the Vitest of
  // the base's install, so the head's own Vitest must never run, and the report the job uploads
  // still holds the head's tests.
  it("runs the Vitest of the base's install, never the head's, on the head checkout's tests", () => {
    const src = withHeadVitest(source());
    const r = runTestsJob({ src });
    expect(r.code, r.out).toBe(0);
    expect(
      r.calls.filter((c) => c.what === "head-vitest"),
      r.out,
    ).toEqual([]);
    expect(r.uploaded, r.out).toBeDefined();
    const uploaded = JSON.parse(readFileSync(r.uploaded as string, "utf8")) as {
      testResults: { name: string; status: string }[];
    };
    const head = testsHeadDir(r.workspace);
    const fromHead = uploaded.testResults.filter((e) =>
      same(dirname(dirname(dirname(e.name))), head),
    );
    expect(fromHead.length, r.out).toBeGreaterThan(0);
    expect(
      fromHead.every((e) => e.status === "passed"),
      r.out,
    ).toBe(true);
  });
});

describe("S-024 AC2 (strict 2): no file of the head runs in the judge, whatever the base", () => {
  it("runs neither the head's action nor any other head code when the base's action is from before S-022", () => {
    const src = withOldBase(source());
    const r = runGate({ src, report: (ws) => ({ text: report(ws) }) });
    expect(
      r.calls.filter((c) => c.who === "head-code"),
      r.out,
    ).toEqual([]);
    const head = headDir(r.workspace);
    for (const c of r.calls.filter((c) => c.who === "cli")) {
      expect(same(c.file ?? "", join(head, "dist/cli.js")), JSON.stringify(c)).toBe(false);
    }
  });
});

describe("S-024 AC3 (strict 2): a head that hangs every head step cannot reach the job's timeout", () => {
  it("keeps the head steps' timeouts, added up, below the test job's", () => {
    const [, tests] = testsJob();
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
    let total = 0;
    for (const s of headSteps) {
      const t = s["timeout-minutes"];
      expect(typeof t, JSON.stringify(s)).toBe("number");
      total += t as number;
    }
    expect(total).toBeLessThan(jobTimeout as number);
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
