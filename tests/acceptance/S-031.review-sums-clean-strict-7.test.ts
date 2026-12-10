// Stricter acceptance tests for S-031, written by the pull request's clean-context reviewer in
// round 7 (ADR 0008). They assert only what AC3 and AC6 already require:
// - the writer, review and rework runs of the largest real sessions (hundreds of millions of
//   tokens, hundreds of dollars) get their tokens and cost summed by role in the manifest (AC6:
//   their tokens and cost go to the story's manifest, and the cost by role is carried on);
// - review and rework result lines whose usage is too large to add up still leave every story its
//   manifest, with every round's verdict and runs, and the runs' ledger lines marked by role (AC3:
//   the manifest records every round's verdict and runs; AC6). Code the reviewer or the writer
//   runs can replace the CLI's one result line (docs/bench/run.md, Known limits).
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s031-strict7-")));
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
appendFileSync(LOG, JSON.stringify({ story, n }) + "\\n");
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
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-4000) };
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
const MODELS = ["model-one-of-a-long-real-name-20261101", "model-two-20261101", "model-three"];
type Use = { input: number; output: number; cache_creation: number; cache_read: number };
/** A CLI result line whose models report the given tokens and cost, ended by a newline. */
const line = (text: string, session: string, models: Array<Use & { cost: number }>) =>
  `${JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 1000,
    num_turns: 1,
    result: text,
    session_id: session,
    total_cost_usd: 0.5,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
    modelUsage: Object.fromEntries(
      models.map((m, i) => [
        MODELS[i],
        {
          inputTokens: m.input,
          outputTokens: m.output,
          cacheCreationInputTokens: m.cache_creation,
          cacheReadInputTokens: m.cache_read,
          costUSD: m.cost,
          contextWindow: 200000,
        },
      ]),
    ),
  })}\n`;
/** Run k's model i (1 to 3): a long session's tokens; run k sums to 300,600,000 k tokens. */
const big = (k: number, i: number) => ({
  input: 1_000_000 * k * i,
  output: 100_000 * k * i,
  cache_creation: 4_000_000 * k * i,
  cache_read: 45_000_000 * k * i,
  cost: 90.125 * k * i,
});
const bigRun = (text: string, session: string, k: number) =>
  line(
    text,
    session,
    [1, 2, 3].map((i) => big(k, i)),
  );
/** The sums over the three models of runs ks. */
const bigSum = (...ks: number[]) => {
  const k = ks.reduce((a, b) => a + b, 0) * 6;
  return {
    input: 1_000_000 * k,
    output: 100_000 * k,
    cache_creation: 4_000_000 * k,
    cache_read: 45_000_000 * k,
    total: 50_100_000 * k,
  };
};
const forgedRun = (text: string, input: number, cost: number) =>
  line(text, "forged", [{ input, output: 0, cache_creation: 0, cache_read: 0, cost }]);

const BLOCKERS = "Verdict: blockers\n1. src/abacus.js:1 missing minus";
const NONE = "Verdict: no blockers";
const honest = `mkdir -p src && printf '%s' 'export const plus = (a, b) => a + b;' > src/abacus.js`;
type RunLine = { kind: string; story: string; role?: string; session_id: string };
const runLines = (dir: string, story: string) => {
  const file = join(dir, "records", ".sprint", "ledger.jsonl");
  return (existsSync(file) ? readFileSync(file, "utf8") : "")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as RunLine)
    .filter((l) => l.kind === "run" && l.story === story);
};
/** A role's sums, where given, are numbers a manifest and a result line can hold. */
const safeSums = (role: { tokens: Record<string, number> | null; cost_usd: number | null }) => {
  for (const v of Object.values(role.tokens ?? {})) expect(Number.isSafeInteger(v)).toBe(true);
  if (role.cost_usd !== null) expect(Number.isFinite(role.cost_usd)).toBe(true);
};

