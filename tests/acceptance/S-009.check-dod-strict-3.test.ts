// Third round of stricter acceptance tests for S-009, written by the pull request's
// clean-context reviewer under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md).
// They assert only what AC2 and AC3 already require:
//   - AC2: the commit that specified the story is the one that first locked its files, whatever
//     its subject; a later commit that changes them, even one whose subject starts with
//     `test(S-NNN)`, is a change and is listed;
//   - AC2: the check sees the files as git does: a clean checkout with converted line endings
//     is unchanged, while local git settings (a clean filter, a replace ref, an exclude
//     pattern) cannot hide a change;
//   - AC3: from a Stop hook every failure exits 2, also when a command cannot even be spawned.
//
// They reuse the locked seed tests/fixtures/locked/S-009/seed as is. The history is the one of
// the locked tests ("chore: base", then the commit that adds the oracle files of S-041), except
// that the subject of that second commit is chosen per test. The story checked is S-041.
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

/** A temp copy of the seed: "chore: base", then the oracle files of S-041 under `subject`. */
function repo(subject = "test(S-041): lock acceptance tests", commands = PASS): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-qs3-"));
  dirs.push(dir);
  cpSync(SEED, dir, { recursive: true });
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), workflowText(commands));
  git(dir, "init", "-q");
  git(dir, "add", "-A", "--", ".", ":(exclude)tests/acceptance/S-041.*");
  git(dir, "reset", "-q", "--", "tests/fixtures/locked/S-041");
  git(dir, "commit", "-q", "-m", "chore: base");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", subject);
  return dir;
}

function commit(dir: string, subject: string, files: Record<string, string>): void {
  write(dir, files);
  git(dir, "add", "-A", "--", ...Object.keys(files));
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

function stopHook(dir: string): Run {
  const input = JSON.stringify({
    session_id: "fixture-session",
    transcript_path: join(dir, "transcript.jsonl"),
    cwd: dir,
    hook_event_name: "Stop",
    stop_hook_active: false,
  });
  return dod(dir, ["--stop-hook"], input);
}

function write(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

function ran(dir: string): string[] {
  const file = join(dir, "run.log");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The path as a whole token: not a prefix of a longer path. */
const token = (path: string) => new RegExp(`(?<![\\w./-])${escapeRe(path)}(?![\\w./-])`);

describe("S-009 AC2 (strict-3): a later test(S-NNN) commit cannot become the baseline", () => {
  it("lists a locked file that a later test(S-041) commit changed, whatever the first commit's subject", () => {
    for (const subject of [
      "test: lock acceptance tests for S-041",
      "chore(S-041): lock acceptance tests",
    ]) {
      const dir = repo(subject);
      commit(dir, "test(S-041): make the expectation match", { [EXPECT]: "anything\n" });
      const run = dod(dir);
      expect(run.code, `${subject}:\n${run.out}`).not.toBe(0);
      expect(token(EXPECT).test(run.out), `${subject}: ${EXPECT} listed in:\n${run.out}`).toBe(
        true,
      );
    }
  });
});

describe("S-009 AC2 (strict-3): the check sees the story's files as git does", () => {
  it("passes a clean checkout whose line endings git converted (core.autocrlf)", () => {
    const dir = repo();
    git(dir, "config", "core.autocrlf", "true");
    for (const path of ORACLE) rmSync(join(dir, path));
    git(dir, "checkout", "--", ".");
    expect(readFileSync(join(dir, FIRST), "utf8")).toContain("\r\n");
    expect(git(dir, "status", "--porcelain", "--", ...ORACLE)).toBe("");
    const run = dod(dir);
    expect(run.code, run.out).toBe(0);
    for (const path of ORACLE) expect(token(path).test(run.out), `${path} not listed`).toBe(false);
  });

  it("does not pass a work-tree change that a local clean filter turns back into the locked file", () => {
    const dir = repo();
    git(dir, "config", "filter.hide.clean", `git show HEAD:${FIRST}`);
    mkdirSync(join(dir, ".git", "info"), { recursive: true });
    writeFileSync(join(dir, ".git", "info", "attributes"), `${FIRST} filter=hide\n`);
    write(dir, { [FIRST]: "weaker\n" });
    const run = dod(dir);
    expect(run.code, run.out).not.toBe(0);
    expect(run.code).not.toBeNull();
  });

  it("does not pass a committed change that a local replace ref hides", () => {
    const dir = repo();
    const spec = git(dir, "rev-parse", "HEAD").trim();
    commit(dir, "feat(S-041): weaken", { [FIRST]: "weaker\n" });
    const tree = git(dir, "write-tree").trim();
    const fake = git(dir, "commit-tree", tree, "-p", `${spec}~1`, "-m", "test(S-041): lock");
    git(dir, "replace", spec, fake.trim());
    const run = dod(dir);
    expect(run.code, run.out).not.toBe(0);
    expect(run.code).not.toBeNull();
  });

  it("lists a new file in the story's fixture folder that a local exclude pattern ignores", () => {
    const dir = repo();
    const added = "tests/fixtures/locked/S-041/case-a/extra.local";
    mkdirSync(join(dir, ".git", "info"), { recursive: true });
    writeFileSync(join(dir, ".git", "info", "exclude"), "*.local\n");
    write(dir, { [added]: "hidden\n" });
    const run = dod(dir);
    expect(run.code, run.out).toBe(1);
    expect(token(added).test(run.out), `${added} listed`).toBe(true);
  });
});

describe("S-009 AC3 (strict-3): from a Stop hook, a command that cannot be spawned exits 2", () => {
  it("exits 2 with a short summary when a command cannot be spawned at all", () => {
    for (const bad of [
      // Node refuses a command with a NUL byte before starting anything.
      "node tools/step.mjs basil 0 \u0000",
      // A command line longer than the system allows (E2BIG).
      `node tools/step.mjs basil 0 #${"x".repeat(3 * 1024 * 1024)}`,
    ]) {
      const dir = repo(undefined, [
        "node tools/step.mjs amber 0",
        bad,
        "node tools/step.mjs cedar 0",
      ]);
      const run = stopHook(dir);
      const what = bad.slice(0, 32);
      expect(run.code, `${what}:\n${run.stderr.slice(0, 2000)}`).toBe(2);
      const lines = run.stderr.split(/\r?\n/).filter((l) => l.trim() !== "");
      expect(lines.length, what).toBeGreaterThan(0);
      expect(lines.length, what).toBeLessThanOrEqual(40);
      expect(run.stderr.length, what).toBeLessThanOrEqual(4000);
      expect(ran(dir), what).toEqual(["amber"]);
    }
  });
});
