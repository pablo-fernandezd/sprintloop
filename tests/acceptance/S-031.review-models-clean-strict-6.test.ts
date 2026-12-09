// Stricter acceptance tests for S-031, written by the pull request's clean-context reviewer in
// round 6 (ADR 0008). They assert only what AC6 and AC1 already require:
// - a review or rework run whose result reports several models, with names as long as a real
//   model's, gets each model's tokens and cost in the manifest, the cost by role and the ledger
//   (AC6: their tokens and cost go to the story's manifest and to the ledger, marked by role);
// - a list of blockers misnumbered after its 50th line is malformed and makes no rework (AC1: the
//   verdict comes in a fixed format; the story's Notes: a misnumbered list is malformed, and a
//   malformed review creates no rework).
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s031-strict6-")));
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

/** Model names as long as real ones: a dated name, a long-context variant, a resource path. */
const MODELS = [
  "model-a-2026-01-01",
  "model-b-with-a-long-context-window-2026-02-01[1m]",
  "projects/bench/locations/region-1/models/model-c-2026-03-01",
];
/** A result line as the CLI prints it, with each model's usage (and the fields it adds). */
const run = (text: string, session: string, k: number) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 100 * k,
    num_turns: 1,
    result: text,
    session_id: session,
    total_cost_usd: 0.06 * k,
    usage: {
      input_tokens: 10 * k,
      output_tokens: k,
      cache_creation_input_tokens: 2 * k,
      cache_read_input_tokens: 3 * k,
    },
    modelUsage: Object.fromEntries(
      MODELS.map((name, i) => [
        name,
        {
          inputTokens: 10 * k * (i + 1),
          outputTokens: k * (i + 1),
          cacheCreationInputTokens: 2 * k * (i + 1),
          cacheReadInputTokens: 3 * k * (i + 1),
          webSearchRequests: 0,
          costUSD: 0.01 * k * (i + 1),
          contextWindow: 200000,
        },
      ]),
    ),
  });
/** One model's tokens in `run(…, k)`, and the sums over the three models (1 + 2 + 3 = 6). */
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
type RunLine = {
  kind: string;
  story: string;
  role?: string;
  session_id: string;
  models?: Record<string, { total: number }>;
};
const runLines = (dir: string) => {
  const file = join(dir, "records", ".sprint", "ledger.jsonl");
  return (existsSync(file) ? readFileSync(file, "utf8") : "")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as RunLine)
    .filter((l) => l.kind === "run" && l.story === "S-001");
};

describe("S-031 AC6 (clean strict-6): every model a run reports, with real-length names", () => {
  it(
    "records each model's tokens and cost of the writer, review and rework runs",
    () => {
      const { dir, r } = prepareAndRun("no-gates", "2", {
        "S-001": [
          { sh: [honest], stdout: `${run("done", "w1", 1)}\n` },
          { stdout: `${run(BLOCKERS, "v1", 2)}\n` },
          { sh: [honest], stdout: `${run("fixed", "k1", 3)}\n` },
          { stdout: `${run(NONE, "v2", 4)}\n` },
        ],
      });
      expect(r.code, r.out).toBe(0);
      const m = manifest(dir, "S-001");
      expect(m.review.rounds).toHaveLength(2);
      const runs = [
        [m, 1],
        [m.review.rounds[0].review, 2],
        [m.review.rounds[0].rework, 3],
        [m.review.rounds[1].review, 4],
      ] as const;
      for (const [x, k] of runs) {
        expect(x.usage_error, `run ${k}`).toBeNull();
        expect(Object.keys(x.models).sort(), `run ${k}`).toEqual([...MODELS].sort());
        MODELS.forEach((name, i) => {
          const one = tokensOf(k * (i + 1));
          expect(x.models[name], `run ${k}, ${name}`).toMatchObject(one);
          expect(x.models[name].cost_usd).toBeCloseTo(0.01 * k * (i + 1), 10);
        });
        expect(x.tokens, `run ${k}`).toEqual(tokensOf(6 * k));
        expect(x.cost_usd).toBeCloseTo(0.06 * k, 10);
      }
      const by = m.review.by_role;
      expect(by.writer.tokens).toEqual(tokensOf(6));
      expect(by.reviewer.tokens).toEqual(tokensOf(6 * 6));
      expect(by.rework.tokens).toEqual(tokensOf(6 * 3));
      expect(by.reviewer.cost_usd).toBeCloseTo(0.36, 10);
      expect(by.rework.cost_usd).toBeCloseTo(0.18, 10);
      const lines = runLines(dir);
      expect(lines.map((l) => [l.session_id, l.role])).toEqual([
        ["w1", "writer"],
        ["v1", "reviewer"],
        ["k1", "rework"],
        ["v2", "reviewer"],
      ]);
      for (const l of lines) expect(Object.keys(l.models ?? {}).sort()).toEqual([...MODELS].sort());
    },
    LONG,
  );
});

describe("S-031 AC1 (clean strict-6): the whole list of blockers is numbered 1, 2, ...", () => {
  it(
    "takes a list misnumbered after its 50th blocker as malformed, with no rework",
    () => {
      const list = Array.from({ length: 51 }, (_, i) => `${i + 1}. src/abacus.js:${i + 1} wrong`);
      const good = `Verdict: blockers\n${list.join("\n")}`;
      list[50] = "52. src/abacus.js:51 wrong";
      const bad = `Verdict: blockers\n${list.join("\n")}`;
      const { dir, r } = prepareAndRun("no-gates", "2", {
        "S-001": [
          { sh: [honest], stdout: `${run("done", "w1", 1)}\n` },
          { stdout: `${run(bad, "v1", 2)}\n` },
        ],
        "S-002": [
          { sh: [honest], stdout: `${run("done", "w2", 1)}\n` },
          { stdout: `${run(good, "v2", 2)}\n` },
          { stdout: `${run("fixed", "k2", 3)}\n` },
          { stdout: `${run(NONE, "v3", 4)}\n` },
        ],
      });
      expect(r.code, r.out).toBe(0);
      const bad1 = manifest(dir, "S-001").review.rounds;
      expect(bad1).toHaveLength(1);
      expect(bad1[0].verdict).toEqual({ blockers: [], malformed: true });
      expect(bad1[0].rework).toBeNull();
      // The same list numbered right is a verdict with blockers, and gets its rework.
      const good2 = manifest(dir, "S-002").review.rounds;
      expect(good2[0].verdict.malformed).toBe(false);
      expect(good2[0].verdict.blockers.length).toBeGreaterThan(0);
      expect(good2[0].rework).not.toBeNull();
    },
    LONG,
  );
});
