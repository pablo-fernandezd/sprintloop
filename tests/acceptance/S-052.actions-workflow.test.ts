// Acceptance tests for S-052: a GitHub Actions workflow that runs one benchmark sprint, or the
// live check, in the private benchmark repository.
// Locked oracle: do not edit after the spec commit.
//
// Nothing here runs Docker, the model API or the network. The workflow is read offline with the
// `yaml` package (as S-024's and S-043's tests read ci.yml), and its jobs are run by a small runner
// in this file: each `run:` script runs with bash in a temporary workspace, in order, with the
// expressions of `env:`, `with:` and `if:` filled in from test inputs, repository variables and a
// fake secret. `docker`, `npm`, `python3`, `curl` and `ip` are stubs on PATH, `spl` is a stub at
// the Sprintloop checkout's dist/cli.js, and `bench/container/build.sh` is a stub: each records its
// arguments, its step and whether the key is in its environment. Checkouts copy prepared trees;
// the upload step lists the folder it would upload.
//
// No credential-shaped string is written in this file: the fake key is assembled at run time. No
// model is named: the study's model is a placeholder.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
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
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const WORKFLOW = join(ROOT, "bench/actions/spl-bench.yml");
const FAKE_KEY = ["sk", "ant", "FAKE", "s052", "0123456789abcdefghijklmnopqrstuvwxyzABCDEF"].join(
  "-",
);
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

type Step = {
  name?: string;
  id?: string;
  uses?: string;
  run?: string;
  shell?: string;
  if?: string | boolean;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
  "working-directory"?: string;
};
type Job = {
  if?: string | boolean;
  "runs-on"?: unknown;
  permissions?: unknown;
  env?: Record<string, unknown>;
  steps: Step[];
};
type Workflow = {
  on: Record<string, unknown>;
  permissions?: unknown;
  env?: unknown;
  jobs: Record<string, Job>;
};

function workflow(): Workflow {
  expect(existsSync(WORKFLOW), "bench/actions/spl-bench.yml exists").toBe(true);
  return parse(readFileSync(WORKFLOW, "utf8")) as Workflow;
}

function allSteps(w: Workflow): { job: string; index: number; step: Step }[] {
  return Object.entries(w.jobs).flatMap(([job, j]) =>
    j.steps.map((step, index) => ({ job, index, step })),
  );
}

// ---------------------------------------------------------------------------------------------
// Expressions: the subset a workflow like this one uses.

type Ctx = Record<string, unknown>;
type Value = unknown;

function evaluate(expr: string, ctx: Ctx, status: string): Value {
  const tokens = expr.match(
    /\s*('(?:[^']|'')*'|&&|\|\||==|!=|[!()]|[A-Za-z_][\w.-]*\(\)|[A-Za-z_][\w.-]*|\d+(?:\.\d+)?)/g,
  );
  if (!tokens || tokens.join("").replace(/\s/g, "") !== expr.replace(/\s/g, "")) {
    throw new Error(`expression this test cannot read: ${expr}`);
  }
  const list = tokens.map((t) => t.trim());
  let pos = 0;
  const peek = () => list[pos];
  const next = () => list[pos++];
  const truthy = (v: Value) =>
    !(v === false || v === 0 || v === "" || v === null || v === undefined);
  const primary = (): Value => {
    const t = next();
    if (t === undefined) throw new Error(`expression ends early: ${expr}`);
    if (t === "!") return !truthy(primary());
    if (t === "(") {
      const v = or();
      if (next() !== ")") throw new Error(`no closing parenthesis: ${expr}`);
      return v;
    }
    if (t.startsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
    if (/^\d/.test(t)) return Number(t);
    if (t === "true") return true;
    if (t === "false") return false;
    if (t === "null") return null;
    if (t === "always()") return true;
    if (t === "success()") return status === "success";
    if (t === "failure()") return status === "failure";
    if (t === "cancelled()") return false;
    if (t.endsWith("()")) throw new Error(`function this test cannot run: ${t}`);
    const [head, ...rest] = t.split(".");
    if (!(head in ctx)) throw new Error(`context this test does not provide: ${t}`);
    let v: Value = ctx[head];
    for (const part of rest)
      v = v && typeof v === "object" ? (v as Record<string, Value>)[part] : undefined;
    return v === undefined ? "" : v;
  };
  const compare = (): Value => {
    let v = primary();
    while (peek() === "==" || peek() === "!=") {
      const op = next();
      const w = primary();
      const eq = String(v).toLowerCase() === String(w).toLowerCase() && typeof v === typeof w;
      v = op === "==" ? eq : !eq;
    }
    return v;
  };
  const and = (): Value => {
    let v = compare();
    while (peek() === "&&") {
      next();
      const w = compare();
      v = truthy(v) ? w : v;
    }
    return v;
  };
  const or = (): Value => {
    let v = and();
    while (peek() === "||") {
      next();
      const w = and();
      v = truthy(v) ? v : w;
    }
    return v;
  };
  const v = or();
  if (pos !== list.length) throw new Error(`expression this test cannot read: ${expr}`);
  return v;
}

function truthy(v: Value): boolean {
  return !(v === false || v === 0 || v === "" || v === null || v === undefined);
}

function interpolate(value: unknown, ctx: Ctx): string {
  const text = typeof value === "string" ? value : String(value);
  return text.replace(/\$\{\{([\s\S]*?)\}\}/g, (_m, e: string) => {
    const v = evaluate(e.trim(), ctx, "success");
    return v === null || v === undefined ? "" : String(v);
  });
}

function condition(cond: string | boolean | undefined, ctx: Ctx, status: string): boolean {
  if (cond === undefined) return status === "success";
  if (typeof cond === "boolean") return cond && status === "success";
  const m = /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(cond);
  const expr = (m ? m[1] : cond).trim();
  const v = evaluate(expr, ctx, status);
  if (!/(always|success|failure|cancelled)\(\)/.test(expr))
    return status === "success" && truthy(v);
  return truthy(v);
}

// ---------------------------------------------------------------------------------------------
// The stubs and the trees the checkouts copy.

let SCRATCH = "";
let STUBS = "";
let SPRINTLOOP = "";
let COMMIT = "";
let OTHER_COMMIT = "";

