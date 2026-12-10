// Reviewer-written acceptance tests for S-047 (ADR 0008), round 6 security review. HELD: they
// fail at 23ffe2f and pass with the round 6 fixes; commit them only together with those fixes.
// Locked oracle once committed: do not edit while S-047 is in progress.
//
// - AC6: a `python3 -c` write to a locked file, or a `sed -i` of the story status, is denied when
//   a backslash-newline joins `(` and `(` into bash's `((`, where `#` starts no comment.
// - AC1: the commands the hook prints for names with a control character next to a `\` restore
//   or remove those files.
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
  const dir = tempDir("spl-s047r6r-");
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

describe("S-047 AC6 (strict): a line join that makes bash's (( hides no command", () => {
  it("denies a locked-file write or a story-status sed after a (( built from ( + \\ + newline + (", () => {
    const dir = project();
    const write = `python3 -c "open('${A}','w')"`;
    const status = "sed -i 's/^status: in_progress/status: verified/' .sprint/stories/S-471.md";
    for (const command of [
      `(\\\n( #)); ${write}`,
      `(\\\n(#))\n${write}`,
      `(\\\n\\\n( # )) | ${status}`,
      `{ (\\\n( #)); }; ${write}`,
      `while (\\\n( #)); do :; done; ${status}`,
      `! (\\\n( #)) && ${write}`,
    ]) {
      expect(pre(dir, command), JSON.stringify(command)).toEqual({ code: 2, decision: "deny" });
    }
  });
});

describe("S-047 AC1 (strict): names with a control character and a backslash are restored", () => {
  it("restores a changed name and removes a new one", () => {
    const dir = project();
    const [tracked, fresh] = ["specs/accept/a\u0001\\b.txt", "data/golden/S-471/q\u0001\\a]c.json"];
    writeFileSync(join(dir, tracked), "original\n");
    git(dir, ["add", "--", tracked]);
    git(dir, ["commit", "-q", "-m", "test(S-471): one more"]);
    writeFileSync(join(dir, tracked), "weakened\n");
    writeFileSync(join(dir, fresh), "new\n");
    writeFileSync(join(dir, "data/golden/S-471/q\u0001ac.json"), "new too\n");
    followPrintedCommands(dir, 3);
    expect(readFileSync(join(dir, tracked), "utf8")).toBe("original\n");
    expect(existsSync(join(dir, fresh))).toBe(false);
  });
});
