// Stricter acceptance tests for S-052, written by the pull request's security reviewer in round 1
// (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what AC2 and AC3
// already require, as the story's Refinement settles them:
// - the key is in the environment of the three steps only, and inside them only `spl bench run`
//   and the proxy's own `docker run` get it: no other process, under any variable name, and no
//   later step through $GITHUB_ENV;
// - no file the jobs leave holds the key;
// - the live check's host listener serves an empty folder;
// - the live check's artifact holds exactly its listed files.
//
// As in S-052's locked file, the workflow is read offline and each job's run: scripts run with
// bash in a temporary folder, against stubs that record their arguments and which of their
// variables hold the key: no Docker, no network, no key. The fake key is assembled at run time.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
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
const FAKE_KEY = [
  "sk",
  "ant",
  "FAKE",
  "s052r1sec",
  "0123456789abcdefghijklmnopqrstuvwxyzABCD",
].join("-");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

type Step = {
  uses?: string;
  run?: string;
  shell?: string;
  if?: string | boolean;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
  "working-directory"?: string;
};
type Job = { if?: string | boolean; env?: Record<string, unknown>; steps: Step[] };
type Ctx = Record<string, unknown>;
type Entry = {
  name: string;
  args: string[];
  step: string;
  keyed: string[];
  cwd: string;
  n: number;
};

const truthy = (v: unknown) =>
  !(v === false || v === 0 || v === "" || v === null || v === undefined);

/** The expressions a workflow like this one uses: names, literals, !, ==, !=, &&, || and ( ). */
function evaluate(expr: string, ctx: Ctx, status: string): unknown {
  const tokens = expr.match(/'(?:[^']|'')*'|&&|\|\||==|!=|[!()]|[\w.-]+\(\)|[\w.-]+/g) ?? [];
  if (tokens.join("") !== expr.replace(/\s/g, "")) throw new Error(`cannot read: ${expr}`);
  let pos = 0;
  const primary = (): unknown => {
    const t = tokens[pos++];
    if (t === undefined) throw new Error(`ends early: ${expr}`);
    if (t === "!") return !truthy(primary());
    if (t === "(") {
      const v = or();
      if (tokens[pos++] !== ")") throw new Error(`no closing parenthesis: ${expr}`);
      return v;
    }
    if (t.startsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
    if (t === "true" || t === "false") return t === "true";
    const fns: Record<string, boolean> = {
      "always()": true,
      "success()": status === "success",
      "failure()": status === "failure",
      "cancelled()": false,
    };
    if (t in fns) return fns[t];
    if (/^\d/.test(t)) return Number(t);
    const [head, ...rest] = t.split(".");
    if (!(head in ctx)) throw new Error(`context this test does not provide: ${t}`);
    const v = rest.reduce<unknown>(
      (o, k) => (o && typeof o === "object" ? (o as Ctx)[k] : undefined),
      ctx[head],
    );
    return v ?? "";
  };
  const compare = (): unknown => {
    let v = primary();
    while (tokens[pos] === "==" || tokens[pos] === "!=") {
      const op = tokens[pos++];
      const w = primary();
      const eq = String(v).toLowerCase() === String(w).toLowerCase() && typeof v === typeof w;
      v = op === "==" ? eq : !eq;
    }
    return v;
  };
  const and = (): unknown => {
    let v = compare();
    while (tokens[pos] === "&&") {
      pos++;
      const w = compare();
      v = truthy(v) ? w : v;
    }
    return v;
  };
  const or = (): unknown => {
    let v = and();
    while (tokens[pos] === "||") {
      pos++;
      const w = and();
      v = truthy(v) ? v : w;
    }
    return v;
  };
  const v = or();
  if (pos !== tokens.length) throw new Error(`cannot read: ${expr}`);
  return v;
}

const fill = (value: unknown, ctx: Ctx) =>
  String(value).replace(/\$\{\{([\s\S]*?)\}\}/g, (_m, e: string) =>
    String(evaluate(e.trim(), ctx, "success") ?? ""),
  );

