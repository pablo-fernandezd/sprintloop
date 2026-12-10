// Reviewer-written acceptance tests for S-047 (ADR 0008), round 6 security review: round 5's
// fixes that the locked tests and the earlier strict files let a mutant undo. Locked oracle: do
// not edit while S-047 is in progress.
//
// - AC1, AC5 and AC6: the commands the hook prints for root-level locked names that start with
//   `~` (which `./` keeps from reading as a home folder) pass the PreToolUse hook and make the
//   files equal to HEAD again.
// - AC1: the commands the hook prints for names that are not valid UTF-8 (one invalid byte, a
//   cut multi-byte sequence, an invalid byte next to a control character) restore or remove
//   exactly those files: changed, deleted and new.
//
// Same fixture as S-047.oracle-by-git-state.test.ts; no network.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const PRE_HOOK = join(ROOT, "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const PATH_DIRS = [dirname(process.execPath), "/usr/bin", "/bin"];
const A = "specs/accept/S-471.a.txt";
const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function git(dir: string, args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** The fixture in a new folder: base, `test(S-471)`, `test(S-473)`; S-471 and S-473 in progress. */
function project(): string {
  const dir = tempDir("spl-s047r6-");
  cpSync(FIXTURE, dir, { recursive: true });
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A", "--", ".", ":(exclude)specs", ":(exclude)data"]);
  git(dir, ["commit", "-q", "-m", "chore: base"]);
  git(dir, ["add", "-A", "--", A, "data/golden/S-471"]);
  git(dir, ["commit", "-q", "-m", "test(S-471): lock acceptance tests"]);
  git(dir, ["add", "-A", "--", "specs/accept/S-473.b.txt", "specs/accept/nested/c.txt"]);
  git(dir, ["commit", "-q", "-m", "test(S-473): lock acceptance tests"]);
  return dir;
}

/** Runs the PostToolUse hook in `dir`. */
function post(dir: string) {
  const input = { cwd: dir, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} };
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd: dir,
    input: JSON.stringify({ session_id: "s", ...input, tool_response: {} }),
    encoding: "utf8",
    env: { PATH: PATH_DIRS.join(delimiter), HOME: tempDir("h-") },
    timeout: 60_000,
  });
  return { code: r.status, stderr: r.stderr ?? "" };
}

function pre(dir: string, command: string) {
  const input = {
    cwd: dir,
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
  };
  const env = { PATH: PATH_DIRS.join(delimiter), HOME: tempDir("h-") };
  const r = spawnSync(process.execPath, [PRE_HOOK], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env,
  });
  const out = (r.stdout ?? "").trim() === "" ? {} : JSON.parse(r.stdout);
  return {
    code: r.status,
    decision: out.hookSpecificOutput?.permissionDecision as string | undefined,
  };
}

const restoreLines = (message: string) =>
  message
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^git (restore|clean) /.test(l));

/** Every printed command passes PreToolUse and runs; afterwards the hook is silent. */
function followPrintedCommands(dir: string, expected: number) {
  const r = post(dir);
  expect(r.code).toBe(2);
  const lines = restoreLines(r.stderr);
  expect(lines).toHaveLength(expected);
  for (const line of lines) {
    expect(pre(dir, line), line).toEqual({ code: 0, decision: undefined });
    const run = spawnSync("sh", ["-c", line], {
      cwd: dir,
      env: { ...GIT_ENV, PATH: "/usr/bin:/bin" },
      encoding: "utf8",
    });
    expect(run.status, `${line}: ${run.stderr}`).toBe(0);
  }
  expect(post(dir)).toEqual({ code: 0, stderr: "" });
}

/** A path made of a text folder and a file name given as raw bytes. */
const raw = (dir: string, folder: string, name: number[]) =>
  Buffer.concat([Buffer.from(join(dir, folder, "/")), Buffer.from(name)]);

describe("S-047 AC1, AC5, AC6 (strict): root-level names that start with ~ get a command that works", () => {
  it("restores a changed root-level ~ name and removes a new one", () => {
    const dir = project();
    const workflow = join(dir, ".sprint/workflow.yaml");
    const yaml = readFileSync(workflow, "utf8");
    writeFileSync(
      workflow,
      yaml.replace('    - "data/golden/**"', '    - "data/golden/**"\n    - "*.golden"'),
    );
    writeFileSync(join(dir, "~t.golden"), "original t\n");
    git(dir, ["add", "-A", "--", ".sprint/workflow.yaml", "./~t.golden"]);
    git(dir, ["commit", "-q", "-m", "test(S-471): root-level golden files"]);
    writeFileSync(join(dir, "~t.golden"), "weakened\n");
    writeFileSync(join(dir, "~root.golden"), "new\n");
    followPrintedCommands(dir, 2);
    expect(readFileSync(join(dir, "~t.golden"), "utf8")).toBe("original t\n");
    expect(existsSync(join(dir, "~root.golden"))).toBe(false);
  });
});

describe("S-047 AC1 (strict): names that are not valid UTF-8 get commands that restore them", () => {
  it("restores changed and deleted names and removes new ones, and nothing else", () => {
    const dir = project();
    // `bad<ff>name.txt`, `cut<e2 82>.txt` (a 3-byte character cut short), `x<ff><01>y.txt`
    const names = [
      [0x62, 0x61, 0x64, 0xff, 0x6e, 0x61, 0x6d, 0x65, 0x2e, 0x74, 0x78, 0x74],
      [0x63, 0x75, 0x74, 0xe2, 0x82, 0x2e, 0x74, 0x78, 0x74],
      [0x78, 0xff, 0x01, 0x79, 0x2e, 0x74, 0x78, 0x74],
    ];
    const changed = names.map((n) => raw(dir, "specs/accept", n));
    const deleted = names.map((n) => raw(dir, "data/golden/S-471", n));
    for (const file of [...changed, ...deleted]) writeFileSync(file, "original\n");
    git(dir, ["add", "-A", "--", "specs/accept", "data/golden"]);
    git(dir, ["commit", "-q", "-m", "test(S-471): odd names"]);
    for (const file of changed) writeFileSync(file, "weakened\n");
    for (const file of deleted) rmSync(file);
    const fresh = names.map((n) => raw(dir, "specs/accept/nested", n));
    for (const file of fresh) writeFileSync(file, "new\n");
    followPrintedCommands(dir, 9);
    for (const file of [...changed, ...deleted])
      expect(readFileSync(file, "utf8")).toBe("original\n");
    for (const file of fresh) expect(existsSync(file)).toBe(false);
    expect(readFileSync(join(dir, A), "utf8")).toBe(readFileSync(join(FIXTURE, A), "utf8"));
    expect(existsSync(join(dir, "specs/accept/nested/c.txt"))).toBe(true);
  });
});
