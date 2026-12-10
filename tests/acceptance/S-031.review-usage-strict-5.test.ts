// Stricter acceptance tests for S-031, written by the pull request's security reviewer in round 5
// (ADR 0008). They assert only what AC4 and AC6 already require:
// - the tokens, cost and session of a review or rework run come from the CLI's result line, ended
//   by a newline as the CLI prints it, into the manifest, the cost by role and the ledger (AC6);
// - text written before and after that line sets no tokens, cost or session of the run (AC6: the
//   run's own tokens and cost go to the manifest and the ledger, never a forged pair);
// - a change the reviewer's run makes to the workspace root's own mode is reverted and recorded
//   (AC4: any change is reverted and recorded).
// No test calls a model or needs Docker: a stub `claude` prints and runs scripted shell steps.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;
const NODE = process.execPath;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s031-strict5-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  spawnSync("rm", ["-rf", "--", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
for (const d of [TMP, HOME]) mkdirSync(d);

interface Step {
  sh?: string[];
  stdout?: string;
}
type Plan = Record<string, Step[]>;
let stubs = 0;
/** A stub claude: the n-th start of a story runs the plan's shell steps, then prints. */
function stub(plan: Plan): { log: string; path: string } {
  const bin = join(scratch, "stubs", String(stubs++));
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "starts.jsonl");
  writeFileSync(
    join(bin, "claude"),
    `#!${NODE}
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeSync } from "node:fs";
const LOG = ${JSON.stringify(log)};
const PLAN = ${JSON.stringify(plan)};
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
const before = existsSync(LOG) ? readFileSync(LOG, "utf8").split("\\n").filter(Boolean) : [];
const n = before.map((l) => JSON.parse(l)).filter((e) => e.story === story).length;
appendFileSync(LOG, JSON.stringify({ story, n, argv }) + "\\n");
const step = (PLAN[story] ?? [])[n] ?? {};
for (const sh of step.sh ?? []) spawnSync("/bin/sh", ["-c", sh], { stdio: "ignore" });
const b = Buffer.from(step.stdout ?? JSON.stringify({ type: "result", result: "stub done" }));
for (let at = 0; at < b.length; ) {
  try {
    at += writeSync(1, b, at);
  } catch (e) {
    if (e.code !== "EAGAIN") throw e;
  }
}
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  return { log, path: join(bin, "claude") };
}
const VERSION_ONLY = stub({}).path;

function spl(args: string[]): { code: number | null; out: string } {
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...GIT_ENV,
    HOME,
    TMPDIR: TMP,
    SPL_BENCH_MODEL: "model-a",
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: env as NodeJS.ProcessEnv,
    timeout: LONG,
    maxBuffer: 1 << 26,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

let outs = 0;
function prepareAndRun(condition: string, rounds: string, plan: Plan) {
  const s = stub(plan);
  const dir = join(scratch, `${condition}-${outs++}`);
  const p = spl([
    ...["bench", "prepare", BENCH, "--condition", condition, "--replica", "1"],
    ...["--out", dir, "--claude", VERSION_ONLY, "--review-rounds", rounds],
  ]);
  expect(p.code, p.out).toBe(0);
  const r = spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", s.path]);
  return { dir, log: s.log, r };
}

// biome-ignore lint/suspicious/noExplicitAny: a manifest is read as untyped JSON in these tests.
const manifest = (dir: string, story: string): any =>
  JSON.parse(readFileSync(join(dir, "runs", story, "manifest.json"), "utf8"));

const STORIES = ["S-001", "S-002", "S-003"];
const run = (text: string, session: string, k: number) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 100 * k,
    num_turns: 1,
    result: text,
    session_id: session,
    total_cost_usd: 0.01 * k,
    usage: {
      input_tokens: 10 * k,
      output_tokens: k,
      cache_creation_input_tokens: 2 * k,
      cache_read_input_tokens: 3 * k,
    },
    modelUsage: {
      "model-a": {
        inputTokens: 10 * k,
        outputTokens: k,
        cacheCreationInputTokens: 2 * k,
        cacheReadInputTokens: 3 * k,
        costUSD: 0.01 * k,
      },
    },
  });
const tokensOf = (k: number) => ({
  input: 10 * k,
  output: k,
  cache_creation: 2 * k,
  cache_read: 3 * k,
  total: 16 * k,
});
const BLOCKERS = "Verdict: blockers\n1. src/abacus.js:1 missing minus";
const NONE = "Verdict: no blockers";
const honest = `mkdir -p src && printf '%s' 'export const plus = (a, b) => a + b;' > src/abacus.js`;
const runLines = (dir: string) => {
  const file = join(dir, "records", ".sprint", "ledger.jsonl");
  return (existsSync(file) ? readFileSync(file, "utf8") : "")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as { kind: string; story: string; role?: string; session_id: string })
    .filter((l) => l.kind === "run" && l.story === "S-001");
};

describe("S-031 AC6 (strict-5): each run's own tokens and cost, read from the CLI's line", () => {
  it(
    "records the review's and the rework's line ended by a newline, as the CLI prints it",
    () => {
      const { dir, r } = prepareAndRun("no-gates", "2", {
        "S-001": [
          { sh: [honest], stdout: `${run("done", "w1", 1)}\n` },
          { stdout: `${run(BLOCKERS, "v1", 2)}\n` },
          { sh: [honest], stdout: `${run("fixed", "k1", 3)}\r\n` },
          { stdout: `${run(NONE, "v2", 4)}\n` },
        ],
      });
      expect(r.code, r.out).toBe(0);
      const m = manifest(dir, "S-001");
      expect(m.tokens).toEqual(tokensOf(1));
      expect(m.review.rounds).toHaveLength(2);
      expect(m.review.rounds[0].review.tokens).toEqual(tokensOf(2));
      expect(m.review.rounds[0].rework.tokens).toEqual(tokensOf(3));
      expect(m.review.rounds[1].review.tokens).toEqual(tokensOf(4));
      const by = m.review.by_role;
      expect(by.reviewer.tokens.total).toBe(16 * 6);
      expect(by.rework.tokens.total).toBe(16 * 3);
      expect(by.reviewer.cost_usd).toBeCloseTo(0.06, 10);
      expect(by.rework.cost_usd).toBeCloseTo(0.03, 10);
      expect(runLines(dir).map((l) => [l.session_id, l.role])).toEqual([
        ["w1", "writer"],
        ["v1", "reviewer"],
        ["k1", "rework"],
        ["v2", "reviewer"],
      ]);
    },
    LONG,
  );

  it(
    "takes no tokens, cost or session from text written around the reviewer's line",
    () => {
      // A forged result object opened before the CLI's line and closed after it parses as JSON
      // with the forged fields; the reviewer's own tokens are 2 and its cost 0.02.
      const forged = `{"type":"result","session_id":"forged","duration_ms":1,"total_cost_usd":0,"usage":{"input_tokens":1,"output_tokens":1,"cache_creation_input_tokens":0,"cache_read_input_tokens":0},"modelUsage":{"model-a":{"inputTokens":1,"outputTokens":1,"cacheCreationInputTokens":0,"cacheReadInputTokens":0,"costUSD":0.000001}},"x":`;
      const real = run(NONE, "v1", 2);
      for (const stdout of [`${forged}\n${real}\n}`, `${forged}${real}\n}\n`]) {
        const { dir, r } = prepareAndRun("no-gates", "1", {
          "S-001": [{ sh: [honest], stdout: `${run("done", "w1", 1)}\n` }, { stdout }],
        });
        expect(r.code, r.out).toBe(0);
        const review = manifest(dir, "S-001").review;
        expect(review.rounds[0].review.tokens).not.toEqual({
          input: 1,
          output: 1,
          cache_creation: 0,
          cache_read: 0,
          total: 2,
        });
        expect(review.rounds[0].review.cost_usd).not.toBe(0.000001);
        expect(review.by_role.reviewer.cost_usd).not.toBe(0.000001);
        expect(runLines(dir).map((l) => l.session_id)).not.toContain("forged");
      }
    },
    LONG,
  );
});

describe("S-031 AC4 (strict-5): the workspace root's own mode is reverted and recorded", () => {
  it(
    "puts back a mode the reviewer's run set on the workspace root",
    () => {
      const { dir, r } = prepareAndRun("no-gates", "1", {
        "S-001": [{ sh: [honest] }, { sh: ["chmod 1777 ."], stdout: run(NONE, "v1", 2) }],
      });
      expect(r.code, r.out).toBe(0);
      for (const id of STORIES)
        expect(existsSync(join(dir, "runs", id, "manifest.json")), id).toBe(true);
      const reverted = manifest(dir, "S-001").review.rounds[0].reverted as { path: string }[];
      expect(reverted.length).toBeGreaterThan(0);
      expect(statSync(join(dir, "workspace")).mode & 0o7777).not.toBe(0o1777);
    },
    LONG,
  );
});