function runs(cond: string | boolean | undefined, ctx: Ctx, status: string): boolean {
  if (cond === undefined || typeof cond === "boolean")
    return cond !== false && status === "success";
  const expr = (/^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(cond)?.[1] ?? cond).trim();
  const v = truthy(evaluate(expr, ctx, status));
  return /(always|success|failure|cancelled)\(\)/.test(expr) ? v : v && status === "success";
}

// ---------------------------------------------------------------------------------------------
// Stubs: each records its name, arguments, step, cwd, the number of entries in its cwd, and the
// names of its variables whose value holds the key (read from a file outside every run folder).

const STUB = String.raw`
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [name, ...args] = process.argv.slice(2);
const env = process.env;
const key = readFileSync(env.STUB_KEY_FILE, "utf8");
const keyed = Object.entries(env).filter(([, v]) => v.includes(key)).map(([k]) => k);
appendFileSync(env.STUB_LOG, JSON.stringify({ name, args, step: env.STUB_STEP, keyed,
  cwd: process.cwd(), n: readdirSync(".").length }) + "\n");
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : ""; };
const write = (f, t) => { mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, t); };
if (name === "docker") {
  const fmt = opt("--format") || opt("-f");
  const [a, b] = args;
  if (a === "version") console.log(fmt.includes("Server") ? "92.0.2" : "91.0.1");
  else if (a === "image" && b === "inspect") console.log("sha256:" + "ab12".repeat(16) + (fmt.includes(".Os") ? " linux/amd64" : ""));
  else if (a === "logs") console.log("listening 8080");
  else if (a === "network" && b === "inspect") console.log(fmt.includes("Gateway") ? "172.30.0.1" : "0123456789abcdef");
  else if (a === "inspect") console.log("172.30.0.2");
  else if (a === "run") console.log(args.includes("--version") ? "9.9.9 (stub)" : "probe");
} else if (name === "spl") {
  const [, cmd, target] = args;
  if (cmd === "prepare") {
    write(join(opt("--out"), "prepare.json"), JSON.stringify({ image_digest: "stub" }) + "\n");
    write(join(opt("--out"), "workspace", "index.js"), "workspace\n");
  } else if (cmd === "run") {
    const yaml = readFileSync(join(opt("--benchmark"), "benchmark.yaml"), "utf8");
    for (const [, s] of yaml.matchAll(/^\s*-\s*id:\s*(S-\d+)\s*$/gm)) {
      write(join(target, "runs", s, "manifest.json"), JSON.stringify({ story: s }) + "\n");
      write(join(target, "runs", s, "result.json"), "{}\n");
      write(join(target, "runs", s, "home", ".claude.json"), "{}\n");
    }
    write(join(target, "records", ".sprint", "ledger.jsonl"), "{}\n");
  } else if (cmd === "score" && !args.includes("--rework")) {
    const line = { story: "S-001", scored_in: "container", cost_usd: 0.25, review: null };
    writeFileSync(join(target, "results.jsonl"), JSON.stringify(line) + "\n");
  } else if (cmd === "summary") console.log("| summary |");
} else if (name === "curl") console.log("403");
`;

let SCRATCH = "";
let STUBS = "";
let SPRINTLOOP = "";
let COMMIT = "";
let KEY_FILE = "";

beforeAll(() => {
  SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "spl-s052-sec-")));
  chmodSync(SCRATCH, 0o755);
  KEY_FILE = join(SCRATCH, "key");
  writeFileSync(KEY_FILE, FAKE_KEY);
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
  writeFileSync(
    join(SPRINTLOOP, "bench", "container", "build.sh"),
    '#!/bin/sh\nexec docker build --tag "$1" context\n',
  );
  chmodSync(join(SPRINTLOOP, "bench", "container", "build.sh"), 0o755);
  symlinkSync(join(ROOT, "node_modules"), join(SPRINTLOOP, "node_modules"));
  const git = (...a: string[]) =>
    spawnSync("git", a, { cwd: SPRINTLOOP, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@invalid", "commit", "-q", "-m", "one");
  COMMIT = git("rev-parse", "HEAD").stdout.trim();
});

