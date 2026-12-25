// Acceptance tests for S-064: the pilot's key and budget check in docs/bench/pilot.md, and a
// sprint run (or the live check) whose scoring step fails or is cut still leaving its replica.
// Locked oracle: do not edit after the spec commit.
//
// Nothing here runs Docker, the model API or the network. The workflow is read offline with the
// `yaml` package, as S-052's tests read it. The steps of a job from the one after `spl bench run`
// to its end run with bash in a temporary workspace, in order, honouring `if:` (default success,
// or always()), with `spl` and `docker` as stubs on PATH. A step that runs past this file's short
// limit is killed with its process group, as GitHub cuts a step at its `timeout-minutes`. The
// upload step lists the folder it would upload.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const WORKFLOW = join(ROOT, "bench/actions/spl-bench.yml");
const PILOT = join(ROOT, "docs/bench/pilot.md");
const OUTSIDE = "s064-outside-content-7d1f";

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  shell?: string;
  if?: string | boolean;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
  "working-directory"?: string;
  "timeout-minutes"?: unknown;
};
type Job = {
  if?: unknown;
  environment?: unknown;
  "timeout-minutes"?: unknown;
  steps: Step[];
};
type Workflow = { jobs: Record<string, Job> };

const workflow = (): Workflow => parse(readFileSync(WORKFLOW, "utf8")) as Workflow;
const pilot = () => readFileSync(PILOT, "utf8");

