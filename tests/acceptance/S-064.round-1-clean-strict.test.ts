// Stricter acceptance tests for S-064, written by the pull request's clean-context reviewer
// (round 1) under docs/adr/0008-reviewers-may-strengthen-the-oracle.md. They assert only what the
// criteria already require:
// - AC2: in pilot.md's stop rule, the records are the cross-check and the usage report is not,
//   and each sentence that says what the budget is names the usage report, with no condition;
// - AC4 and AC5: when the scoring step fails, the artifact holds the whole of the replica's
//   `runs/` (each story's result file, transcripts and review folders, not only its manifest).
//
// Nothing here runs Docker, the model API or the network. The steps of a job after its
// `spl bench run` step run with bash in a temporary folder, in order, honouring `if:` (default
// success, or always()), with `spl` and `docker` as stubs on PATH, as S-064's locked tests do.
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
import { dirname, join, relative, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const WORKFLOW = join(ROOT, "bench/actions/spl-bench.yml");
const PILOT = join(ROOT, "docs/bench/pilot.md");

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  if?: unknown;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
  "working-directory"?: string;
};
type Workflow = { jobs: Record<string, { steps: Step[] }> };

/** The sentences of pilot.md's stop rule, with Markdown emphasis and line breaks removed. */
function stopRule(): string[] {
  const lines = readFileSync(PILOT, "utf8").split("\n");
  const start = lines.findIndex((l) => /^## The budget's stop rule/.test(l));
  expect(start, "pilot.md has the stop rule").toBeGreaterThanOrEqual(0);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^## /.test(l));
  const text = (end < 0 ? rest : rest.slice(0, end))
    .join("\n")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ");
  return text.split(/(?<=[.!?])\s+(?=[A-Z`(])/).filter((s) => s.trim() !== "");
}

describe("S-064 AC2 (strict): which figure is the budget", () => {
  it("makes the records the cross-check, never the usage report", () => {
    const cross = stopRule().filter((s) => /cross-check/i.test(s));
    expect(cross.length).toBeGreaterThan(0);
    for (const s of cross) {
      expect(s).not.toMatch(/usage report/i);
      expect(s).toMatch(/records|review\.by_role|results\.jsonl|manifest/);
    }
  });

  it("names the usage report, with no condition, wherever it says what the budget is", () => {
    const named = stopRule().filter((s) => /\bbudget is\b|\bis the budget\b/i.test(s));
    expect(named.length).toBeGreaterThan(0);
    for (const s of named) {
      expect(s).toMatch(/usage report/i);
      expect(s).not.toMatch(/\b(only when|only if|unless|if no|when no|except)\b/i);
    }
  });
});

// ---------------------------------------------------------------------------------------------

let SCRATCH = "";
let STUBS = "";

const SPL_STUB = `#!/bin/sh
[ "$1" = bench ] || exit 2
case "$2" in
  score)
    for a in "$@"; do [ "$a" = --rework ] && exit 0; done
    exit 1 ;;
  validate) exit 1 ;;
esac
exit 0
`;

const DOCKER_STUB = `#!/bin/sh
exit 0
`;

/** The replica's runs/ files beyond the manifest that score and validate read again. */
const RUNS_PARTS = [
  "runs/S-001/manifest.json",
  "runs/S-001/result.json",
  "runs/S-001/transcripts/proj/session.jsonl",
  "runs/S-001/review-1/result.json",
  "runs/S-001/rework-1/result.json",
];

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

/** Runs the steps of `jobName` after `spl bench run`, with a scoring that fails; the artifact. */
function tailWithFailedScoring(jobName: string): { artifact: string; entries: Set<string> } {
  const job = (parse(readFileSync(WORKFLOW, "utf8")) as Workflow).jobs[jobName];
  const root = mkdtempSync(join(SCRATCH, "tail-"));
  const ws = join(root, "ws");
  const temp = join(root, "temp");
  const put = (p: string, text: string) => {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  };
  put(
    join(ws, "benchmark-repo", "sprints", "one", "benchmark.yaml"),
    "schema_version: 1\nid: one\nstories:\n  - id: S-001\n    file: stories/S-001.md\n",
  );
  mkdirSync(join(ws, "sprintloop"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(ws, "sprintloop", "node_modules"));
  const dir = join(temp, "spl-replica");
  put(join(dir, "prepare.json"), '{"image_digest":"sha256:0123"}\n');
  put(join(dir, "harness.git", "config"), "[core]\n");
  put(join(dir, "deps", "lib.txt"), "deps\n");
  put(join(dir, "workspace", "src", "a.js"), "workspace file\n");
  put(join(dir, "records", ".sprint", "ledger.jsonl"), "{}\n");
  for (const p of RUNS_PARTS) put(join(dir, p), "{}\n");
  put(join(temp, "spl-artifact", "runner.json"), "{}\n");

  const start = job.steps.findIndex((s) => /\bspl bench run\b/.test(s.run ?? ""));
  expect(start).toBeGreaterThanOrEqual(0);
  const extraEnv: Record<string, string> = {};
  let ok = true;
  let artifact = "";
  for (const step of job.steps.slice(start + 1)) {
    const cond = step.if === undefined ? "" : String(step.if);
    if (cond !== "" && !/always\(\)/.test(cond))
      throw new Error(`if this test cannot run: ${cond}`);
    if (cond === "" && !ok) continue;
    if (step.uses) {
      if (step.uses.startsWith("actions/upload-artifact@"))
        artifact = String(step.with?.path ?? "").replace(/\$\{\{\s*runner\.temp\s*\}\}/g, temp);
      continue;
    }
    const stepEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(step.env ?? {})) {
      if (/\$\{\{/.test(String(v))) throw new Error(`env this test cannot fill: ${k}`);
      stepEnv[k] = String(v);
    }
    const script = join(root, "step.sh");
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
        SPL_BENCHMARK: "sprints/one",
        SPL_CONDITION: "full",
        SPL_REPLICA: "1",
        SPL_BENCH_MODEL: "model-a-1",
        SPL_BENCH_REVIEW_ROUNDS: "2",
        SPL_IMAGE: "sprintloop-bench:run",
        ...extraEnv,
        ...stepEnv,
      },
    });
    try {
      if (r.pid) process.kill(-r.pid, "SIGKILL");
    } catch {
      // the group has ended
    }
    for (const line of readFileSync(githubEnv, "utf8").split("\n")) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
      if (m) extraEnv[m[1]] = m[2];
    }
    if (r.status !== 0) ok = false;
  }
  expect(ok, "the scoring fails").toBe(false);
  expect(artifact, "the job uploads an artifact").not.toBe("");
  const entries = new Set<string>();
  for (const f of listFiles(artifact)) {
    entries.add(f);
    if (!f.endsWith(".tar")) continue;
    const t = spawnSync("tar", ["-tf", join(artifact, f)], { encoding: "utf8" });
    expect(t.status, t.stderr).toBe(0);
    for (const name of t.stdout.split("\n").filter(Boolean))
      entries.add(name.replace(/^\.\//, "").replace(/\/$/, ""));
  }
  return { artifact, entries };
}

beforeAll(() => {
  SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "spl-s064-strict-")));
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

describe("S-064 AC4 and AC5 (strict): the kept replica holds the whole of runs/", () => {
  it.each(["sprint", "live-check"])(
    "in %s, a failed scoring leaves every file of runs/ in the artifact",
    (job) => {
      const { entries } = tailWithFailedScoring(job);
      const prefixes = [...entries]
        .filter((e) => e.endsWith(RUNS_PARTS[0]))
        .map((e) => e.slice(0, -RUNS_PARTS[0].length));
      const whole = prefixes.filter((x) => RUNS_PARTS.every((p) => entries.has(x + p)));
      expect(whole.length, [...entries].join(", ")).toBeGreaterThan(0);
    },
  );
});