const STUB = String.raw`
import { appendFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [name, ...args] = process.argv.slice(2);
const env = process.env;
const entry = { name, args, step: env.STUB_STEP, key: env.ANTHROPIC_API_KEY ? "present" : "absent",
  model: env.SPL_BENCH_MODEL ?? null, cwd: process.cwd() };
appendFileSync(env.STUB_LOG, JSON.stringify(entry) + "\n");
const opt = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
const counter = () => {
  const f = env.STUB_LOG + ".n";
  const n = existsSync(f) ? Number(readFileSync(f, "utf8")) + 1 : 1;
  writeFileSync(f, String(n));
  return n;
};
const write = (file, text) => { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, text); };
if (name === "docker") {
  const [sub, sub2] = args;
  const fmt = opt("--format") ?? opt("-f") ?? "";
  if (sub === "version") {
    if (fmt.includes("Client")) console.log(env.STUB_DOCKER_CLIENT);
    else if (fmt.includes("Server")) console.log(env.STUB_DOCKER_SERVER);
    else console.log("Client: " + env.STUB_DOCKER_CLIENT + "\nServer: " + env.STUB_DOCKER_SERVER);
  } else if (sub === "image" && sub2 === "inspect") {
    console.log(fmt.includes(".Os") ? env.STUB_IMAGE_ID + " linux/amd64" : env.STUB_IMAGE_ID);
  } else if (sub === "info") {
    console.log("overlay2 []");
  } else if (sub === "logs") {
    console.log("listening 8080");
  } else if (sub === "network" && sub2 === "inspect") {
    console.log(fmt.includes("Gateway") ? "172.30.0.1" : "0123456789abcdef0123");
  } else if (sub === "inspect") {
    console.log("172.30.0.2");
  } else if (sub === "ps") {
    // nothing runs
  } else if (sub === "run") {
    if (args.includes("claude") && args.includes("--version")) console.log(env.STUB_CLI_VERSION);
    else if (args.includes("-d")) console.log("c0ffee");
    else console.log("stub-probe-" + counter());
  }
  process.exit(0);
}
if (name === "spl") {
  const [group, cmd] = args;
  if (group !== "bench") process.exit(2);
  if (env.STUB_FAIL === cmd) process.exit(1);
  if (cmd === "prepare") {
    const out = opt("--out");
    mkdirSync(out);
    write(join(out, "prepare.json"), JSON.stringify({ image_digest: env.STUB_IMAGE_ID }) + "\n");
    write(join(out, "workspace", "src", "index.js"), "workspace file\n");
    write(join(out, "workspace", "node_modules", "dep", "index.js"), "dependency\n");
    write(join(out, "harness.git", "config"), "[core]\n");
    write(join(out, "deps", "lib.txt"), "deps\n");
  } else if (cmd === "run") {
    const dir = args[2];
    const bench = opt("--benchmark");
    const yaml = readFileSync(join(bench, "benchmark.yaml"), "utf8");
    const stories = [...yaml.matchAll(/^\s*-\s*id:\s*(S-\d+)\s*$/gm)].map((m) => m[1]);
    for (const s of stories) {
      write(join(dir, "runs", s, "manifest.json"), JSON.stringify({ story: s }) + "\n");
      write(join(dir, "runs", s, "result.json"), "{}\n");
      write(join(dir, "runs", s, "home", ".claude.json"), "agent config\n");
      write(join(dir, "workspace", "manifest.json"), "planted\n");
    }
    write(join(dir, "records", ".sprint", "ledger.jsonl"), "{}\n");
    write(join(dir, "records", ".sprint", "stories", "S-001.md"), "story\n");
    write(join(dir, "runs", "notes", "manifest.json"), "not a story\n");
    symlinkSync("../workspace", join(dir, "runs", "S-900"));
    mkdirSync(join(dir, "runs", "S-901"), { recursive: true });
    symlinkSync("../../prepare.json", join(dir, "runs", "S-901", "manifest.json"));
    if (env.STUB_FAIL_AFTER === "run") process.exit(1);
  } else if (cmd === "score") {
    const dir = args[2];
    if (!args.includes("--rework")) {
      const lines = JSON.parse(env.STUB_RESULTS);
      writeFileSync(join(dir, "results.jsonl"), lines.map((l) => JSON.stringify(l) + "\n").join(""));
    }
  } else if (cmd === "summary") {
    console.log("| stub summary | " + opt("--model") + " |");
  }
  process.exit(0);
}
if (name === "curl") console.log("403");
process.exit(0);
`;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

beforeAll(() => {
  SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "spl-s052-")));
  chmodSync(SCRATCH, 0o755);
  STUBS = join(SCRATCH, "stubs");
  mkdirSync(STUBS);
  const stub = join(STUBS, "stub.mjs");
  writeFileSync(stub, STUB);
  for (const name of ["docker", "npm", "python3", "curl", "ip"]) {
    writeFileSync(
      join(STUBS, name),
      `#!/bin/sh\nexec "${process.execPath}" "${stub}" ${name} "$@"\n`,
    );
    chmodSync(join(STUBS, name), 0o755);
  }
  SPRINTLOOP = join(SCRATCH, "sprintloop-src");
  mkdirSync(join(SPRINTLOOP, "dist"), { recursive: true });
  mkdirSync(join(SPRINTLOOP, "bench", "container"), { recursive: true });
  writeFileSync(join(SPRINTLOOP, ".nvmrc"), "22\n");
  writeFileSync(
    join(SPRINTLOOP, "dist", "cli.js"),
    `#!/usr/bin/env node\nprocess.argv.splice(2, 0, "spl");\nimport(${JSON.stringify(pathToFileURL(stub).href)});\n`,
  );
  chmodSync(join(SPRINTLOOP, "dist", "cli.js"), 0o755);
  writeFileSync(
    join(SPRINTLOOP, "bench", "container", "build.sh"),
    '#!/bin/sh\nexec docker build --tag "$1" stub-context\n',
  );
  chmodSync(join(SPRINTLOOP, "bench", "container", "build.sh"), 0o755);
  symlinkSync(join(ROOT, "node_modules"), join(SPRINTLOOP, "node_modules"));
  git(SPRINTLOOP, "init", "-q");
  git(SPRINTLOOP, "add", "-A");
  git(SPRINTLOOP, "-c", "user.name=t", "-c", "user.email=t@invalid", "commit", "-q", "-m", "one");
  OTHER_COMMIT = git(SPRINTLOOP, "rev-parse", "HEAD");
  writeFileSync(join(SPRINTLOOP, "CHANGES"), "two\n");
  git(SPRINTLOOP, "add", "-A");
  git(SPRINTLOOP, "-c", "user.name=t", "-c", "user.email=t@invalid", "commit", "-q", "-m", "two");
  COMMIT = git(SPRINTLOOP, "rev-parse", "HEAD");
});

afterAll(() => {
  if (SCRATCH) rmSync(SCRATCH, { recursive: true, force: true });
});

function benchmarkYaml(stories: string[]): string {
  return [
    "schema_version: 1",
    "id: stub-sprint",
    "stories:",
    ...stories.flatMap((s) => [`  - id: ${s}`, `    file: stories/${s}.md`]),
    "",
  ].join("\n");
}

