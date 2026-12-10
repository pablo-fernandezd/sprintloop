// Reviewer-written acceptance tests for S-047 (ADR 0008), round 6 clean-context review: round 5's
// fixes to the printed commands that no locked or strict test kills when a mutant undoes them.
// Locked oracle: do not edit while S-047 is in progress.
//
// - AC1, AC6: with a protected pattern that covers root-level files, the command printed for a
//   name that starts with `~` must be allowed by PreToolUse and restore the file. Printed as
//   `'~t.golden'`, the strict check reads the operand as `~user` and denies it.
// - AC1: the command printed for a name that holds a control character next to `[`, `*` or `?`
//   (an ANSI colour code) must restore it. Without the brackets, `[31m` is a git bracket
//   expression and the pathspec matches nothing.
// - AC1: the command printed for a name that is not valid UTF-8 must restore it. One invalid byte
//   is read as U+FFFD (three bytes), so a `?` per byte of it matches nothing.
//
// Same fixture as S-047.oracle-by-git-state.test.ts; Linux file names; no network.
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
const NODE_DIR = dirname(process.execPath);
const PATH_DIRS = [NODE_DIR, "/usr/bin", "/bin"];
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

function git(dir: string, args: string[]): void {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** The fixture in a new folder (S-471 and S-473 in progress), with `extra` protected patterns and
 * the `files` (name bytes under the project, then content) committed. */
function project(extra: string[], files: [Buffer, string][]): string {
  const dir = tempDir("spl-s047r6-");
  cpSync(FIXTURE, dir, { recursive: true });
  const workflow = join(dir, ".sprint/workflow.yaml");
  const lines = extra.map((p) => `    - "${p}"\n`).join("");
  const text = readFileSync(workflow, "utf8");
  writeFileSync(
    workflow,
    text.replace('    - "data/golden/**"\n', `    - "data/golden/**"\n${lines}`),
  );
  for (const [name, content] of files) writeFileSync(at(dir, name), content);
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "test(S-471): lock acceptance tests"]);
  return dir;
}

/** A file name as bytes, below the project folder. */
const at = (dir: string, name: Buffer): Buffer => Buffer.concat([Buffer.from(`${dir}/`), name]);
const bytes = (...parts: (string | number[])[]): Buffer =>
  Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : Buffer.from(p))));

/** PostToolUse with `cwd` as the input's folder; the process itself runs in a new home folder. */
function post(cwd: string) {
  const home = tempDir("h-");
  const input = { cwd, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} };
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd: home,
    input: JSON.stringify({ session_id: "s", ...input, tool_response: {} }),
    encoding: "utf8",
    env: { PATH: PATH_DIRS.join(delimiter), HOME: home },
    timeout: 60_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
const SILENT = { code: 0, stdout: "", stderr: "" };

function pre(cwd: string, command: string): "allow" | "deny" {
  const input = { cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } };
  const r = spawnSync(process.execPath, [PRE_HOOK], {
    cwd,
    input: JSON.stringify({ session_id: "s", ...input }),
    encoding: "utf8",
    env: { PATH: PATH_DIRS.join(delimiter), HOME: tempDir("h-") },
  });
  const out = (r.stdout ?? "").trim() === "" ? {} : JSON.parse(r.stdout);
  return out.hookSpecificOutput?.permissionDecision === "deny" ? "deny" : "allow";
}

/** Sends each printed command through PreToolUse, then runs it with sh from the project root. */
function follow(dir: string, message: string): void {
  const lines = message
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^git (restore|clean) /.test(l));
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(pre(dir, line), line).toBe("allow");
    const run = spawnSync("sh", ["-c", line], {
      cwd: dir,
      env: { ...GIT_ENV, PATH: "/usr/bin:/bin" },
    });
    expect(run.status, line).toBe(0);
  }
}

/** Changes the tracked files, adds the new ones, then follows the hook's message to HEAD again. */
function restoresAll(dir: string, tracked: Buffer[], added: Buffer[]): void {
  for (const name of tracked) writeFileSync(at(dir, name), "weakened\n");
  for (const name of added) writeFileSync(at(dir, name), "new\n");
  const r = post(dir);
  expect(r.code).toBe(2);
  follow(dir, r.stderr);
  for (const name of tracked) expect(readFileSync(at(dir, name), "utf8")).toBe("original\n");
  for (const name of added) expect(existsSync(at(dir, name)), name.toString()).toBe(false);
  expect(post(dir)).toEqual(SILENT);
}

describe("S-047 AC1, AC6 (strict): the printed commands for root-level names starting with ~", () => {
  it("are allowed by PreToolUse and restore the files", () => {
    const tracked = [bytes("~t.golden"), bytes("~+x.golden")];
    const dir = project(
      ["*.golden"],
      tracked.map((n) => [n, "original\n"]),
    );
    restoresAll(dir, tracked, [bytes("~n.golden"), bytes("~.golden")]);
  });
});

describe("S-047 AC1 (strict): the printed commands for control characters beside [, * or ?", () => {
  it("restore an ANSI colour name and remove a new one with git glob characters", () => {
    const tracked = [bytes("specs/accept/a", [0x1b], "[31mb.txt")];
    const dir = project(
      [],
      tracked.map((n) => [n, "original\n"]),
    );
    restoresAll(dir, tracked, [bytes("specs/accept/q?", [0x01], "[x]*.txt")]);
  });
});

describe("S-047 AC1 (strict): the printed commands for names that are not valid UTF-8", () => {
  it("restore a changed file and remove new ones whose names hold invalid bytes", () => {
    const tracked = [bytes("specs/accept/bad", [0xff], "name.txt")];
    const dir = project(
      [],
      tracked.map((n) => [n, "original\n"]),
    );
    const added = [
      bytes("specs/accept/new", [0xe9], ".txt"),
      bytes("specs/accept/t", [0xe2, 0x82], ".txt"),
    ];
    restoresAll(dir, tracked, added);
  });
});
