// Stricter acceptance tests for S-031, written by the pull request's clean-context reviewer in
// review round 2 (ADR 0008). They assert only what AC1, AC3 and the story's refined Notes already
// require:
// - whatever the writer leaves in the workspace (a long run of backticks, a NUL byte), the review
//   run starts, and its prompt holds the story, the diff (cut and said) and, under `full`, each
//   Definition of Done command with its exit status (AC1, "The prompt");
// - a review run that exits other than 0 is malformed, even when it printed a verdict, so it
//   starts no rework (AC1, AC3, "The verdict format").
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
/** Linux's limit on one argument, MAX_ARG_STRLEN. */
const ARGUMENT = 128 * 1024;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s031-strict-2-")));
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
  code?: number;
}
type Plan = Record<string, Step[]>;
interface Start {
  story: string;
  n: number;
  argv: string[];
}

let stubs = 0;
/** A stub claude: the n-th start of a story runs the plan's shell steps, prints, then exits. */
function stub(plan: Plan): { log: string; path: string } {
  const bin = join(scratch, "stubs", String(stubs++));
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "starts.jsonl");
  writeFileSync(
    join(bin, "claude"),
    `#!${process.execPath}
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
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
process.stdout.write(step.stdout ?? JSON.stringify({ type: "result", result: "stub done" }));
process.exitCode = step.code ?? 0;
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  return { log, path: join(bin, "claude") };
}
const VERSION_ONLY = stub({}).path;

const starts = (log: string): Start[] =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Start)
    : [];
const isReviewer = (s: Start) => s.argv.includes("--agent");

const result = (text: string) =>
  JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text });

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

const NO_BLOCKERS = result("Verdict: no blockers");

describe("S-031 AC1 (strict): any workspace gets its review run, with the story and the diff", () => {
  it(
    "starts the review, with the Definition of Done output, after backticks or a NUL byte",
    () => {
      const { dir, log, r } = prepareAndRun("full", "1", {
        // A run of backticks makes every fence of the diff longer than the run.
        "S-001": [
          { sh: ["head -c 70000 /dev/zero | tr '\\0' '`' > ticks.txt"] },
          { stdout: NO_BLOCKERS },
        ],
        // A NUL byte after git's first 8000 bytes: the file is diffed as text either way.
        "S-002": [
          { sh: ["{ head -c 9000 /dev/zero | tr '\\0' a; printf '\\0b\\n'; } > nul.txt"] },
          { stdout: NO_BLOCKERS },
        ],
        "S-003": [{}, { stdout: NO_BLOCKERS }],
      });
      expect(r.code, r.out).toBe(0);
      for (const [story, file] of [
        ["S-001", "ticks.txt"],
        ["S-002", "nul.txt"],
      ] as const) {
        const review = starts(log).filter((s) => s.story === story && isReviewer(s));
        expect(review, story).toHaveLength(1);
        const prompt = (review[0] as Start).argv.at(-1) as string;
        expect(Buffer.byteLength(prompt), story).toBeLessThan(ARGUMENT);
        const text = readFileSync(join(BENCH, "stories", `${story}.md`), "utf8").replace(
          /^status: backlog/m,
          "status: in_progress",
        );
        expect(prompt, story).toContain(text.trimEnd());
        expect(prompt, story).toContain(`diff --git a/${file} b/${file}`);
        // Under full the Definition of Done's output is part of the prompt, after the diff.
        const commands = prompt.match(/^\$ node --test .*$/gm) ?? [];
        expect(commands, story).toHaveLength(2);
        expect(commands[0], story).toContain(`given/${story}/`);
        expect(commands[1], story).toContain('"test/**/*.test.js"');
        expect(prompt.match(/^\((exit \d+|killed at the time limit)\)$/gm), story).toHaveLength(2);
        const m = manifest(dir, story);
        expect(m.review.rounds[0].review.exit_code, story).toBe(0);
        expect(m.review.rounds[0].verdict, story).toEqual({ blockers: [], malformed: false });
      }
      // The backticks do not all fit: the cut says so.
      const first = starts(log).find((s) => s.story === "S-001" && isReviewer(s)) as Start;
      expect(first.argv.at(-1)).toMatch(/\[\d+ bytes cut\]/);
      expect(existsSync(join(dir, "runs", "S-003", "manifest.json"))).toBe(true);
    },
    LONG,
  );
});

describe("S-031 AC1 and AC3 (strict): a review run that exits other than 0 has no verdict", () => {
  it(
    "flags the verdict as malformed, with no blocker and no rework",
    () => {
      const { dir, log, r } = prepareAndRun("no-gates", "2", {
        "S-001": [{}, { stdout: result("Verdict: blockers\n1. src/abacus.js:1 wrong"), code: 1 }],
      });
      expect(r.code, r.out).toBe(0);
      const m = manifest(dir, "S-001");
      expect(m.review.rounds).toHaveLength(1);
      expect(m.review.rounds[0].review.exit_code).toBe(1);
      expect(m.review.rounds[0].verdict).toEqual({ blockers: [], malformed: true });
      expect(m.review.rounds[0].rework).toBeNull();
      expect(starts(log).filter((s) => s.story === "S-001")).toHaveLength(2);
    },
    LONG,
  );
});
