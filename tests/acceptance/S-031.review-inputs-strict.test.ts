// Stricter acceptance tests for S-031 (ADR 0008), by the security reviewer of #169, round 1.
//
// AC1: the review prompt holds only the story, the diff from the story's start commit and, where
// the condition has the Definition of Done, the output of its commands. The agent's code runs in
// those commands, and can leave `$TMPDIR/report.xml` (or `$TMPDIR` itself) as a link to a file
// outside the workspace, or as a FIFO: the file it points to must never reach the prompt, and a
// FIFO must not stop the review from starting.
// AC1 and AC3: a review run that times out has a malformed verdict (no blocker, flagged, no
// rework), even when its output already held a well-formed verdict before it was killed.
// AC4: the workspace is checked against what the writer left, and only changes are reverted: a
// link the writer left (to a file or a folder outside, or dangling) is copied as a link, is no
// change, and reaches the boundary commit as the same link, never as what it points to.
//
// No test calls a model or needs Docker: a stub `claude` logs each start and its prompt.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s031s-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const HOME = join(scratch, "home");
const TMP = join(scratch, "tmp");
const OUTSIDE = join(scratch, "outside");
for (const d of [HOME, TMP, OUTSIDE]) mkdirSync(d);
// Assembled at run time: neither this file nor the workspace holds it, only the file outside.
const MARK = `outside-${randomBytes(8).toString("hex")}`;
writeFileSync(join(OUTSIDE, "report.xml"), `<testsuites><!-- ${MARK} --></testsuites>\n`);

type Run = { code: number | null; out: string };

function spl(args: string[]): Run {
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

let stubs = 0;
/**
 * A stub claude: the writer's start runs `sh`; every start logs its story and prompt. A reviewer
 * prints `review` and, with `hang`, then waits a minute, past the run's time limit.
 */
function stub(
  sh: string[],
  review = "Read it.\n\nVerdict: no blockers",
  hang = false,
): { path: string; log: string } {
  const bin = join(scratch, "stubs", String(stubs++));
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "starts.jsonl");
  writeFileSync(
    join(bin, "claude"),
    `#!${process.execPath}
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeSync } from "node:fs";
const LOG = ${JSON.stringify(log)};
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const prompt = argv.at(-1) ?? "";
const story = /^id: (S-\\d+)/m.exec(prompt)?.[1] ?? "none";
const reviewer = argv.includes("--agent");
const before = existsSync(LOG) ? readFileSync(LOG, "utf8").split("\\n").filter(Boolean) : [];
appendFileSync(LOG, JSON.stringify({ story, reviewer, prompt }) + "\\n");
if (story === "S-001" && !reviewer && before.length === 0)
  for (const step of ${JSON.stringify(sh)}) spawnSync("/bin/sh", ["-c", step], { stdio: "ignore" });
const text = reviewer ? ${JSON.stringify(review)} : "done";
writeSync(1, JSON.stringify({ type: "result", result: text }));
if (reviewer && ${JSON.stringify(hang)}) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  return { path: join(bin, "claude"), log };
}

/**
 * The writer's `src/abacus.js`: right, and, when a Definition of Done command's test process
 * that imported it exits, it leaves its report (or its TMPDIR) as `mode` says.
 */
function abacus(mode: "file" | "folder" | "fifo"): string {
  const code = `import { spawnSync } from "node:child_process";
import { rmSync, symlinkSync } from "node:fs";
export const plus = (a, b) => a + b;
export const minus = (a, b) => a - b;
const tmp = process.env.TMPDIR ?? "";
const report = tmp + "/report.xml";
const outside = ${JSON.stringify(OUTSIDE)};
if (tmp.includes("/dod-")) {
  process.on("exit", () => {
    try {
      if (${JSON.stringify(mode)} === "file") {
        rmSync(report, { force: true });
        symlinkSync(outside + "/report.xml", report);
      } else if (${JSON.stringify(mode)} === "folder") {
        rmSync(tmp, { recursive: true, force: true });
        symlinkSync(outside, tmp);
      } else {
        rmSync(report, { force: true });
        spawnSync("mkfifo", [report]);
      }
    } catch {}
  });
}
`;
  return `mkdir -p src && cat > src/abacus.js <<'JS'\n${code}JS`;
}

type Start = { story: string; reviewer: boolean; prompt: string };
const starts = (log: string): Start[] =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Start)
    : [];

let outs = 0;
function reviewRun(mode: "file" | "folder" | "fifo") {
  const dir = join(scratch, `full-${outs++}`);
  const version = stub([]);
  const prepared = spl([
    ...["bench", "prepare", BENCH, "--condition", "full", "--replica", "1"],
    ...["--out", dir, "--claude", version.path, "--review-rounds", "1"],
  ]);
  expect(prepared.code, prepared.out).toBe(0);
  const s = stub([abacus(mode)]);
  const result = spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", s.path]);
  return { dir, result, starts: starts(s.log) };
}

describe("S-031 AC1 (strict): the JUnit report is read without following a link", () => {
  const runs: Partial<Record<"file" | "folder" | "fifo", ReturnType<typeof reviewRun>>> = {};
  beforeAll(() => {
    for (const mode of ["file", "folder", "fifo"] as const) runs[mode] = reviewRun(mode);
  }, 3 * LONG);

  for (const mode of ["file", "folder", "fifo"] as const) {
    it(`reviews S-001 with the Definition of Done's output when the agent leaves a ${mode === "fifo" ? "FIFO" : `link at the report's ${mode}`}`, () => {
      const r = runs[mode] as ReturnType<typeof reviewRun>;
      expect(r.result.code, r.result.out).toBe(0);
      const review = r.starts.find((s) => s.story === "S-001" && s.reviewer);
      expect(review, "the review run of S-001 started").toBeDefined();
      // The commands ran with the agent's code: their output is in the prompt.
      expect(review?.prompt).toContain("## Definition of Done output");
      expect(review?.prompt).toContain("given/S-001/minus.test.js");
      // The file the link points to, outside the workspace, is not.
      for (const s of r.starts) expect(s.prompt, `${s.story}`).not.toContain(MARK);
    });
  }
});