describe("S-031 AC6 (clean strict-7): the cost by role of the largest real runs", () => {
  it(
    "sums the tokens and cost of long writer, review and rework sessions by role",
    () => {
      const { dir, r } = prepareAndRun("no-gates", "2", {
        "S-001": [
          { sh: [honest], stdout: bigRun("done", "w1", 1) },
          { stdout: bigRun(BLOCKERS, "v1", 2) },
          { sh: [honest], stdout: bigRun("fixed", "k1", 3) },
          { stdout: bigRun(NONE, "v2", 4) },
        ],
      });
      expect(r.code, r.out).toBe(0);
      const m = manifest(dir, "S-001");
      expect(m.review.rounds).toHaveLength(2);
      expect(m.review.rounds[1].review.tokens).toEqual(bigSum(4));
      const by = m.review.by_role;
      expect(by.writer.runs).toBe(1);
      expect(by.reviewer.runs).toBe(2);
      expect(by.rework.runs).toBe(1);
      expect(by.writer.tokens).toEqual(bigSum(1));
      expect(by.reviewer.tokens).toEqual(bigSum(2, 4));
      expect(by.rework.tokens).toEqual(bigSum(3));
      expect(by.writer.cost_usd).toBeCloseTo(540.75, 6);
      expect(by.reviewer.cost_usd).toBeCloseTo(540.75 * 6, 6);
      expect(by.rework.cost_usd).toBeCloseTo(540.75 * 3, 6);
    },
    LONG,
  );
});

describe("S-031 AC3 and AC6 (clean strict-7): forged usage leaves every round recorded", () => {
  it(
    "records every round, run and ledger line when the runs' usage is too large to add up",
    () => {
      const plan: Plan = {
        "S-001": [
          { sh: [honest], stdout: `${JSON.stringify({ type: "result", result: "done" })}\n` },
          // The reviews' tokens, and the reworks' cost, add up past what a number holds exactly.
          { stdout: forgedRun(BLOCKERS, 2 ** 52, 0.5) },
          { sh: [honest], stdout: forgedRun("fixed", 1, 1e308) },
          { stdout: forgedRun(BLOCKERS, 2 ** 52, 0.5) },
          { stdout: forgedRun("fixed", 1, 1e308) },
          { stdout: forgedRun(NONE, 1, 0.5) },
        ],
      };
      const { dir, r } = prepareAndRun("no-gates", "3", plan);
      expect(r.code, r.out).toBe(0);
      for (const story of STORIES) {
        expect(existsSync(join(dir, "runs", story, "manifest.json")), story).toBe(true);
      }
      const m = manifest(dir, "S-001");
      const rounds = m.review.rounds;
      expect(rounds).toHaveLength(3);
      expect(rounds.map((x: { verdict: unknown }) => x.verdict)).toEqual([
        { blockers: ["src/abacus.js:1 missing minus"], malformed: false },
        { blockers: ["src/abacus.js:1 missing minus"], malformed: false },
        { blockers: [], malformed: false },
      ]);
      expect(rounds[2].rework).toBeNull();
      // Each run's own tokens and cost, as its result line gave them.
      expect(rounds[0].review.tokens.input).toBe(2 ** 52);
      expect(rounds[0].rework.cost_usd).toBe(1e308);
      expect(rounds[1].review.tokens.input).toBe(2 ** 52);
      expect(rounds[1].rework.cost_usd).toBe(1e308);
      expect(rounds[2].review.tokens.input).toBe(1);
      const by = m.review.by_role;
      expect([by.writer.runs, by.reviewer.runs, by.rework.runs]).toEqual([1, 3, 2]);
      for (const role of [by.writer, by.reviewer, by.rework]) safeSums(role);
      const roles = runLines(dir, "S-001").map((l) => l.role);
      expect(roles.filter((role) => role !== "writer")).toEqual([
        "reviewer",
        "rework",
        "reviewer",
        "rework",
        "reviewer",
      ]);
    },
    LONG,
  );
});