/** The text of a `## ` or `### ` section of pilot.md, by a pattern of its heading. */
function section(text: string, heading: RegExp): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^#{2,3} /.test(l) && heading.test(l));
  expect(start, `pilot.md has a section ${heading}`).toBeGreaterThanOrEqual(0);
  const level = (lines[start].match(/^#+/) ?? [""])[0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#+) /.exec(lines[i]);
    if (m && m[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n");
}

const flat = (s: string) => s.replace(/\*\*/g, "").replace(/\s+/g, " ");

// ---------------------------------------------------------------------------------------------
// The stubs and the runner of a job's tail.

let SCRATCH = "";
let STUBS = "";

const SPL_STUB = String.raw`#!/bin/bash
# Logs its arguments as one JSON line, then acts as told by STUB_SCORE.
node -e 'const fs=require("fs");fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({step: process.env.STUB_STEP, args: process.argv.slice(1)})+"\n")' -- "$@"
[ "$1" = bench ] || exit 2
case "$2" in
  score)
    for a in "$@"; do [ "$a" = --rework ] && exit 0; done
    case "$STUB_SCORE" in
      fail) exit 1 ;;
      hang) echo $$ >> "$STUB_PIDS"; exec sleep 30 > /dev/null 2>&1 ;;
    esac
    echo '{"story":"S-001","scored_in":"container","cost_usd":0.5,"review":null}' > "$3/results.jsonl"
    ;;
  validate) [ "$STUB_SCORE" = invalid ] && exit 1 ;;
  summary) echo "| stub summary |" ;;
esac
exit 0
`;

const DOCKER_STUB = `#!/bin/sh
case "$1 $2" in
  "image inspect") echo "sha256:0123" ;;
esac
exit 0
`;

type Tail = {
  status: "success" | "failure";
  calls: { step: string; args: string[] }[];
  limits: Record<string, number>;
  artifact: string;
  files: string[];
  uploaded: boolean;
  out: string;
};

function storiesYaml(n: number): string {
  const lines = ["schema_version: 1", "id: tail-sprint", "stories:"];
  for (let i = 1; i <= n; i++) {
    const id = `S-${String(i).padStart(3, "0")}`;
    lines.push(`  - id: ${id}`, `    file: stories/${id}.md`);
  }
  return `${lines.join("\n")}\n`;
}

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

/** Runs the steps of `jobName` after its `spl bench run` step, on a replica that run left. */
function runTail(jobName: string, stories: number, score: string): Tail {
  const job = workflow().jobs[jobName];
  const root = mkdtempSync(join(SCRATCH, "tail-"));
  const ws = join(root, "ws");
  const temp = join(root, "temp");
  const bench = join(ws, "benchmark-repo", "sprints", "tail");
  mkdirSync(bench, { recursive: true });
  writeFileSync(join(bench, "benchmark.yaml"), storiesYaml(stories));
  mkdirSync(join(ws, "sprintloop"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(ws, "sprintloop", "node_modules"));
  // The replica as run left it, and what the earlier steps wrote to the artifact folder.
  const dir = join(temp, "spl-replica");
  const put = (p: string, text: string) => {
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, text);
  };
  put(join(dir, "prepare.json"), '{"image_digest":"sha256:0123"}\n');
  put(join(dir, "harness.git", "config"), "[core]\n");
  put(join(dir, "deps", "lib.txt"), "deps\n");
  put(join(dir, "runs", "S-001", "manifest.json"), '{"story":"S-001"}\n');
  put(join(dir, "records", ".sprint", "ledger.jsonl"), "{}\n");
  put(join(dir, "workspace", "src", "a.js"), "workspace file\n");
  put(join(root, "outside.txt"), `${OUTSIDE}\n`);
  symlinkSync(join(root, "outside.txt"), join(dir, "workspace", "outside"));
  spawnSync("mkfifo", [join(dir, "workspace", "pipe")]);
  put(join(temp, "spl-artifact", "runner.json"), "{}\n");
  const log = join(root, "stub.log");
  const pids = join(root, "pids");
  writeFileSync(log, "");
  writeFileSync(pids, "");

  const start = job.steps.findIndex((s) => /\bspl bench run\b/.test(s.run ?? ""));
  expect(start, `${jobName} runs spl bench run`).toBeGreaterThanOrEqual(0);
  const limits: Record<string, number> = {};
  const extraEnv: Record<string, string> = {};
  let status: "success" | "failure" = "success";
  let artifact = "";
  let uploaded = false;
  let out = "";
  for (let index = start + 1; index < job.steps.length; index++) {
    const step = job.steps[index];
    const cond = step.if === undefined ? "" : String(step.if);
    if (cond !== "" && !/always\(\)/.test(cond))
      throw new Error(`if this test cannot run: ${cond}`);
    if (cond === "" && status !== "success") continue;
    limits[String(index)] = Number(step["timeout-minutes"]);
    if (step.uses) {
      if (!step.uses.startsWith("actions/upload-artifact@"))
        throw new Error(`action this test does not run: ${step.uses}`);
      artifact = String(step.with?.path ?? "").replace(/\$\{\{\s*runner\.temp\s*\}\}/g, temp);
      uploaded = true;
      continue;
    }
    const stepEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(step.env ?? {})) {
      if (/\$\{\{/.test(String(v))) throw new Error(`env this test cannot fill: ${k}`);
      stepEnv[k] = String(v);
    }
    const script = join(root, `step-${index}.sh`);
    writeFileSync(script, step.run ?? "");
    const githubEnv = join(root, "github-env");
    writeFileSync(githubEnv, "");
    const cwd = step["working-directory"] ? join(ws, String(step["working-directory"])) : ws;
    const r = spawnSync("setsid", ["bash", "--noprofile", "--norc", "-eo", "pipefail", script], {
      cwd,
      encoding: "utf8",
      timeout: 20_000,
      killSignal: "SIGKILL",
      env: {
        PATH: `${STUBS}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        HOME: join(root, "home"),
        LANG: "C.UTF-8",
        GITHUB_WORKSPACE: ws,
        GITHUB_ENV: githubEnv,
        GITHUB_OUTPUT: join(root, "github-output"),
        GITHUB_JOB: jobName,
        RUNNER_TEMP: temp,
        SPL_BENCHMARK: "sprints/tail",
        SPL_CONDITION: "full",
        SPL_REPLICA: "1",
        SPL_BENCH_MODEL: "model-a-1",
        SPL_BENCH_REVIEW_ROUNDS: "2",
        SPL_IMAGE: "sprintloop-bench:run",
        STUB_LOG: log,
        STUB_PIDS: pids,
        STUB_STEP: String(index),
        STUB_SCORE: score,
        ...extraEnv,
        ...stepEnv,
      },
    });
    try {
      if (r.pid) process.kill(-r.pid, "SIGKILL");
    } catch {
      // the group has ended
    }
    out += `\n## step ${index} ${step.name ?? ""}: ${r.status}\n${r.stdout}${r.stderr}`;
    for (const line of readFileSync(githubEnv, "utf8").split("\n")) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
      if (m) extraEnv[m[1]] = m[2];
    }
    if (r.status !== 0) status = "failure";
  }
  for (const pid of readFileSync(pids, "utf8").split("\n").filter(Boolean)) {
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch {
      // already ended
    }
  }
  const calls = readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { step: string; args: string[] });
  return { status, calls, limits, artifact, files: listFiles(artifact), uploaded, out };
}

const REPLICA_PARTS = [
  "prepare.json",
  "harness.git/config",
  "deps/lib.txt",
  "runs/S-001/manifest.json",
  "workspace/src/a.js",
];

/** The replica's entries the artifact holds, as files or inside a tar file, with their types. */
function replicaIn(t: Tail): Map<string, string> {
  const entries = new Map<string, string>();
  for (const f of t.files) entries.set(f, "file");
  for (const f of t.files.filter((x) => x.endsWith(".tar"))) {
    const r = spawnSync("tar", ["-tvf", join(t.artifact, f)], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    for (const line of r.stdout.split("\n").filter(Boolean)) {
      const type = line[0] === "l" ? "link" : line[0] === "d" ? "dir" : "file";
      const name = line
        .replace(/ -> .*$/, "")
        .split(/\s+/)
        .slice(5)
        .join(" ");
      entries.set(name.replace(/^\.\//, "").replace(/\/$/, ""), type);
    }
  }
  return entries;
}

/** The prefix under which the artifact holds the whole replica, or undefined. */
function replicaPrefix(entries: Map<string, string>): string | undefined {
  for (const name of entries.keys()) {
    if (!name.endsWith("prepare.json")) continue;
    const prefix = name.slice(0, -"prepare.json".length);
    if (REPLICA_PARTS.every((p) => entries.get(prefix + p) === "file")) return prefix;
  }
  return undefined;
}

function artifactBytes(t: Tail): string {
  return t.files.map((f) => readFileSync(join(t.artifact, f), "latin1")).join("\n");
}

function expectReplicaKept(t: Tail) {
  expect(t.uploaded, t.out).toBe(true);
  const entries = replicaIn(t);
  const prefix = replicaPrefix(entries);
  expect(prefix, `the artifact holds the replica: ${[...entries.keys()].join(", ")}`).toBeDefined();
  const link = entries.get(`${prefix}workspace/outside`);
  expect(link === undefined || link === "link", "a link is kept as a link, if at all").toBe(true);
  expect(artifactBytes(t), "nothing is read through a link").not.toContain(OUTSIDE);
}

function expectNoReplica(t: Tail) {
  expect(t.uploaded, t.out).toBe(true);
  const entries = replicaIn(t);
  expect(replicaPrefix(entries)).toBeUndefined();
  for (const name of entries.keys())
    expect(name).not.toMatch(/(^|\/)(workspace|harness\.git|deps)(\/|$)|\.tar$/);
}

const scoreCalls = (t: Tail) =>
  t.calls.filter((c) => c.args[0] === "bench" && c.args[1] === "score");
const testedScores = (t: Tail) => scoreCalls(t).filter((c) => !c.args.includes("--rework"));
const timeoutOf = (args: string[]) => {
  const i = args.indexOf("--timeout");
  return i < 0 ? undefined : args[i + 1];
};

beforeAll(() => {
  SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "spl-s064-")));
  chmodSync(SCRATCH, 0o755);
  STUBS = join(SCRATCH, "stubs");
  mkdirSync(STUBS);
  writeFileSync(join(STUBS, "spl"), SPL_STUB);
  writeFileSync(join(STUBS, "docker"), DOCKER_STUB);
  chmodSync(join(STUBS, "spl"), 0o755);
  chmodSync(join(STUBS, "docker"), 0o755);
});

afterAll(() => {
  if (SCRATCH) rmSync(SCRATCH, { recursive: true, force: true });
});

const JOBS = ["sprint", "live-check"] as const;

// ---------------------------------------------------------------------------------------------

describe("S-064 AC1: the key's setup in pilot.md", () => {
  const setup = () => section(pilot(), /^## Set up the benchmark repository/);
  /** The setup's text before the step that puts the key in a secret. */
  const beforeKey = () => {
    const text = setup();
    const at = text.search(/the secret `ANTHROPIC_API_KEY`/);
    expect(at, "the setup has the step that sets the key").toBeGreaterThan(0);
    return flat(text.slice(0, at));
  };

  it("says to use a key made only for the pilot, in a workspace with the stage's cap, replaced after each stage", () => {
    const t = beforeKey();
    expect(t).toMatch(/key (made )?only for the pilot|pilot's own key|key of its own/i);
    expect(t).toMatch(/workspace of its own/i);
    expect(t).toMatch(/spend limit/i);
    expect(t).toMatch(/stage's cap/i);
    expect(t).toMatch(
      /(replace|rotate)[^.]*key[^.]*after each stage|after each stage[^.]*(replace|rotate|new key)/i,
    );
  });

  it("says that no agent session holds write access while the key is set, removed before and given back after deleting the secret", () => {
    const t = beforeKey();
    expect(t).toMatch(/Claude GitHub App/);
    expect(t).toMatch(/no agent session[^.]*write access|write access[^.]*no agent/i);
    expect(t).toMatch(/remove[^.]*before[^.]*(setting|sets|set) the key/i);
    expect(t).toMatch(
      /(give|gives|restore|restores)[^.]*(back|access)?[^.]*only after[^.]*delet[^.]*secret/i,
    );
    expect(t).toMatch(/any other agent('s)? token/i);
  });

  it("says to make main the benchmark repository's default branch", () => {
    expect(beforeKey()).toMatch(/`main`[^.]*default branch|default branch[^.]*`main`/);
  });

  it("says why: on GitHub Free a user's private repository has no environment secrets, deployment branches or required reviewers", () => {
    const t = beforeKey();
    expect(t).toMatch(/GitHub Free/);
    expect(t).toMatch(/environment secrets/);
    expect(t).toMatch(/deployment branches/);
    expect(t).toMatch(/required reviewers/);
    expect(t).toMatch(/repository secret/);
    expect(t).toMatch(/any workflow on any branch/);
  });

  it("no longer relies on an environment: no job names one and the guide does not ask to create it", () => {
    for (const [name, job] of Object.entries(workflow().jobs))
      expect(job.environment, `${name} names no environment`).toBeUndefined();
    expect(setup()).not.toMatch(/create the environment/i);
    expect(flat(setup())).not.toMatch(/secret of the `spl-bench` environment/);
  });
});

describe("S-064 AC2: the budget's stop rule", () => {
  const rule = () => flat(section(pilot(), /^## The budget's stop rule/));

  it("makes the account's usage report for the pilot's key or workspace the budget, read after each sprint run", () => {
    const t = rule();
    expect(t).toMatch(/usage report/i);
    expect(t).toMatch(
      /usage report[^.]*(pilot's key|key)[^.]*workspace|usage report[^.]*workspace/i,
    );
    expect(t).toMatch(/after each sprint run/i);
    expect(t).toMatch(/(usage report|it) is the budget|budget is the[^.]*usage report/i);
  });

  it("makes review.by_role a cross-check, not the budget, and reads a null cost_usd from the usage report", () => {
    const t = rule();
    expect(t).toMatch(/review\.by_role/);
    expect(t).toMatch(/cross-check/i);
    expect(t).toMatch(/not the budget/i);
    expect(t).toMatch(/`null`[^.]*usage report|usage report[^.]*`null`/);
  });

  it("still stops at the cap and tells the maintainer, with no amount in the repository", () => {
    const t = rule();
    expect(t).toMatch(/stop[^.]*cap[^.]*tell[^.]*maintainer/i);
    expect(t).not.toMatch(/\$\s?\d|\d+(\.\d+)? ?(USD|dollars|EUR|€)/i);
  });
});

describe("S-064 AC3 and AC5: score passes --timeout and the scoring step's limit holds every command", () => {
  it.each(JOBS)(
    "the %s job passes --timeout to every spl bench score in its run scripts",
    (job) => {
      const steps = workflow().jobs[job].steps;
      const lines = steps.flatMap((s) => {
        const run = s.run ?? "";
        return run
          .split("\n")
          .filter((l) => /spl bench score\b/.test(l))
          .map((l) => run.slice(run.indexOf(l)).split(/\n(?!\s+--)/)[0]);
      });
      expect(lines.length).toBeGreaterThan(0);
      for (const whole of lines) expect(whole, whole).toMatch(/--timeout\s+\S/);
    },
  );

  const cases: [string, number][] = [
    ["sprint", 1],
    ["sprint", 2],
    ["sprint", 5],
    ["sprint", 9],
    ["live-check", 1],
  ];
  it.each(cases)(
    "in %s with %i stories, (1 + 4 x stories) x timeout fits the scoring step's limit",
    (job, n) => {
      const t = runTail(job, n, "ok");
      expect(t.status, t.out).toBe("success");
      const scored = testedScores(t);
      expect(scored, t.out).toHaveLength(1);
      const timeout = Number(timeoutOf(scored[0].args));
      expect(Number.isInteger(timeout) && timeout > 0, scored[0].args.join(" ")).toBe(true);
      expect(timeout).toBeLessThanOrEqual(600);
      expect(timeout).toBeGreaterThanOrEqual(60);
      const limit = t.limits[scored[0].step];
      expect(Number.isFinite(limit), "the scoring step has a limit").toBe(true);
      expect((1 + 4 * n) * timeout).toBeLessThanOrEqual(limit * 60);
      expect(limit).toBeLessThanOrEqual(Number(workflow().jobs[job]["timeout-minutes"]));
      for (const c of scoreCalls(t))
        expect(timeoutOf(c.args), c.args.join(" ")).toBe(String(timeout));
    },
  );

  it("gives the scoring room for a typical sprint: two stories get more per command than nine", () => {
    const two = Number(timeoutOf(testedScores(runTail("sprint", 2, "ok"))[0].args));
    const nine = Number(timeoutOf(testedScores(runTail("sprint", 9, "ok"))[0].args));
    expect(two).toBeGreaterThan(nine);
  });

  it("refuses to score with too short a timeout: a sprint too big for the step is not scored, and its replica is kept", () => {
    const t = runTail("sprint", 60, "ok");
    for (const c of testedScores(t)) {
      const timeout = Number(timeoutOf(c.args));
      expect((1 + 4 * 60) * timeout).toBeLessThanOrEqual(t.limits[c.step] * 60);
      expect(timeout).toBeGreaterThanOrEqual(60);
    }
    if (testedScores(t).length === 0) {
      expect(t.status).toBe("failure");
      expectReplicaKept(t);
    }
  });

  it.each(JOBS)("in %s, the steps from spl bench run to the upload fit the job's limit", (job) => {
    const j = workflow().jobs[job];
    const start = j.steps.findIndex((s) => /\bspl bench run\b/.test(s.run ?? ""));
    expect(start).toBeGreaterThanOrEqual(0);
    let sum = 0;
    for (const s of j.steps.slice(start)) {
      const m = Number(s["timeout-minutes"]);
      expect(Number.isInteger(m) && m > 0, `${s.name ?? s.uses} has a limit`).toBe(true);
      sum += m;
    }
    expect(sum).toBeLessThanOrEqual(Number(j["timeout-minutes"]));
    expect(Number(j["timeout-minutes"])).toBeLessThanOrEqual(360);
  });

  it("pilot.md gives the same limits as the workflow for spl bench run and score --container", () => {
    const steps = workflow().jobs.sprint.steps;
    const run = steps.find((s) => /\bspl bench run\b/.test(s.run ?? ""));
    const score = steps.find(
      (s) => /spl bench score\b/.test(s.run ?? "") && /--container/.test(s.run ?? ""),
    );
    const text = flat(section(pilot(), /^### How long a run may take/));
    expect(text).toContain(`\`spl bench run\` ${run?.["timeout-minutes"]} minutes`);
    expect(text).toContain(`\`score --container\` ${score?.["timeout-minutes"]}`);
  });
});

describe("S-064 AC4 and AC5: a scoring step that fails or is cut leaves the replica", () => {
  it.each([
    ["sprint", "fail"],
    ["sprint", "hang"],
    ["live-check", "fail"],
    ["live-check", "hang"],
    ["live-check", "invalid"],
  ])(
    "in %s, when scoring does %s, the artifact holds the whole replica, links kept as links",
    (job, how) => {
      const t = runTail(job, 1, how);
      expect(t.status, t.out).toBe("failure");
      expect(testedScores(t).length, t.out).toBe(1);
      expectReplicaKept(t);
      expect(t.files).toContain("prepare.json");
      expect(t.files).toContain("runner.json");
    },
  );

  it.each(JOBS)("in %s, when scoring succeeds, the artifact holds no replica", (job) => {
    const t = runTail(job, 2, "ok");
    expect(t.status, t.out).toBe("success");
    expectNoReplica(t);
    expect(t.files).toContain("results.jsonl");
  });

  it.each(JOBS)(
    "in %s, the upload runs after every step and uploads the folder collect writes",
    (job) => {
      const steps = workflow().jobs[job].steps;
      const upload = steps.findIndex((s) => s.uses?.startsWith("actions/upload-artifact@"));
      const scoring = steps.findIndex((s) => /spl bench score\b/.test(s.run ?? ""));
      expect(upload).toBe(steps.length - 1);
      expect(scoring).toBeLessThan(upload);
      expect(String(steps[upload].if ?? "")).toMatch(/always\(\)/);
    },
  );

  it("pilot.md says how to score a kept replica again", () => {
    const t = flat(section(pilot(), /^#+ Scoring again/i));
    expect(t).toMatch(/spl bench score/);
    expect(t).toMatch(/--timeout/);
    expect(t).toMatch(/--container/);
    expect(t).toMatch(/\btar\b/);
    expect(t).toMatch(/--benchmark/);
  });
});
