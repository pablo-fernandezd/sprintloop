// Reviewer-written acceptance test for S-047 (ADR 0008), round 5, second-model review. FAILS at
// head 46b7b7a: commit it only together with the fix (the strict-check reader must not drop a
// `((` command). Locked oracle: do not edit while S-047 is in progress.
//
// - AC6: `(( #))` is arithmetic in bash, where `#` starts no comment, but the reader takes `#` for
//   one and skips the rest of the line; a command after it is then hidden from the strict check
//   (`python3 -c` writing a protected file, or a story's status changed by `sed`). PreToolUse
//   must still deny both.
//
// Same fixture as S-047.oracle-by-git-state.test.ts; no network.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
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
  const dir = tempDir("spl-s047r5r-");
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

describe("S-047 AC6 (strict): `((` with a `#` does not hide the command after it", () => {
  const write = `python3 -c "open('${A}','w')"`;
  const flip = "sed -i 's/^status: in_progress/status: verified/' .sprint/stories/S-471.md";
  it("denies a write to a protected file and a status change that follow `(( #))`", () => {
    const dir = project();
    for (const lead of ["(( #));", "(( # ))|", "((#))\n"]) {
      for (const command of [write, flip]) {
        expect(pre(dir, `${lead} ${command}`), `${lead} ${command}`).toBe(2);
      }
    }
  });
});