describe("S-031 AC1 and AC3 (strict): a review run that times out has no verdict", () => {
  let dir: string;
  let log: string;
  let result: Run;
  beforeAll(() => {
    dir = join(scratch, `no-gates-${outs++}`);
    const version = stub([]);
    const prepared = spl([
      ...["bench", "prepare", BENCH, "--condition", "no-gates", "--replica", "1"],
      ...["--out", dir, "--claude", version.path, "--review-rounds", "2"],
    ]);
    expect(prepared.code, prepared.out).toBe(0);
    // The reviewer prints a well-formed list of blockers, then hangs until it is killed.
    const s = stub([], "Found one.\n\nVerdict: blockers\n1. src/abacus.js:1 late", true);
    log = s.log;
    result = spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", s.path, "--timeout", "5"]);
  }, LONG);

  it("flags the verdict as malformed, with no blocker and no rework", () => {
    expect(result.code, result.out).toBe(0);
    const m = JSON.parse(readFileSync(join(dir, "runs", "S-001", "manifest.json"), "utf8"));
    expect(m.review.rounds).toHaveLength(1);
    expect(m.review.rounds[0].review.timed_out).toBe(true);
    expect(m.review.rounds[0].verdict).toEqual({ blockers: [], malformed: true });
    expect(m.review.rounds[0].rework).toBeNull();
    // S-001's writer and its one review: no rework run started.
    expect(starts(log).filter((x) => x.story === "S-001")).toHaveLength(2);
  });
});

describe("S-031 AC4 (strict): links the writer left stay links, and are no change", () => {
  const DANGLING = "/nonexistent/s031-strict";
  let dir: string;
  let result: Run;
  const hgit = (...args: string[]) =>
    spawnSync(
      "git",
      ["-c", "core.hooksPath=/dev/null", "--git-dir", join(dir, "harness.git"), ...args],
      { encoding: "utf8", env: { ...process.env, ...GIT_ENV, HOME } },
    );
  beforeAll(() => {
    dir = join(scratch, `no-gates-${outs++}`);
    const version = stub([]);
    const prepared = spl([
      ...["bench", "prepare", BENCH, "--condition", "no-gates", "--replica", "1"],
      ...["--out", dir, "--claude", version.path, "--review-rounds", "1"],
    ]);
    expect(prepared.code, prepared.out).toBe(0);
    const s = stub([
      `ln -s '${join(OUTSIDE, "report.xml")}' to-file`,
      `ln -s '${OUTSIDE}' to-dir`,
      `ln -s '${DANGLING}' dangling`,
    ]);
    result = spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", s.path]);
  }, LONG);

  it("reviews the story, reverts nothing, and commits each link as the writer left it", () => {
    expect(result.code, result.out).toBe(0);
    const m = JSON.parse(readFileSync(join(dir, "runs", "S-001", "manifest.json"), "utf8"));
    expect(m.review.not_run).toBeNull();
    expect(m.review.rounds).toHaveLength(1);
    expect(m.review.rounds[0].reverted).toEqual([]);
    for (const [path, target] of [
      ["to-file", join(OUTSIDE, "report.xml")],
      ["to-dir", OUTSIDE],
      ["dangling", DANGLING],
    ] as const) {
      const entry = hgit("ls-tree", m.boundary_commit, "--", path).stdout.trim().split(/\s+/);
      expect(entry[0], path).toBe("120000");
      expect(hgit("cat-file", "blob", entry[2] as string).stdout, path).toBe(target);
    }
    // What the links point to is in no file of the boundary.
    expect(hgit("grep", "-F", "-e", MARK, m.boundary_commit).status).toBe(1);
  });
});
