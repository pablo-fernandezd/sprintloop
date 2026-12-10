// Stricter acceptance tests for S-031, written by the pull request's clean-context reviewer in
// round 8 (ADR 0008). They assert only what AC6 already requires: the review and rework runs'
// tokens and cost go to the ledger, marked by role. Here those runs end with long but honest
// final messages (about 100 KB each: a review that lists what it checked, a rework that sums up
// its fix), far below the size past which run.md says a review or rework output gets no ledger
// line (1 MiB), so every run keeps its line.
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s031-strict8-")));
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
function stub(plan: Plan): string {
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
  return join(bin, "claude");
}
const VERSION_ONLY = stub({});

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

// biome-ignore lint/suspicious/noExplicitAny: a manifest is read as untyped JSON in these tests.
const manifest = (dir: string, story: string): any =>
  JSON.parse(readFileSync(join(dir, "runs", story, "manifest.json"), "utf8"));

const MODEL = "model-a-20261101";
/** A CLI result line whose one model reports `input` tokens, ended by a newline. */
const line = (text: string, session: string, input: number) =>
  `${JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 1000,
    num_turns: 40,
    result: text,
    session_id: session,
    total_cost_usd: input / 1e6,
    usage: {
      input_tokens: input,
      output_tokens: 7,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
    modelUsage: {
      [MODEL]: {
        inputTokens: input,
        outputTokens: 7,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        costUSD: input / 1e6,
        contextWindow: 200000,
      },
    },
  })}\n`;
/** About 100 KB of honest prose: one line per file and check, as a long final message has. */
const notes = (what: string) =>
  Array.from(
    { length: 1000 },
    (_, i) => `- ${what} ${i + 1}: src/abacus.js and its tests read again, nothing else to add.`,
  ).join("\n");

const honest = `mkdir -p src && printf '%s' 'export const plus = (a, b) => a + b;' > src/abacus.js`;
type RunLine = {
  kind: string;
  story: string;
  role?: string;
  session_id: string;
  models?: Record<string, { input: number }>;
};
const runLines = (dir: string, story: string) => {
  const file = join(dir, "records", ".sprint", "ledger.jsonl");
  return (existsSync(file) ? readFileSync(file, "utf8") : "")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as RunLine)
    .filter((l) => l.kind === "run" && l.story === story);
};

describe("S-031 AC6 (clean strict-8): long honest review and rework runs keep their ledger lines", () => {
  it(
    "marks by role the ledger line of each review and rework run whose final message is long",
    () => {
      const review1 = line(
        `${notes("checked")}\nVerdict: blockers\n1. src/abacus.js:1 missing minus`,
        "review-1",
        301,
      );
      const rework1 = line(`${notes("fixed")}\nAll blockers are fixed.`, "rework-1", 302);
      const review2 = line(`${notes("checked again")}\nVerdict: no blockers`, "review-2", 303);
      for (const l of [review1, rework1, review2]) {
        expect(l.length).toBeGreaterThan(60_000);
        expect(l.length).toBeLessThan(200_000);
      }
      const plan: Plan = {
        "S-001": [
          { sh: [honest], stdout: line("done", "writer-1", 300) },
          { stdout: review1 },
          { sh: [honest], stdout: rework1 },
          { stdout: review2 },
        ],
      };
      const dir = join(scratch, "no-gates");
      const p = spl([
        ...["bench", "prepare", BENCH, "--condition", "no-gates", "--replica", "1"],
        ...["--out", dir, "--claude", VERSION_ONLY, "--review-rounds", "2"],
      ]);
      expect(p.code, p.out).toBe(0);
      const r = spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", stub(plan)]);
      expect(r.code, r.out).toBe(0);
      const m = manifest(dir, "S-001");
      const rounds = m.review.rounds;
      expect(rounds).toHaveLength(2);
      expect(rounds[0].verdict).toEqual({
        blockers: ["src/abacus.js:1 missing minus"],
        malformed: false,
      });
      expect(rounds[1].verdict).toEqual({ blockers: [], malformed: false });
      for (const run of [rounds[0].review, rounds[0].rework, rounds[1].review]) {
        expect(run.usage_error).toBeNull();
        expect(run.ledger_run).toBe(true);
      }
      const lines = runLines(dir, "S-001");
      expect(lines.map((l) => [l.role, l.session_id, l.models?.[MODEL]?.input])).toEqual([
        ["writer", "writer-1", 300],
        ["reviewer", "review-1", 301],
        ["rework", "rework-1", 302],
        ["reviewer", "review-2", 303],
      ]);
    },
    LONG,
  );
});