/** The benchmark repository: two sprints, a folder without benchmark.yaml and a link. */
function benchmarkRepo(dest: string) {
  const put = (path: string, text: string) => {
    mkdirSync(join(dest, path, ".."), { recursive: true });
    writeFileSync(join(dest, path), text);
  };
  put("sprints/calc-one/benchmark.yaml", benchmarkYaml(["S-001", "S-002"]));
  put("sprints/single/benchmark.yaml", benchmarkYaml(["S-001"]));
  put("solo/benchmark.yaml", benchmarkYaml(["S-001"]));
  put("sprints/no-yaml/README.md", "nothing\n");
  put(".hidden/x/benchmark.yaml", benchmarkYaml(["S-001"]));
  symlinkSync("sprints/calc-one", join(dest, "linked"));
  mkdirSync(join(dest, "sprints", "inner"), { recursive: true });
  symlinkSync("../single", join(dest, "sprints", "inner", "deep"));
}

// ---------------------------------------------------------------------------------------------
// The runner.

type LogEntry = {
  name: string;
  args: string[];
  step: string;
  key: string;
  model: string | null;
  cwd: string;
};
type StepResult = {
  job: string;
  index: number;
  step: Step;
  ran: boolean;
  status: number | null;
  output: string;
};
type Upload = { job: string; name: string; path: string; files: string[] };
type JobResult = {
  job: string;
  ran: boolean;
  status: "success" | "failure" | "skipped";
  steps: StepResult[];
};
type Sim = {
  root: string;
  ws: string;
  temp: string;
  jobs: Record<string, JobResult>;
  log: LogEntry[];
  uploads: Upload[];
  runnerJsonStep: Record<string, number>;
  checkouts: { job: string; repository: string; ref: string; path: string }[];
};

type SimOptions = {
  inputs?: Record<string, string | boolean>;
  vars?: Record<string, string>;
  env?: Record<string, string>;
  results?: unknown[];
};

const VALID_INPUTS = {
  benchmark: "sprints/calc-one",
  condition: "baseline",
  replica: "1",
  live_check: false,
};
const VALID_VARS = { SPL_BENCH_MODEL: "model-a-1", SPL_BENCH_REVIEW_ROUNDS: "3" };

function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(relative(dir, p));
    }
  };
  if (existsSync(dir) && lstatSync(dir).isDirectory()) walk(dir);
  return out.sort();
}

function hasRunnerJson(dir: string): boolean {
  if (!existsSync(dir)) return false;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory() && !e.isSymbolicLink() && e.name !== "node_modules" && e.name !== ".git") {
      if (hasRunnerJson(join(dir, e.name))) return true;
    } else if (e.name === "runner.json") return true;
  }
  return false;
}

function simulate(opts: SimOptions = {}): Sim {
  const w = workflow();
  const root = mkdtempSync(join(SCRATCH, "run-"));
  chmodSync(root, 0o755);
  const ws = join(root, "work", "bench-repo");
  const temp = join(root, "work", "_temp");
  const home = join(root, "home");
  for (const d of [ws, temp, home]) mkdirSync(d, { recursive: true });
  const logFile = join(root, "stub.log");
  writeFileSync(logFile, "");
  const inputs = { ...VALID_INPUTS, sprintloop_commit: COMMIT, ...opts.inputs };
  const vars = { ...VALID_VARS, ...opts.vars };
  const results = opts.results ?? [
    { story: "S-001", scored_in: "container", cost_usd: 0.25, review: null },
    { story: "S-002", scored_in: "container", cost_usd: 0.5, review: null },
  ];
  const sim: Sim = {
    root,
    ws,
    temp,
    jobs: {},
    log: [],
    uploads: [],
    runnerJsonStep: {},
    checkouts: [],
  };
  for (const [jobName, job] of Object.entries(w.jobs)) {
    const github = {
      workspace: ws,
      job: jobName,
      run_id: "4242",
      repository: "owner/bench-repo",
      event_name: "workflow_dispatch",
    };
    const ctx: Ctx = {
      inputs,
      vars,
      secrets: { ANTHROPIC_API_KEY: FAKE_KEY },
      github,
      runner: { temp, os: "Linux" },
      env: {},
    };
    const result: JobResult = { job: jobName, ran: false, status: "skipped", steps: [] };
    sim.jobs[jobName] = result;
    if (!condition(job.if, ctx, "success")) continue;
    result.ran = true;
    rmSync(ws, { recursive: true, force: true });
    rmSync(temp, { recursive: true, force: true });
    mkdirSync(ws, { recursive: true });
    mkdirSync(temp, { recursive: true });
    const jobEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(job.env ?? {})) jobEnv[k] = interpolate(v, ctx);
    ctx.env = { ...jobEnv };
    const extraEnv: Record<string, string> = {};
    const extraPath: string[] = [];
    let status = "success";
    for (const [index, step] of job.steps.entries()) {
      const sr: StepResult = { job: jobName, index, step, ran: false, status: null, output: "" };
      result.steps.push(sr);
      ctx.env = { ...jobEnv, ...extraEnv };
      if (!condition(step.if, ctx, status)) continue;
      sr.ran = true;
      const stepEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(step.env ?? {})) stepEnv[k] = interpolate(v, ctx);
      const withs: Record<string, string> = {};
      for (const [k, v] of Object.entries(step.with ?? {})) withs[k] = interpolate(v, ctx);
      if (step.uses) {
        const action = step.uses.split("@")[0];
        if (action === "actions/checkout") {
          const dest = join(ws, withs.path ?? ".");
          const repository = withs.repository ?? github.repository;
          sim.checkouts.push({
            job: jobName,
            repository,
            ref: withs.ref ?? "",
            path: withs.path ?? ".",
          });
          if (repository.endsWith("/sprintloop"))
            cpSync(SPRINTLOOP, dest, { recursive: true, verbatimSymlinks: true });
          else benchmarkRepo(dest);
          sr.status = 0;
        } else if (action === "actions/setup-node") {
          sr.status = 0;
        } else if (action === "actions/upload-artifact") {
          const path = withs.path ?? "";
          const files = listFiles(path);
          sim.uploads.push({ job: jobName, name: withs.name ?? "", path, files });
          sr.status = files.length > 0 || withs["if-no-files-found"] === "ignore" ? 0 : 1;
          if (sr.status !== 0) status = "failure";
        } else {
          throw new Error(`action this test does not run: ${step.uses}`);
        }
        continue;
      }
      const script = join(root, `step-${jobName}-${index}.sh`);
      writeFileSync(script, step.run ?? "");
      let argv: string[];
      if (step.shell === "bash") argv = ["--noprofile", "--norc", "-eo", "pipefail", script];
      else if (step.shell === undefined) argv = ["-e", script];
      else throw new Error(`shell this test does not run: ${step.shell}`);
      const files = {
        GITHUB_ENV: join(root, "env"),
        GITHUB_PATH: join(root, "path"),
        GITHUB_OUTPUT: join(root, "output"),
      };
      for (const f of Object.values(files)) writeFileSync(f, "");
      const env: Record<string, string> = {
        PATH: [...extraPath, STUBS, process.env.PATH ?? "/usr/bin:/bin"].join(":"),
        HOME: home,
        LANG: "C.UTF-8",
        CI: "true",
        GITHUB_ACTIONS: "true",
        GITHUB_WORKSPACE: ws,
        GITHUB_JOB: jobName,
        GITHUB_RUN_ID: "4242",
        GITHUB_STEP_SUMMARY: join(root, "summary"),
        RUNNER_TEMP: temp,
        RUNNER_OS: "Linux",
        ...files,
        STUB_LOG: logFile,
        STUB_STEP: `${jobName}:${index}`,
        STUB_IMAGE_ID: opts.env?.STUB_IMAGE_ID ?? `sha256:${"ab12".repeat(16)}`,
        STUB_DOCKER_CLIENT: opts.env?.STUB_DOCKER_CLIENT ?? "91.0.1",
        STUB_DOCKER_SERVER: opts.env?.STUB_DOCKER_SERVER ?? "92.0.2",
        STUB_CLI_VERSION: opts.env?.STUB_CLI_VERSION ?? "9.9.9 (Claude Code)",
        STUB_RESULTS: JSON.stringify(results),
        ...(opts.env?.STUB_FAIL ? { STUB_FAIL: opts.env.STUB_FAIL } : {}),
        ...(opts.env?.STUB_FAIL_AFTER ? { STUB_FAIL_AFTER: opts.env.STUB_FAIL_AFTER } : {}),
        ...jobEnv,
        ...extraEnv,
        ...stepEnv,
      };
      const cwd = step["working-directory"]
        ? join(ws, interpolate(step["working-directory"], ctx))
        : ws;
      const r = spawnSync("bash", argv, { cwd, env, encoding: "utf8", timeout: 60_000 });
      sr.status = r.status;
      sr.output = `${r.stdout}\n${r.stderr}`;
      const envText = readFileSync(files.GITHUB_ENV, "utf8");
      const heredoc = /^([A-Za-z_][A-Za-z0-9_]*)<<(\S+)\n([\s\S]*?)\n\2$/gm;
      for (const m of envText.matchAll(heredoc)) extraEnv[m[1]] = m[3];
      for (const line of envText.replace(heredoc, "").split("\n")) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
        if (m) extraEnv[m[1]] = m[2];
      }
      for (const line of readFileSync(files.GITHUB_PATH, "utf8").split("\n"))
        if (line) extraPath.unshift(line);
      if (r.status !== 0) status = "failure";
      if (sim.runnerJsonStep[jobName] === undefined && hasRunnerJson(join(root, "work"))) {
        sim.runnerJsonStep[jobName] = index;
      }
    }
    result.status = status === "success" ? "success" : "failure";
  }
  sim.log = readFileSync(logFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LogEntry);
  return sim;
}

