// Stricter acceptance tests for S-009, written by the pull request's clean-context reviewer
// under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what
// AC1 to AC3 already require, in cases the locked S-009.check-dod.test.ts lets through.
//
// They reuse the locked seed tests/fixtures/locked/S-009/seed as is, with the same history:
//   "chore: base"                         everything except the oracle files of S-041
//   "test(S-041): lock acceptance tests"  the spec commit of S-041
// The story checked is S-041. As in the locked tests, the checks rest on exit codes, on run.log
// and on which paths appear in the output, never on the wording of a message.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SEED = resolve("tests/fixtures/locked/S-009/seed");
const CLI = resolve("dist/cli.js");

const FIRST = "tests/acceptance/S-041.first.txt";
const SECOND = "tests/acceptance/S-041.second.txt";
const INPUT = "tests/fixtures/locked/S-041/case-a/input.txt";
const EXPECT = "tests/fixtures/locked/S-041/case-a/expect.txt";
const ORACLE = [FIRST, SECOND, INPUT, EXPECT];

const PASS = ["node tools/step.mjs amber 0", "node tools/step.mjs basil 0"];

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function workflowText(commands: string[]): string {
  return `${[
    "version: 1",
    "states:",
    "  - id: specified",
    "  - id: in_progress",
    "  - id: verified",
    "transitions:",
    "  - { from: specified, to: in_progress, gates: [] }",
    "  - { from: in_progress, to: verified, gates: [dod_local] }",
    "gates:",
    "  dod_local:",
    "    description: Fixture gate.",
    "    commands:",
    ...commands.map((c) => `      - ${JSON.stringify(c)}`),
    "oracle:",
    "  protected_paths:",
    '    - "tests/acceptance/**"',
    '    - "tests/fixtures/locked/**"',
  ].join("\n")}\n`;
}

/** A temp copy of the seed with the base and spec commits of S-041. */
function repo(commands: string[] = PASS): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-qs-"));
  dirs.push(dir);
  cpSync(SEED, dir, { recursive: true });
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), workflowText(commands));
  git(dir, "init", "-q");
  git(dir, "add", "-A", "--", ".", ":(exclude)tests/acceptance/S-041.*");
  git(dir, "reset", "-q", "--", "tests/fixtures/locked/S-041");
  git(dir, "commit", "-q", "-m", "chore: base");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "test(S-041): lock acceptance tests");
  return dir;
}