afterAll(() => {
  if (SCRATCH) rmSync(SCRATCH, { recursive: true, force: true });
});

function benchmarkRepo(dest: string) {
  const put = (path: string, stories: string[]) => {
    mkdirSync(join(dest, path), { recursive: true });
    const lines = stories.flatMap((s) => [`  - id: ${s}`, `    file: stories/${s}.md`]);
    writeFileSync(
      join(dest, path, "benchmark.yaml"),
      ["id: stub", "stories:", ...lines, ""].join("\n"),
    );
  };
  put("sprints/two", ["S-001", "S-002"]);
  put("sprints/one", ["S-001"]);
}

/** Files under `dir`, never following a link. */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    const s = lstatSync(p);
    return s.isDirectory() ? files(p) : s.isFile() ? [p] : [];
  });
}

type Sim = {
  root: string;
  ws: string;
  log: Entry[];
  upload: string[];
  status: string;
  out: string;
};

function simulate(live: boolean): Sim {
  const w = parse(readFileSync(join(ROOT, "bench/actions/spl-bench.yml"), "utf8")) as {
    jobs: Record<string, Job>;
  };
  const root = mkdtempSync(join(SCRATCH, "run-"));
  chmodSync(root, 0o755);
  const ws = join(root, "work", "bench-repo");
  const temp = join(root, "work", "_temp");
  for (const d of [ws, temp, join(root, "home"), join(root, "files")])
    mkdirSync(d, { recursive: true });
  const log = join(root, "stub.log");
  writeFileSync(log, "");
  const inputs = {
    benchmark: live ? "sprints/one" : "sprints/two",
    condition: "baseline",
    replica: "1",
    sprintloop_commit: COMMIT,
    live_check: live,
  };
  const sim: Sim = { root, ws, log: [], upload: [], status: "skipped", out: "" };
  for (const [jobName, job] of Object.entries(w.jobs)) {
    const ctx: Ctx = {
      inputs,
      vars: { SPL_BENCH_MODEL: "model-a-1", SPL_BENCH_REVIEW_ROUNDS: "3" },
      secrets: { ANTHROPIC_API_KEY: FAKE_KEY },
      github: { workspace: ws, job: jobName, repository: "owner/bench-repo" },
      runner: { temp, os: "Linux" },
      env: {},
    };
    if (!runs(job.if, ctx, "success")) continue;
    const jobEnv = Object.fromEntries(
      Object.entries(job.env ?? {}).map(([k, v]) => [k, fill(v, ctx)]),
    );
    const extraEnv: Record<string, string> = {};
    const extraPath: string[] = [];
    let status = "success";
    for (const [index, step] of job.steps.entries()) {
      ctx.env = { ...jobEnv, ...extraEnv };
      if (!runs(step.if, ctx, status)) continue;
      const withs = Object.fromEntries(
        Object.entries(step.with ?? {}).map(([k, v]) => [k, fill(v, ctx)]),
      );
      if (step.uses?.startsWith("actions/checkout@")) {
        const dest = join(ws, withs.path ?? ".");
        if (withs.repository?.endsWith("/sprintloop"))
          cpSync(SPRINTLOOP, dest, { recursive: true, verbatimSymlinks: true });
        else benchmarkRepo(dest);
        continue;
      }
      if (step.uses?.startsWith("actions/setup-node@")) continue;
      if (step.uses?.startsWith("actions/upload-artifact@")) {
        sim.upload = files(withs.path).map((f) => relative(withs.path, f));
        continue;
      }
      if (step.uses) throw new Error(`action this test does not run: ${step.uses}`);
      expect(step.shell, `${jobName} step ${index}`).toBe("bash");
      const tag = `${jobName}-${index}`;
      const script = join(root, "files", `${tag}.sh`);
      writeFileSync(script, step.run ?? "");
      const gh = {
        GITHUB_ENV: join(root, "files", `${tag}.env`),
        GITHUB_PATH: join(root, "files", `${tag}.path`),
      };
      for (const f of Object.values(gh)) writeFileSync(f, "");
      const stepEnv = Object.fromEntries(
        Object.entries(step.env ?? {}).map(([k, v]) => [k, fill(v, ctx)]),
      );
      const cwd = step["working-directory"] ? join(ws, step["working-directory"]) : ws;
      const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", script], {
        cwd,
        encoding: "utf8",
        timeout: 60_000,
        env: {
          PATH: [...extraPath, STUBS, process.env.PATH ?? "/usr/bin:/bin"].join(":"),
          HOME: join(root, "home"),
          LANG: "C.UTF-8",
          GITHUB_WORKSPACE: ws,
          RUNNER_TEMP: temp,
          ...gh,
          STUB_LOG: log,
          STUB_STEP: `${jobName}:${index}`,
          STUB_KEY_FILE: KEY_FILE,
          ...jobEnv,
          ...extraEnv,
          ...stepEnv,
        },
      });
      sim.out += `${r.stdout}\n${r.stderr}\n`;
      for (const line of readFileSync(gh.GITHUB_ENV, "utf8").split("\n")) {
        const m = /^([A-Za-z_]\w*)=(.*)$/.exec(line);
        if (m) extraEnv[m[1]] = m[2];
      }
      for (const line of readFileSync(gh.GITHUB_PATH, "utf8").split("\n"))
        if (line) extraPath.unshift(line);
      if (r.status !== 0) status = "failure";
    }
    sim.status = status;
  }
  sim.log = readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Entry);
  return sim;
}

