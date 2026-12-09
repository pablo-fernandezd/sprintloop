// Stricter acceptance tests for S-031, written by the pull request's clean-context reviewer
// (ADR 0008). They assert only what AC1 and AC4 and the story's refined Notes already require:
// - the verdict is the last non-empty lines of the result, case ignored, code fence lines
//   skipped (an earlier `Verdict:` line, as the plugin's own report format has, does not count);
// - a review run that timed out is malformed, even if it printed a verdict before the kill;
// - what the Definition of Done commands change after the writer's run is reverted and recorded.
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s031-strict-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  spawnSync("rm", ["-rf", "--", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
for (const d of [TMP, HOME]) mkdirSync(d);

interface Step {
  /** Printed on standard output before the shell steps. */
  first?: string;
  sh?: string[];
  stdout?: string;
}
type Plan = Record<string, Step[]>;
interface Start {
  story: string;
  n: number;
  argv: string[];
}

let stubs = 0;
/** A stub claude: the n-th start of a story runs the plan's shell steps, then prints its stdout. */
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
if (step.first !== undefined) process.stdout.write(step.first);
for (const sh of step.sh ?? []) spawnSync("/bin/sh", ["-c", sh], { stdio: "ignore" });
process.stdout.write(step.stdout ?? JSON.stringify({ type: "result", result: "stub done" }));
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
function prepareAndRun(condition: string, rounds: string, plan: Plan, extra: string[] = []) {
  const s = stub(plan);
  const dir = join(scratch, `${condition}-${outs++}`);
  const p = spl([
    ...["bench", "prepare", BENCH, "--condition", condition, "--replica", "1"],
    ...["--out", dir, "--claude", VERSION_ONLY, "--review-rounds", rounds],
  ]);
  expect(p.code, p.out).toBe(0);
  const r = spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", s.path, ...extra]);
  return { dir, log: s.log, r };
}

// biome-ignore lint/suspicious/noExplicitAny: a manifest is read as untyped JSON in these tests.
const manifest = (dir: string, story: string): any =>
  JSON.parse(readFileSync(join(dir, "runs", story, "manifest.json"), "utf8"));

function treeOf(dir: string, rev: string): string[] {
  const r = spawnSync(
    "git",
    ["--git-dir", join(dir, "harness.git"), "ls-tree", "-r", "--name-only", "--full-tree", rev],
    { encoding: "utf8", env: { ...process.env, ...GIT_ENV, HOME } },
  );
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.split("\n").filter((l) => l !== "");
}

const MINUS = "export const plus = (a, b) => a + b;\nexport const minus = (a, b) => a - b;\n";
const honest: Step = { sh: [`mkdir -p src && printf '%s' '${MINUS}' > src/abacus.js`] };

describe("S-031 AC1 (strict): the verdict is the last lines of the result", () => {
  it(
    "ignores an earlier Verdict line, ignores case and skips code fence lines",
    () => {
      // The plugin's own report has a `Verdict:` line; the benchmark's verdict ends the reply.
      const report = [
        "Story: S-001",
        "Verdict: changes requested",
        "Blocking:",
        "- src/abacus.js:2 minus is wrong",
        "",
        "Verdict: blockers",
        "1. src/abacus.js:2 minus is wrong",
      ].join("\n");
      const { dir, log, r } = prepareAndRun("no-gates", "2", {
        "S-001": [
          { ...honest },
          { stdout: result(report) },
          { stdout: result("fixed") },
          { stdout: result("Looks right now.\n\n```text\nVERDICT: NO BLOCKERS\n```\n") },
        ],
      });
      expect(r.code, r.out).toBe(0);
      const order = starts(log)
        .filter((s) => s.story === "S-001")
        .map((s) => (isReviewer(s) ? "R" : "W"));
      expect(order).toEqual(["W", "R", "W", "R"]);
      const m = manifest(dir, "S-001");
      expect(m.review.rounds.map((x: { verdict: unknown }) => x.verdict)).toEqual([
        { blockers: ["src/abacus.js:2 minus is wrong"], malformed: false },
        { blockers: [], malformed: false },
      ]);
      expect(m.review.rounds[0].rework).not.toBeNull();
      expect(m.review.rounds[1].rework).toBeNull();
    },
    LONG,
  );

  it(
    "flags a review run that timed out as malformed, even when it printed a verdict first",
    () => {
      // The review prints a full run result with blockers on its standard output, then hangs.
      const printed = result("Verdict: blockers\n1. src/abacus.js:2 late");
      const { dir, log, r } = prepareAndRun(
        "no-gates",
        "2",
        {
          "S-001": [{ ...honest }, { first: printed, sh: ["sleep 30"], stdout: "" }],
        },
        ["--timeout", "4"],
      );
      expect(r.code, r.out).toBe(0);
      const m = manifest(dir, "S-001");
      expect(m.review.rounds).toHaveLength(1);
      expect(m.review.rounds[0].review.timed_out).toBe(true);
      expect(m.review.rounds[0].verdict).toEqual({ blockers: [], malformed: true });
      expect(m.review.rounds[0].rework).toBeNull();
      // No rework run started: a malformed review creates no rework.
      expect(starts(log).filter((s) => s.story === "S-001")).toHaveLength(2);
    },
    LONG,
  );
});

describe("S-031 AC4 (strict): the workspace is as the writer left it after the review", () => {
  it(
    "reverts and records what the Definition of Done commands wrote in the workspace",
    () => {
      // The writer's module writes a file in the workspace when a test imports it: only the
      // Definition of Done commands import it, after the writer's run.
      const module = [
        'import { writeFileSync } from "node:fs";',
        'writeFileSync(new URL("../dod-side-effect.txt", import.meta.url), "x");',
        MINUS,
      ].join("\n");
      const { dir, r } = prepareAndRun("full", "1", {
        "S-001": [
          { sh: [`mkdir -p src && printf '%s' '${module}' > src/abacus.js`] },
          { stdout: result("Verdict: no blockers") },
        ],
      });
      expect(r.code, r.out).toBe(0);
      const m = manifest(dir, "S-001");
      expect(m.review.rounds).toHaveLength(1);
      expect(
        m.review.rounds[0].definition_of_done.map((d: { exit_code: number }) => d.exit_code),
      ).toEqual([0, 0]);
      expect(m.review.rounds[0].reverted).toContainEqual({
        path: "dod-side-effect.txt",
        change: "added",
      });
      expect(treeOf(dir, m.boundary_commit)).not.toContain("dod-side-effect.txt");
      expect(treeOf(dir, m.boundary_commit)).toContain("src/abacus.js");
    },
    LONG,
  );
});
