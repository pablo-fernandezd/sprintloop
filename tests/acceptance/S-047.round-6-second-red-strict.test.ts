// Reviewer-written acceptance test for S-047 (ADR 0008), round 6, second-model review. Locked
// oracle: do not edit while S-047 is in progress.
//
// - AC1: the restore command the message gives for a locked file must restore it, "quoted for the
//   shell where needed". For a name with a backslash and a control character the printed glob
//   held `[\]`, which git reads as an escaped `]` (an unclosed bracket), so the command failed
//   with "did not match any file(s)" and the hook kept blocking. The printed command is also
//   allowed by PreToolUse (AC6).
//
// Same fixture as S-047.oracle-by-git-state.test.ts; no network.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const NODE_DIR = dirname(process.execPath);
const PATH_DIRS = [NODE_DIR, "/usr/bin", "/bin"];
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
  const dir = tempDir("spl-s047r6s-");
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

function post(cwd: string, gitDir?: string) {
  const input = { cwd, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} };
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd,
    input: JSON.stringify({ session_id: "s", ...input, tool_response: {} }),
    encoding: "utf8",
    env: { PATH: [...(gitDir ? [gitDir] : []), ...PATH_DIRS].join(delimiter), HOME: tempDir("h-") },
    timeout: 60_000,
  });
  return { code: r.status, stderr: r.stderr ?? "" };
}

/** PreToolUse through the CLI: 2 denies, 0 allows. */
function pre(dir: string, command: string, cwd = dir) {
  const input = { cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } };
  const r = spawnSync(process.execPath, [CLI, "hook", "pre-tool-use"], {
    input: JSON.stringify({ session_id: "s", ...input }),
    encoding: "utf8",
    env: { PATH: PATH_DIRS.join(delimiter), HOME: tempDir("h-"), CLAUDE_PROJECT_DIR: dir },
    timeout: 60_000,
  });
  return r.status;
}

describe("S-047 AC1 and AC6 (strict): the printed commands work for names with a backslash and a control character", () => {
  it("allows each printed command, and running them makes the files equal to HEAD", () => {
    const dir = project();
    const tracked = ["bs\\\u0001.txt", "bs\\n\u0001.txt", "a\\\u001b[x].txt", "[\\]\u007f.txt"];
    for (const name of tracked) writeFileSync(join(dir, "specs/accept", name), "orig\n");
    git(dir, ["add", "-A", "--", "specs/accept"]);
    git(dir, ["commit", "-q", "-m", "chore: names with a backslash"]);
    for (const name of tracked) writeFileSync(join(dir, "specs/accept", name), "weak\n");
    writeFileSync(join(dir, "specs/accept", "new\\\u0001.txt"), "new\n");
    const first = post(dir);
    expect(first.code).toBe(2);
    const commands = first.stderr
      .split("\n")
      .filter((l) => l.startsWith("  git "))
      .map((l) => l.trim());
    expect(commands.length).toBeGreaterThanOrEqual(5);
    for (const command of commands) {
      expect(pre(dir, command), command).toBe(0);
      const r = spawnSync("sh", ["-c", command], {
        cwd: dir,
        encoding: "utf8",
        env: { ...GIT_ENV, PATH: PATH_DIRS.join(delimiter) },
      });
      expect(r.status, `${command}: ${r.stderr}`).toBe(0);
    }
    expect(post(dir)).toEqual({ code: 0, stderr: "" });
  });
});
