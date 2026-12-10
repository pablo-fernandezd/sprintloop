// Stricter acceptance tests for S-031, written by the pull request's security reviewer in round 7
// (ADR 0008). They assert only what AC3 and AC6 already require: the rounds repeat up to the
// number the replica was prepared with, the manifest records every round's verdict and runs, and
// each review and rework run's tokens and cost go to the manifest and to the ledger, marked by
// role. run.md documents that code the reviewer or the writer runs can replace the CLI's one result
// line, so these runs report token counts and costs that each pass S-036's check for one run but
// whose sums over a role's runs are past a safe integer or a finite number. Round 6 found that such
// sums stopped `spl bench run` (exit 1, no manifest for any story). These tests assert nothing
// about what `by_role` holds for such runs, only that every story is still recorded.
// No test calls a model or needs Docker: a stub `claude` prints scripted output.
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
const STORIES = ["S-001", "S-002", "S-003"];

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s031-strict7s-")));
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

type Usage = { tokens: { input: number; total: number } | null; cost_usd: number | null };
type Round = { verdict: { blockers: string[]; malformed: boolean }; review: Usage };
type Manifest = { review: { rounds: (Round & { rework: Usage | null })[] } };
const manifest = (dir: string, story: string): Manifest =>
  JSON.parse(readFileSync(join(dir, "runs", story, "manifest.json"), "utf8"));
/** The roles of a story's run lines in the records ledger, in order. */
const ledgerRoles = (dir: string, story: string) =>
  readFileSync(join(dir, "records", ".sprint", "ledger.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as { kind?: string; story?: string; role?: string })
    .filter((l) => l.kind === "run" && l.story === story)
    .map((l) => l.role);

/** A CLI result line: one model with `input` input tokens and `cost` dollars. */
const result = (text: string, input: number, cost: number) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 100,
    num_turns: 1,
    result: text,
    session_id: "s-1",
    total_cost_usd: 0.01,
    usage: {
      input_tokens: 10,
      output_tokens: 1,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
    modelUsage: {
      "model-a": {
        inputTokens: input,
        outputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        costUSD: cost,
      },
    },
  });
const honest = `mkdir -p src && printf '%s' 'export const plus = (a, b) => a + b;' > src/abacus.js`;
const BLOCKED = "Verdict: blockers\n1. src/abacus.js:1 fix it";
const WRITER = { sh: [honest], stdout: `${result("done", 10, 0.01)}\n` };

/** Every run of every round, and every story, is recorded. */
function expectRecorded(dir: string, rounds: number) {
  for (const id of STORIES)
    expect(existsSync(join(dir, "runs", id, "manifest.json")), id).toBe(true);
  const m = manifest(dir, "S-001");
  expect(m.review.rounds).toHaveLength(rounds);
  for (const [i, round] of m.review.rounds.entries()) {
    expect(round.verdict, `round ${i + 1}`).toEqual({
      blockers: ["src/abacus.js:1 fix it"],
      malformed: false,
    });
    expect(round.rework === null, `round ${i + 1}`).toBe(i === rounds - 1);
  }
  const roles = ledgerRoles(dir, "S-001");
  expect(roles.filter((r) => r === "writer")).toHaveLength(1);
  expect(roles.filter((r) => r === "reviewer")).toHaveLength(rounds);
  expect(roles.filter((r) => r === "rework")).toHaveLength(rounds - 1);
  return m;
}

describe("S-031 AC3 and AC6 (strict-7): runs whose usage sums past a safe number", () => {
  // Each run's tokens or cost is large and the other small, so that each sum is reached alone.
  it(
    "records all 3 rounds of the study when the reviews' costs and the reworks' tokens overflow",
    () => {
      const review = { stdout: `${result(BLOCKED, 10, 1e308)}\n` }; // 3 of them pass the largest double
      const rework = { sh: [honest], stdout: `${result("done", 2 ** 52, 0.01)}\n` }; // 2 pass 2^53 - 1
      const { dir, r } = prepareAndRun("full", "3", {
        "S-001": [WRITER, review, rework, review, rework, review],
      });
      expect(r.code, r.out).toBe(0);
      const m = expectRecorded(dir, 3);
      for (const round of m.review.rounds) expect(round.review.cost_usd).toBe(1e308);
      for (const round of m.review.rounds.slice(0, 2))
        expect(round.rework?.tokens?.input).toBe(2 ** 52);
    },
    LONG,
  );

  it(
    "records all 9 rounds when the reviews' tokens and the reworks' costs overflow",
    () => {
      const [input, cost] = [2 ** 50 - 1, 2.5e307]; // 9 inputs pass 2^53 - 1, 8 costs the largest double
      const review = { stdout: `${result(BLOCKED, input, 0.01)}\n` };
      const rework = { sh: [honest], stdout: `${result("done", 10, cost)}\n` };
      const steps: Step[] = [WRITER];
      for (let i = 1; i <= 9; i++) steps.push(review, ...(i < 9 ? [rework] : []));
      const { dir, r } = prepareAndRun("no-gates", "9", { "S-001": steps });
      expect(r.code, r.out).toBe(0);
      const m = expectRecorded(dir, 9);
      for (const round of m.review.rounds) expect(round.review.tokens?.input).toBe(input);
      for (const round of m.review.rounds.slice(0, 8)) expect(round.rework?.cost_usd).toBe(cost);
    },
    LONG,
  );
});