function write(dir: string, changes: Record<string, string | null>): void {
  for (const [path, content] of Object.entries(changes)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
}

function commit(dir: string, subject: string, changes: Record<string, string | null>): void {
  write(dir, changes);
  git(dir, "add", "-A", "--", ...Object.keys(changes));
  git(dir, "commit", "-q", "-m", subject);
}

interface Run {
  code: number | null;
  out: string;
  stderr: string;
}

function dod(dir: string, extra: string[] = [], input = ""): Run {
  const r = spawnSync(process.execPath, [CLI, "check", "dod", "S-041", "--dir", dir, ...extra], {
    encoding: "utf8",
    env: GIT_ENV,
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  const mask = (text: string) => text.split(basename(dir)).join("<dir>");
  return { code: r.status, out: mask(`${r.stdout}${r.stderr}`), stderr: mask(r.stderr) };
}

function stopHook(dir: string, extra: string[] = []): Run {
  const input = JSON.stringify({
    session_id: "fixture-session",
    transcript_path: join(dir, "transcript.jsonl"),
    cwd: dir,
    hook_event_name: "Stop",
    stop_hook_active: false,
  });
  return dod(dir, ["--stop-hook", ...extra], input);
}

function ran(dir: string): string[] {
  const file = join(dir, "run.log");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The path as a whole token: not a prefix of a longer path. */
const token = (path: string) => new RegExp(`(?<![\\w./-])${escapeRe(path)}(?![\\w./-])`);

function expectListed(text: string, changed: string[], unchanged: string[]): void {
  for (const path of changed) expect(token(path).test(text), `${path} listed`).toBe(true);
  for (const path of unchanged) expect(token(path).test(text), `${path} not listed`).toBe(false);
}

const others = (...changed: string[]) => ORACLE.filter((p) => !changed.includes(p));

describe("S-009 AC1 (strict): every configured command runs, and only a clean exit passes", () => {
  // Kills a runner that counts a command killed by a signal as passing.
  it("fails when a command is killed by a signal, and runs nothing after it", () => {
    const dir = repo([
      "node tools/step.mjs amber 0",
      "kill -KILL $$",
      "node tools/step.mjs basil 0",
    ]);
    const run = dod(dir);
    expect(run.code).toBe(1);
    expect(ran(dir)).toEqual(["amber"]);
  });

  // Kills a runner that drops a command listed twice.
  it("runs a command listed twice each time, in the declared order", () => {
    const dir = repo([
      "node tools/step.mjs amber 0",
      "node tools/step.mjs basil 0",
      "node tools/step.mjs amber 0",
    ]);
    expect(dod(dir).code).toBe(0);
    expect(ran(dir)).toEqual(["amber", "basil", "amber"]);
  });
});

describe("S-009 AC2 (strict): every change to the story's locked files fails and is listed", () => {
  // Kills a work-tree comparison that skips locked files missing from the work tree.
  it("lists a locked file deleted from the work tree, not staged", () => {
    const dir = repo();
    write(dir, { [FIRST]: null });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run.out, [FIRST], others(FIRST));
  });

  // Kills a history walk that does not count a commit deleting a locked file as a change.
  it("lists a locked file deleted in one commit and restored in a later one", () => {
    const dir = repo();
    const original = readFileSync(join(dir, EXPECT), "utf8");
    commit(dir, "feat(S-041): drop the expectation", { [EXPECT]: null });
    commit(dir, "fix(S-041): restore the expectation", { [EXPECT]: original });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run.out, [EXPECT], others(EXPECT));
  });

  // Kills a scope that skips files placed directly in the story's fixture folder, in history.
  it("lists a file added directly in the story's fixture folder and removed in a later commit", () => {
    const dir = repo();
    const added = "tests/fixtures/locked/S-041/extra.txt";
    commit(dir, "feat(S-041): add a fixture", { [added]: "extra\n" });
    commit(dir, "fix(S-041): remove it again", { [added]: null });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run.out, [added], ORACLE);
  });

  // Kills a history walk that follows only the first parent of merges.
  it("lists a locked file changed and put back on a branch that was merged", () => {
    const dir = repo();
    const original = readFileSync(join(dir, FIRST), "utf8");
    git(dir, "checkout", "-q", "-b", "side");
    commit(dir, "feat(S-041): loosen on a branch", { [FIRST]: "loose\n" });
    commit(dir, "fix(S-041): put it back on the branch", { [FIRST]: original });
    git(dir, "checkout", "-q", "-");
    commit(dir, "feat(S-041): code on the main line", { "src/app.txt": "code\n" });
    git(dir, "merge", "-q", "--no-ff", "--no-edit", "side");
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run.out, [FIRST], others(FIRST));
  });

  // Kills an index comparison that looks only at files the spec commit had.
  it("lists a new oracle file that is staged but no longer in the work tree", () => {
    const dir = repo();
    const added = "tests/acceptance/S-041.staged.txt";
    write(dir, { [added]: "staged\n" });
    git(dir, "add", "--", added);
    write(dir, { [added]: null });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run.out, [added], ORACLE);
  });

  // Kills a scope that matches the story id as a bare prefix (S-041 owning S-0410's files).
  it("ignores the oracle files of a story whose id starts with this one's", () => {
    const dir = repo();
    const longer = [
      "tests/acceptance/S-0410.first.txt",
      "tests/fixtures/locked/S-0410/case-a/x.txt",
    ];
    commit(dir, "test(S-0410): lock acceptance tests", {
      [longer[0] as string]: "other story\n",
      [longer[1] as string]: "other fixture\n",
    });
    write(dir, { [longer[0] as string]: "edited\n", [longer[1] as string]: "edited\n" });
    const run = dod(dir);
    expect(run.code).toBe(0);
    expectListed(run.out, [], [...ORACLE, ...longer]);
  });
});

describe("S-009 AC3 (strict): from a Stop hook every failure exits 2 with what to act on", () => {
  const SHORT_LINES = 40;
  const SHORT_CHARS = 4000;

  function expectShort(run: Run): void {
    const lines = run.stderr.split(/\r?\n/).filter((l) => l.trim() !== "");
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(SHORT_LINES);
    expect(run.stderr.length).toBeLessThanOrEqual(SHORT_CHARS);
  }

  // Kills a summary that keeps only one of two failures, or that spends its length on the
  // file list: the changed files must be listed and the failing command named, both briefly.
  it("lists the changed oracle files and names the failing command when both fail", () => {
    const dir = repo(["node tools/step.mjs amber 0", "node tools/step.mjs hazel 6"]);
    commit(dir, "feat(S-041): weaken", { [SECOND]: "weaker\n" });
    const many: Record<string, string> = {};
    for (let i = 0; i < 30; i++) {
      many[`tests/fixtures/locked/S-041/case-m/f${String(i).padStart(2, "0")}.txt`] = `${i}\n`;
    }
    write(dir, many);
    const run = stopHook(dir);
    expect(run.code).toBe(2);
    expectShort(run);
    expectListed(run.stderr, [SECOND], others(SECOND));
    expect(run.stderr).toContain("node tools/step.mjs hazel 6");
  });

  // Kills a summary whose lines are not cut: a failing command with a very long command line.
  it("stays short when the failing command line itself is very long", () => {
    const dir = repo([`node tools/step.mjs juniper 3 #${"x".repeat(6000)}`]);
    const run = stopHook(dir);
    expect(run.code).toBe(2);
    expectShort(run);
    expect(run.stderr).toContain("node tools/step.mjs juniper 3");
  });

  // Kills a Stop hook run that exits 1 when its own options are invalid.
  it("exits 2 when --timeout is not a positive number", () => {
    const dir = repo();
    for (const timeout of ["0", "soon", "Infinity"]) {
      const run = stopHook(dir, ["--timeout", timeout]);
      expect(run.code, timeout).toBe(2);
      expectShort(run);
    }
    expect(ran(dir)).toEqual([]);
  });
});
