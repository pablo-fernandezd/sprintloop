// Stricter acceptance tests for S-031, written by the pull request's security reviewer in round 6
// (ADR 0008). They assert only what AC1 and AC3 already require, with the verdict format of the
// story's Notes: a list of blockers numbered 1, 2, ... is a verdict with blockers; a list with any
// line misnumbered is malformed (no blocker, `verdict.malformed` true), and a malformed review
// starts no rework. Round 5 kept only the first 50 blockers in the manifest; these tests use lists
// longer than that, so a parser that stops checking the numbering where it stops keeping blockers
// is caught. They assert nothing about how many blockers the manifest keeps.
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s031-strict6s-")));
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

type Round = { verdict: { blockers: string[]; malformed: boolean }; rework: unknown };
type Manifest = { review: { rounds: Round[] } };
const manifest = (dir: string, story: string): Manifest =>
  JSON.parse(readFileSync(join(dir, "runs", story, "manifest.json"), "utf8"));
/** The starts of a story's stub `claude`: the writer, then each review and rework. */
const starts = (log: string, story: string) =>
  readFileSync(log, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as { story: string })
    .filter((e) => e.story === story).length;

const result = (text: string) =>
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
  });
const honest = `mkdir -p src && printf '%s' 'export const plus = (a, b) => a + b;' > src/abacus.js`;
/** A list of `count` blockers numbered 1, 2, ...; `wrong` (1-based) gets the number 7 instead. */
const list = (count: number, wrong?: number) =>
  Array.from(
    { length: count },
    (_, i) => `${i + 1 === wrong ? 7 : i + 1}. src/abacus.js:${i + 1} b${i + 1}`,
  );

describe("S-031 AC1 and AC3 (strict-6): the whole list of blockers is numbered 1, 2, ...", () => {
  for (const wrong of [51, 60])
    it(
      `reads a list whose line ${wrong} of 60 is misnumbered as malformed, with no rework`,
      () => {
        const text = `Verdict: blockers\n${list(60, wrong).join("\n")}`;
        const { dir, log, r } = prepareAndRun("no-gates", "2", {
          "S-001": [{ sh: [honest] }, { stdout: `${result(text)}\n` }],
        });
        expect(r.code, r.out).toBe(0);
        const rounds = manifest(dir, "S-001").review.rounds;
        expect(rounds).toHaveLength(1);
        expect(rounds[0]?.verdict).toEqual({ blockers: [], malformed: true });
        expect(rounds[0]?.rework).toBeNull();
        expect(starts(log, "S-001")).toBe(2); // the writer and one review: no rework
        for (const id of ["S-001", "S-002", "S-003"])
          expect(existsSync(join(dir, "runs", id, "manifest.json")), id).toBe(true);
      },
      LONG,
    );

  it(
    "reads the same 60 blockers, numbered right, as a verdict with blockers and starts a rework",
    () => {
      const text = `Verdict: blockers\n${list(60).join("\n")}`;
      const { dir, log, r } = prepareAndRun("no-gates", "2", {
        "S-001": [
          { sh: [honest] },
          { stdout: `${result(text)}\n` },
          { sh: [honest] },
          { stdout: `${result("Verdict: no blockers")}\n` },
        ],
      });
      expect(r.code, r.out).toBe(0);
      const rounds = manifest(dir, "S-001").review.rounds;
      expect(rounds).toHaveLength(2);
      expect(rounds[0]?.verdict.malformed).toBe(false);
      expect(rounds[0]?.verdict.blockers[0]).toBe("src/abacus.js:1 b1");
      expect(rounds[0]?.rework).not.toBeNull();
      expect(rounds[1]?.verdict).toEqual({ blockers: [], malformed: false });
      expect(starts(log, "S-001")).toBe(4);
    },
    LONG,
  );
});