const spl = (sim: Sim, job: string) =>
  sim.log.filter((e) => e.name === "spl" && e.step.startsWith(`${job}:`) && e.args[0] === "bench");
const stepIndex = (e: LogEntry) => Number(e.step.split(":")[1]);
const keyed = (sim: Sim) => sim.log.filter((e) => e.key === "present");
const uploadOf = (sim: Sim, job: string) => {
  const u = sim.uploads.filter((x) => x.job === job);
  expect(u, `one upload in ${job}`).toHaveLength(1);
  return u[0];
};
const artifactText = (u: Upload) =>
  u.files.map((f) => readFileSync(join(u.path, f), "utf8")).join("\n");

/** The steps that may hold the key, by job: those that run `spl bench run`, and the proxy's. */
function keySteps(w: Workflow): Set<string> {
  const out = new Set<string>();
  for (const { job, index, step } of allSteps(w)) {
    const run = step.run ?? "";
    if (/\bspl bench run\b/.test(run)) out.add(`${job}:${index}`);
    if (job !== "sprint" && /proxy\.js/.test(run)) out.add(`${job}:${index}`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------

describe("AC2: the workflow file", () => {
  it("starts only from workflow_dispatch, with the five inputs and the live check off by default", () => {
    const w = workflow();
    expect(Object.keys(w.on)).toEqual(["workflow_dispatch"]);
    const inputs = (w.on.workflow_dispatch as { inputs: Record<string, Record<string, unknown>> })
      .inputs;
    expect(Object.keys(inputs).sort()).toEqual([
      "benchmark",
      "condition",
      "live_check",
      "replica",
      "sprintloop_commit",
    ]);
    expect(inputs.live_check.type).toBe("boolean");
    expect(inputs.live_check.default).toBe(false);
    expect(inputs.condition.options).toEqual(["baseline", "full"]);
    for (const name of ["benchmark", "condition", "replica", "sprintloop_commit"])
      expect(inputs[name].required).toBe(true);
  });

  it("gives the token read-only contents at the top and on every job, and nothing else", () => {
    const w = workflow();
    expect(w.permissions).toEqual({ contents: "read" });
    expect(Object.keys(w.jobs).length).toBeGreaterThanOrEqual(2);
    for (const [name, job] of Object.entries(w.jobs))
      expect(job.permissions, name).toEqual({ contents: "read" });
    expect(readFileSync(WORKFLOW, "utf8")).not.toMatch(/:\s*write\b|write-all|read-all/);
  });

  it("sets persist-credentials: false on every checkout", () => {
    const checkouts = allSteps(workflow()).filter(({ step }) =>
      step.uses?.startsWith("actions/checkout@"),
    );
    expect(checkouts.length).toBeGreaterThanOrEqual(4);
    for (const { job, index, step } of checkouts) {
      expect(step.with?.["persist-credentials"], `${job} step ${index}`).toBe(false);
    }
  });

  it("pins every action by a full commit SHA that ci.yml already uses, and uses no cache", () => {
    const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const uses = allSteps(workflow())
      .map(({ step }) => step.uses)
      .filter((u): u is string => u !== undefined);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) {
      expect(u).toMatch(/^[a-z0-9-]+\/[a-z0-9-]+@[0-9a-f]{40}$/);
      expect(ci, `${u} is one of ci.yml's pins`).toContain(`uses: ${u}`);
      expect(u).not.toMatch(/^actions\/cache@/);
    }
    for (const { step } of allSteps(workflow()))
      expect(step.with?.cache, "setup-node's cache").toBeUndefined();
  });

  it("holds the secret only in the env: of the steps that run spl bench run and of the live check's proxy step", () => {
    const w = workflow();
    const found: string[] = [];
    const walk = (v: unknown, path: string[]) => {
      if (typeof v === "string") {
        if (/secrets\b/.test(v) || /\bsecrets:/.test(v)) found.push(path.join("."));
      } else if (Array.isArray(v)) {
        for (const [i, x] of v.entries()) walk(x, [...path, String(i)]);
      } else if (v && typeof v === "object")
        for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
    };
    walk(w, []);
    const allowed = [...keySteps(w)].map((s) => {
      const [job, index] = s.split(":");
      return `jobs.${job}.steps.${index}.env.ANTHROPIC_API_KEY`;
    });
    expect(allowed).toHaveLength(3);
    expect(found.sort()).toEqual(allowed.sort());
    for (const s of keySteps(w)) {
      const [job, index] = s.split(":");
      expect(w.jobs[job].steps[Number(index)].env?.ANTHROPIC_API_KEY).toBe(
        ["$", "{{ secrets.ANTHROPIC_API_KEY }}"].join(""),
      );
    }
    expect(w.env).toBeUndefined();
    for (const job of Object.values(w.jobs))
      expect(JSON.stringify(job.env ?? {})).not.toContain("ANTHROPIC");
  });

  it("puts no expression in any run: script, and never prints the key", () => {
    const steps = allSteps(workflow()).filter(({ step }) => step.run !== undefined);
    expect(steps.length).toBeGreaterThan(10);
    for (const { job, index, step } of steps) {
      const run = step.run ?? "";
      expect(run, `${job} step ${index}`).not.toContain("${{");
      // Only the proxy's step names the key in its script, to hand it to the proxy's container
      // by name, and no line that names it prints or writes anything.
      if (run.includes("ANTHROPIC_API_KEY")) {
        expect(job, `${job} step ${index}`).not.toBe("sprint");
        expect(run).toMatch(/proxy\.js/);
        expect(run).toMatch(/-e ANTHROPIC_API_KEY\s/);
        expect(run).not.toMatch(/-e ANTHROPIC_API_KEY=/);
      }
      for (const line of run.split("\n").filter((l) => l.includes("ANTHROPIC_API_KEY"))) {
        expect(line).not.toMatch(/\b(echo|printf|tee|cat)\b|>/);
      }
      expect(run).not.toMatch(/set\s+-[a-z]*x|printenv|\benv\s*$|\benv\s*\|/m);
    }
  });

  it("is never under .github/workflows of this repository", () => {
    const dir = join(ROOT, ".github/workflows");
    for (const f of readdirSync(dir)) {
      const text = readFileSync(join(dir, f), "utf8");
      expect(text, f).not.toMatch(/spl bench (prepare|run)|workflow_dispatch/);
    }
  });

  it("lets the key reach only the steps that run spl bench run and the proxy step, in both jobs", () => {
    const w = workflow();
    const allowed = keySteps(w);
    for (const live of [false, true]) {
      const sim = simulate({
        inputs: { live_check: live, benchmark: live ? "sprints/single" : "sprints/calc-one" },
        results: [{ story: "S-001", scored_in: "container", cost_usd: 0.25, review: null }],
      });
      const job = live ? "live-check" : "sprint";
      expect(sim.jobs[job].status, sim.jobs[job].steps.map((s) => s.output).join("\n")).toBe(
        "success",
      );
      const steps = new Set(keyed(sim).map((e) => e.step));
      for (const s of steps) expect(allowed.has(s), `the key reached ${s}`).toBe(true);
      const runs = spl(sim, job).filter((e) => e.args[1] === "run");
      expect(runs).toHaveLength(1);
      expect(runs[0].key).toBe("present");
      expect(
        sim.log.filter((e) => e.key === "absent" && allowed.has(e.step) && e.name === "spl"),
      ).toHaveLength(0);
      for (const e of sim.log)
        if (!allowed.has(e.step)) expect(e.key, `${e.name} ${e.args.join(" ")}`).toBe("absent");
      for (const s of sim.jobs[job].steps) expect(s.output).not.toContain(FAKE_KEY);
      expect(artifactText(uploadOf(sim, job))).not.toContain(FAKE_KEY);
    }
  });
});

describe("AC1: a sprint run", () => {
  const order = (sim: Sim) => spl(sim, "sprint").map((e) => e.args[1]);

  it("installs Sprintloop at the commit, builds the image, then runs prepare, run, score, score --rework and summary in containers", () => {
    const sim = simulate();
    const job = sim.jobs.sprint;
    expect(job.status, job.steps.map((s) => s.output).join("\n")).toBe("success");
    expect(sim.jobs["live-check"].ran).toBe(false);
    const co = sim.checkouts.filter((c) => c.repository.endsWith("/sprintloop"));
    expect(co).toHaveLength(1);
    expect(co[0].ref).toBe(COMMIT);
    const sprintloop = join(sim.ws, co[0].path);
    const npm = sim.log.filter((e) => e.name === "npm");
    expect(npm.map((e) => e.args[0])).toEqual(expect.arrayContaining(["ci"]));
    for (const e of npm) expect(realpathSync(e.cwd)).toBe(realpathSync(sprintloop));
    const builds = sim.log.filter((e) => e.name === "docker" && e.args[0] === "build");
    expect(builds).toHaveLength(1);
    expect(realpathSync(builds[0].cwd)).toBe(realpathSync(sprintloop));
    const image = builds[0].args[builds[0].args.indexOf("--tag") + 1];
    const calls = spl(sim, "sprint").filter((e) => e.args[1] !== "validate");
    expect(calls.map((e) => e.args[1])).toEqual(["prepare", "run", "score", "score", "summary"]);
    const [prepare, run, score, rework, summary] = calls;
    const npmCi = sim.log.findIndex((e) => e.name === "npm" && e.args[0] === "ci");
    expect(npmCi).toBeLessThan(sim.log.indexOf(builds[0]));
    expect(sim.log.indexOf(builds[0])).toBeLessThan(sim.log.indexOf(prepare));
    expect(prepare.args[2]).toMatch(/\/sprints\/calc-one$/);
    const val = (e: LogEntry, flag: string) => e.args[e.args.indexOf(flag) + 1];
    expect(val(prepare, "--condition")).toBe("baseline");
    expect(val(prepare, "--replica")).toBe("1");
    expect(val(prepare, "--container")).toBe(image);
    const dir = val(prepare, "--out");
    expect(run.args[2]).toBe(dir);
    expect(val(run, "--container")).toBe(image);
    expect(val(run, "--benchmark")).toBe(prepare.args[2]);
    expect(run.model).toBe("model-a-1");
    expect(score.args[2]).toBe(dir);
    expect(val(score, "--container")).toBe(image);
    expect(rework.args[2]).toBe(dir);
    expect(rework.args).toContain("--rework");
    expect(rework.args).not.toContain("--container");
    expect(summary.args[2]).toBe(join(dir, "results.jsonl"));
    expect(val(summary, "--model")).toBe("model-a-1");
    expect(prepare.args.includes("--review-rounds") ? val(prepare, "--review-rounds") : "0").toBe(
      "0",
    );
  });

  it("passes another condition, replica, model and the review rounds of full", () => {
    const sim = simulate({
      inputs: { condition: "full", replica: "2", benchmark: "solo" },
      vars: { SPL_BENCH_MODEL: "model-b-2.5", SPL_BENCH_REVIEW_ROUNDS: "4" },
      results: [{ story: "S-001", scored_in: "container", cost_usd: 1, review: null }],
    });
    expect(sim.jobs.sprint.status, sim.jobs.sprint.steps.map((s) => s.output).join("\n")).toBe(
      "success",
    );
    expect(order(sim).filter((c) => c !== "validate")).toEqual([
      "prepare",
      "run",
      "score",
      "score",
      "summary",
    ]);
    const [prepare, run] = spl(sim, "sprint").filter((e) => e.args[1] !== "validate");
    const val = (e: LogEntry, flag: string) => e.args[e.args.indexOf(flag) + 1];
    expect(prepare.args[2]).toMatch(/\/solo$/);
    expect(val(prepare, "--condition")).toBe("full");
    expect(val(prepare, "--replica")).toBe("2");
    expect(val(prepare, "--review-rounds")).toBe("4");
    expect(run.model).toBe("model-b-2.5");
    const summary = spl(sim, "sprint").find((e) => e.args[1] === "summary");
    expect(summary && val(summary, "--model")).toBe("model-b-2.5");
  });

  it("uploads exactly the replica's records, the summary and runner.json", () => {
    const sim = simulate();
    const u = uploadOf(sim, "sprint");
    expect(u.files).toEqual(
      [
        "prepare.json",
        "records/ledger.jsonl",
        "results.jsonl",
        "runner.json",
        "runs/S-001/manifest.json",
        "runs/S-002/manifest.json",
        "summary.md",
      ].sort(),
    );
    const text = (f: string) => readFileSync(join(u.path, f), "utf8");
    expect(text("summary.md")).toContain("| stub summary | model-a-1 |");
    expect(text("runs/S-001/manifest.json")).toContain('"S-001"');
    expect(JSON.parse(text("results.jsonl").split("\n")[0]).story).toBe("S-001");
    const step = sim.jobs.sprint.steps.find((s) =>
      s.step.uses?.startsWith("actions/upload-artifact@"),
    );
    expect(String(step?.step.with?.path)).not.toMatch(/\n|\*/);
    expect(step?.step.with?.["include-hidden-files"]).not.toBe(true);
  });

  it("still uploads the records when the run fails, and scores nothing after it", () => {
    const sim = simulate({ env: { STUB_FAIL_AFTER: "run" } });
    expect(sim.jobs.sprint.status).toBe("failure");
    const calls = spl(sim, "sprint").map((e) => e.args[1]);
    expect(calls).toEqual(["prepare", "run"]);
    const u = uploadOf(sim, "sprint");
    expect(u.files).toEqual(
      [
        "prepare.json",
        "records/ledger.jsonl",
        "runner.json",
        "runs/S-001/manifest.json",
        "runs/S-002/manifest.json",
      ].sort(),
    );
  });

  it("never runs a story's tests on the host", () => {
    for (const { step } of allSteps(workflow())) {
      const run = step.run ?? "";
      expect(run).not.toMatch(/--stub-agent-on-host|npm (run )?test|vitest|node --test/);
      for (const line of run.split("\n").filter((l) => /spl bench score\b/.test(l))) {
        const whole = run.slice(run.indexOf(line)).split(/\n(?!\s+--)/)[0];
        expect(/--container|--rework/.test(whole), line).toBe(true);
      }
    }
    const sim = simulate();
    for (const e of spl(sim, "sprint").filter((x) => x.args[1] === "score")) {
      expect(e.args.includes("--container") !== e.args.includes("--rework"), e.args.join(" ")).toBe(
        true,
      );
    }
  });

  it.each([
    ["condition", { inputs: { condition: "no-gates" } }],
    ["condition", { inputs: { condition: "" } }],
    ["replica", { inputs: { replica: "0" } }],
    ["replica", { inputs: { replica: "100" } }],
    ["replica", { inputs: { replica: "01" } }],
    ["replica", { inputs: { replica: "1a" } }],
    ["replica", { inputs: { replica: "1\n" } }],
    ["commit", { inputs: { sprintloop_commit: "abc123" } }],
    ["commit", { inputs: { sprintloop_commit: "A".repeat(40) } }],
    ["commit", { inputs: { sprintloop_commit: `${"a".repeat(40)}\n` } }],
    ["commit", { inputs: { sprintloop_commit: "a".repeat(41) } }],
    ["commit", { inputs: { sprintloop_commit: "HEAD" } }],
    ["model", { vars: { SPL_BENCH_MODEL: "" } }],
    ["model", { vars: { SPL_BENCH_MODEL: "modela" } }],
    ["model", { vars: { SPL_BENCH_MODEL: "Model-a-1" } }],
    ["model", { vars: { SPL_BENCH_MODEL: "model a-1" } }],
    ["model", { vars: { SPL_BENCH_MODEL: "-model-a" } }],
    ["model", { vars: { SPL_BENCH_MODEL: `${"m".repeat(128)}-1` } }],
    ["model", { vars: { SPL_BENCH_MODEL: "model-a-1\nx" } }],
    ["review rounds", { inputs: { condition: "full" }, vars: { SPL_BENCH_REVIEW_ROUNDS: "" } }],
    ["review rounds", { inputs: { condition: "full" }, vars: { SPL_BENCH_REVIEW_ROUNDS: "0" } }],
    ["review rounds", { inputs: { condition: "full" }, vars: { SPL_BENCH_REVIEW_ROUNDS: "101" } }],
    ["review rounds", { inputs: { condition: "full" }, vars: { SPL_BENCH_REVIEW_ROUNDS: "2x" } }],
    ["benchmark", { inputs: { benchmark: "../x" } }],
    ["benchmark", { inputs: { benchmark: "/etc" } }],
    ["benchmark", { inputs: { benchmark: "sprints/../sprints/calc-one" } }],
    ["benchmark", { inputs: { benchmark: ".hidden/x" } }],
    ["benchmark", { inputs: { benchmark: "sprints//calc-one" } }],
    ["benchmark", { inputs: { benchmark: "" } }],
    ["benchmark", { inputs: { benchmark: "sprints/missing" } }],
    ["benchmark", { inputs: { benchmark: "sprints/no-yaml" } }],
    ["benchmark", { inputs: { benchmark: "linked" } }],
    ["benchmark", { inputs: { benchmark: "sprints/inner/deep" } }],
    ["benchmark", { inputs: { benchmark: "sprints/calc-one\nx" } }],
  ] as [string, SimOptions][])(
    "refuses a bad %s before anything is installed or run (%#)",
    (_what, opts) => {
      for (const live of [false, true]) {
        const sim = simulate({ ...opts, inputs: { ...opts.inputs, live_check: live } });
        const job = live ? "live-check" : "sprint";
        expect(sim.jobs[job].status).toBe("failure");
        expect(sim.log.map((e) => `${e.name} ${e.args.join(" ")}`)).toEqual([]);
      }
    },
  );

  it("refuses a Sprintloop checkout at another commit than the input's", () => {
    const sim = simulate({ inputs: { sprintloop_commit: OTHER_COMMIT } });
    expect(sim.jobs.sprint.status).toBe("failure");
    expect(sim.log).toEqual([]);
  });

  it("accepts the largest replica and review rounds, and a model with dots and underscores", () => {
    const sim = simulate({
      inputs: { replica: "99", condition: "full" },
      vars: { SPL_BENCH_MODEL: "model_c.1-x", SPL_BENCH_REVIEW_ROUNDS: "100" },
    });
    expect(sim.jobs.sprint.status, sim.jobs.sprint.steps.map((s) => s.output).join("\n")).toBe(
      "success",
    );
    const prepare = spl(sim, "sprint").find((e) => e.args[1] === "prepare");
    expect(prepare?.args).toEqual(
      expect.arrayContaining(["--replica", "99", "--review-rounds", "100"]),
    );
  });
});

describe("AC3: the live check", () => {
  const live = (opts: SimOptions = {}) =>
    simulate({
      ...opts,
      inputs: { benchmark: "sprints/single", live_check: true, ...opts.inputs },
      results: opts.results ?? [
        { story: "S-001", scored_in: "container", cost_usd: 0.375, review: null },
      ],
    });

  it("runs only when the input asks for it, and the sprint job runs only when it does not", () => {
    const on = live();
    expect(
      on.jobs["live-check"].status,
      on.jobs["live-check"].steps.map((s) => s.output).join("\n"),
    ).toBe("success");
    expect(on.jobs.sprint.ran).toBe(false);
    const off = simulate();
    expect(off.jobs["live-check"].ran).toBe(false);
    expect(off.jobs.sprint.ran).toBe(true);
    for (const e of off.log) {
      expect(e.args.join(" ")).not.toMatch(/proxy\.js|network create/);
    }
  });

  it("runs the proxy's live check with the key passed by name to the proxy only", () => {
    for (const model of ["model-a-1", "model-b-7"]) {
      const sim = live({ vars: { SPL_BENCH_MODEL: model } });
      const docker = sim.log.filter((e) => e.name === "docker");
      const internal = docker.find(
        (e) => e.args[0] === "network" && e.args[1] === "create" && e.args.includes("--internal"),
      );
      expect(internal).toBeDefined();
      const net = internal?.args[internal.args.length - 1] ?? "";
      const proxy = docker.filter(
        (e) => e.args[0] === "run" && e.args.some((a) => a.endsWith("/dist/bench/proxy.js")),
      );
      expect(proxy).toHaveLength(1);
      const p = proxy[0];
      expect(p.key).toBe("present");
      expect(p.args).toContain("-d");
      expect(p.args).toContain(`--network=${net}`);
      expect(p.args).toContain("--network-alias=spl-model-api");
      const e = p.args.indexOf("-e");
      expect(p.args[e + 1]).toBe("ANTHROPIC_API_KEY");
      expect(p.args.join(" ")).not.toContain("ANTHROPIC_API_KEY=");
      const config = JSON.parse(p.args[p.args.length - 1]);
      expect(config.model).toBe(model);
      expect(config.paths).toEqual(["/v1/messages", "/v1/messages/count_tokens"]);
      const probes = docker.filter(
        (x) => x.args[0] === "run" && x.args.includes(`--network=${net}`) && x !== p,
      );
      expect(probes.length).toBeGreaterThanOrEqual(4);
      for (const x of probes) expect(x.args).toContain("--dns=192.0.2.1");
      expect(
        probes.some(
          (x) => x.args.join(" ").includes("/v1/messages/count_tokens") && x.args.includes(model),
        ),
      ).toBe(true);
      expect(docker.some((x) => x.args[0] === "network" && x.args[1] === "connect")).toBe(true);
      for (const x of probes) expect(x.args.join(" ")).not.toContain("ANTHROPIC_API_KEY");
    }
  });

  it("runs #131 item 1's checks, one story with the key, and the scoring container's live check", () => {
    const sim = live();
    const calls = spl(sim, "live-check").map((e) =>
      e.args.slice(1).filter((a) => a.startsWith("--") || !a.includes("/")),
    );
    const names = calls.map((c) => c[0]);
    expect(names.filter((n) => n === "run")).toHaveLength(1);
    expect(names.indexOf("prepare")).toBeLessThan(names.indexOf("run"));
    const after = names.slice(names.indexOf("run") + 1);
    expect(after[0]).toBe("score");
    const score = spl(sim, "live-check").filter((e) => e.args[1] === "score");
    expect(score).toHaveLength(1);
    expect(score[0].args).toContain("--container");
    expect(
      spl(sim, "live-check").some((e) => e.args[1] === "validate" && e.args.includes("--replica")),
    ).toBe(true);
    const docker = sim.log.filter((e) => e.name === "docker");
    expect(docker.some((e) => e.args[0] === "info")).toBe(true);
    const ids = `${process.getuid?.()}:${process.getgid?.()}`;
    expect(
      docker.some((e) => e.args[0] === "run" && e.args.includes("--user") && e.args.includes(ids)),
    ).toBe(true);
    expect(docker.some((e) => e.args[0] === "run" && e.args.join(" ").includes("/proc/1/"))).toBe(
      true,
    );
    expect(
      docker.some(
        (e) =>
          e.args[0] === "run" &&
          e.args.includes("--network=none") &&
          e.args.join(" ").includes("curl"),
      ),
    ).toBe(true);
    // In the proxy's step only the proxy's own docker run gets the key: not the host's listener,
    // curl or the probes.
    for (const e of keyed(sim)) {
      const proxyRun =
        e.name === "docker" &&
        e.args[0] === "run" &&
        e.args.some((a) => a.endsWith("/dist/bench/proxy.js"));
      const splRun = e.name === "spl" && e.args[1] === "run";
      expect(proxyRun || splRun, `${e.name} ${e.args.join(" ")}`).toBe(true);
    }
  });

  it("uploads the checks' output, the story's cost, runner.json and the replica's records", () => {
    const sim = live();
    const u = uploadOf(sim, "live-check");
    for (const f of [
      "runner.json",
      "cost.json",
      "prepare.json",
      "results.jsonl",
      "runs/S-001/manifest.json",
    ]) {
      expect(u.files).toContain(f);
    }
    for (const f of u.files)
      expect(f).not.toMatch(/workspace|harness\.git|deps|home|node_modules|S-90|notes/);
    const text = artifactText(u);
    const printed = sim.jobs["live-check"].steps.flatMap((s) =>
      [...s.output.matchAll(/stub-probe-\d+/g)].map((m) => m[0]),
    );
    expect(printed.length).toBeGreaterThanOrEqual(8);
    for (const marker of printed) expect(text).toContain(marker);
    const cost = JSON.parse(readFileSync(join(u.path, "cost.json"), "utf8"));
    expect(cost.total_usd).toBe(0.375);
    expect(JSON.stringify(cost)).toContain("S-001");
  });

  it("counts the three roles of review.by_role in the story's cost", () => {
    const sim = live({
      results: [
        {
          story: "S-001",
          scored_in: "container",
          cost_usd: 0.5,
          review: {
            writer: { runs: 2, tokens: 10, cost_usd: 0.5 },
            reviewer: { runs: 1, tokens: 5, cost_usd: 0.25 },
            rework: { runs: 1, tokens: 3, cost_usd: 0.125 },
          },
        },
      ],
    });
    const cost = JSON.parse(
      readFileSync(join(uploadOf(sim, "live-check").path, "cost.json"), "utf8"),
    );
    expect(cost.total_usd).toBe(0.875);
  });

  it("refuses a benchmark sprint of more than one story before the key is used", () => {
    const sim = live({ inputs: { benchmark: "sprints/calc-one" } });
    expect(sim.jobs["live-check"].status).toBe("failure");
    expect(keyed(sim)).toEqual([]);
    expect(
      spl(sim, "live-check").filter((e) => e.args[1] === "run" || e.args[1] === "prepare"),
    ).toEqual([]);
    expect(sim.log.filter((e) => e.args.join(" ").includes("proxy.js"))).toEqual([]);
  });
});

describe("AC4: how to run the pilot", () => {
  const page = () => {
    const dir = join(ROOT, "docs/bench");
    const pages = readdirSync(dir).filter(
      (f) =>
        f.endsWith(".md") &&
        readFileSync(join(dir, f), "utf8").includes("bench/actions/spl-bench.yml"),
    );
    expect(pages.length, "a page of docs/bench names the workflow").toBeGreaterThanOrEqual(1);
    return pages.map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
  };

  it("says how to copy the workflow, which secret and variables to set, how to start each run and where the records land", () => {
    const text = page();
    for (const word of [
      ".github/workflows",
      "sprintloop-bench",
      "ANTHROPIC_API_KEY",
      "SPL_BENCH_MODEL",
      "SPL_BENCH_REVIEW_ROUNDS",
      "live_check",
      "sprintloop_commit",
      "Run workflow",
      "artifact",
      "runner.json",
      "cost.json",
    ]) {
      expect(text, word).toContain(word);
    }
  });

  it("says that the person checks the budget's stop rule after each sprint run, with the three roles, and that no agent starts a run", () => {
    const text = page();
    expect(text).toMatch(/stop rule/i);
    expect(text).toContain("by_role");
    expect(text).toMatch(/\bno agent\b/i);
    expect(text).not.toMatch(/\$\s?\d|\d\s?USD\b|\bUSD\s?\d/);
  });
});

describe("AC5: runner.json and one runner label", () => {
  it("runs every job on one runner label, written as a fixed value, which docs/bench names as the resource band", () => {
    const w = workflow();
    const labels = Object.values(w.jobs).map((j) => j["runs-on"]);
    expect(new Set(labels).size).toBe(1);
    const label = labels[0];
    expect(typeof label).toBe("string");
    expect(label).not.toMatch(/\$\{\{|latest/);
    const docs = readdirSync(join(ROOT, "docs/bench"))
      .map((f) => readFileSync(join(ROOT, "docs/bench", f), "utf8"))
      .join("\n");
    expect(docs).toMatch(
      new RegExp(
        `${String(label).replace(/[.]/g, "\\.")}[^\\n]*resource band|resource band[^\\n]*${String(label).replace(/[.]/g, "\\.")}`,
      ),
    );
  });

  it.each([
    ["sprint", {}],
    ["live-check", { inputs: { live_check: true, benchmark: "sprints/single" } }],
  ] as [string, SimOptions][])(
    "writes runner.json in the %s job before the first spl bench step",
    (job, opts) => {
      for (const env of [
        {
          STUB_IMAGE_ID: `sha256:${"ab12".repeat(16)}`,
          STUB_DOCKER_CLIENT: "91.0.1",
          STUB_DOCKER_SERVER: "92.0.2",
          STUB_CLI_VERSION: "9.9.9 (Claude Code)",
        },
        {
          STUB_IMAGE_ID: `sha256:${"cd34".repeat(16)}`,
          STUB_DOCKER_CLIENT: "81.2.3",
          STUB_DOCKER_SERVER: "82.4.5",
          STUB_CLI_VERSION: "8.8.8 (Claude Code)",
        },
      ]) {
        const sim = simulate({
          ...opts,
          env,
          results: [{ story: "S-001", scored_in: "container", cost_usd: 0.25, review: null }],
        });
        expect(sim.jobs[job].status, sim.jobs[job].steps.map((s) => s.output).join("\n")).toBe(
          "success",
        );
        const first = spl(sim, job)[0];
        expect(sim.runnerJsonStep[job]).toBeLessThan(stepIndex(first));
        const u = uploadOf(sim, job);
        expect(u.files).toContain("runner.json");
        const r = JSON.parse(readFileSync(join(u.path, "runner.json"), "utf8"));
        expect(Object.keys(r).sort()).toEqual(
          [
            "cli_version",
            "cpus",
            "docker_client",
            "docker_server",
            "image_id",
            "memory_bytes",
            "runner_label",
          ].sort(),
        );
        expect(r.runner_label).toBe(workflow().jobs[job]["runs-on"]);
        expect(Number.isInteger(r.cpus) && r.cpus > 0).toBe(true);
        expect(Number.isInteger(r.memory_bytes) && r.memory_bytes > 1024 * 1024).toBe(true);
        expect(r.docker_client).toBe(env.STUB_DOCKER_CLIENT);
        expect(r.docker_server).toBe(env.STUB_DOCKER_SERVER);
        expect(r.image_id).toBe(env.STUB_IMAGE_ID);
        expect(r.cli_version).toBe(env.STUB_CLI_VERSION);
        const inspected = sim.log.find(
          (e) => e.name === "docker" && e.args[0] === "run" && e.args.includes("--version"),
        );
        const build = sim.log.find((e) => e.name === "docker" && e.args[0] === "build");
        expect(inspected?.args).toContain(build?.args[build.args.indexOf("--tag") + 1]);
      }
    },
  );
});