const isSplRun = (e: Entry) => e.name === "spl" && e.args[0] === "bench" && e.args[1] === "run";
const isProxyRun = (e: Entry) =>
  e.name === "docker" && e.args[0] === "run" && e.args.some((a) => a.endsWith("/bench/proxy.js"));

describe("AC2 and AC3, stricter: where the key and the records go", () => {
  it.each([false, true])(
    "lets the key reach no process but spl bench run and the proxy's docker run, under any name (live check %s)",
    (live) => {
      const sim = simulate(live);
      expect(sim.status, sim.out).toBe("success");
      const keyed = sim.log.filter((e) => e.keyed.length > 0);
      expect(keyed.filter(isSplRun)).toHaveLength(1);
      expect(keyed.filter(isProxyRun)).toHaveLength(live ? 1 : 0);
      for (const e of keyed)
        expect(isSplRun(e) || isProxyRun(e), `${e.step} ${e.name} ${e.keyed}`).toBe(true);
      for (const e of keyed) expect(e.keyed, `${e.step} ${e.name}`).toEqual(["ANTHROPIC_API_KEY"]);
    },
  );

  it.each([false, true])(
    "leaves the key in no file of the workspace, the runner's temp folder or the step files (live check %s)",
    (live) => {
      const sim = simulate(live);
      expect(sim.status, sim.out).toBe("success");
      const all = files(sim.root);
      expect(all.length).toBeGreaterThan(10);
      for (const f of all) expect(readFileSync(f, "utf8"), f).not.toContain(FAKE_KEY);
    },
  );

  it("serves an empty folder outside the workspace from the live check's host listener", () => {
    const sim = simulate(true);
    expect(sim.status, sim.out).toBe("success");
    const listener = sim.log.filter((e) => e.name === "python3");
    expect(listener).toHaveLength(1);
    expect(listener[0].args).toEqual(expect.arrayContaining(["http.server", "8999"]));
    expect(listener[0].n).toBe(0);
    expect(relative(sim.ws, listener[0].cwd).startsWith("..")).toBe(true);
  });

  it("uploads exactly the live check's files", () => {
    const sim = simulate(true);
    expect(sim.status, sim.out).toBe("success");
    expect(sim.upload.sort()).toEqual(
      [
        "cost.json",
        "live/image.txt",
        "live/proxy.txt",
        "live/score.txt",
        "prepare.json",
        "records/ledger.jsonl",
        "results.jsonl",
        "runner.json",
        "runs/S-001/manifest.json",
      ].sort(),
    );
  });
});
