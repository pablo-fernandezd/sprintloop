// Reviewer-written acceptance tests for S-047 (ADR 0008), round 4 security review: the round 3
// fixes (the git version floor, glob characters marked only when unquoted) that the locked tests
// and the earlier strict files let a mutant undo. Locked oracle: do not edit while S-047 is in
// progress.
//
// - AC1: on a git that ignores `GIT_ATTR_SOURCE` (as git before 2.40 does), a `.gitattributes`
//   the call writes in the work tree must not make the check pass: the hook exits 2. A stand-in
//   `git` on PATH reports an old version and drops the variable, then runs the real git.
// - AC2: a git that names 2.40 or later with a platform suffix (`2.40.0.windows.1`,
//   `2.50.1 (Apple Git-155)`) is not refused: nothing changed, so the hook is silent.
// - AC6 (with AC1's commands): the restore and clean commands the hook prints for names with
//   `[ ]`, `*`, `?` or braces, quoted for the shell, or with a newline, pass the PreToolUse hook
//   and make the files equal to HEAD again; an operand that bash (an unquoted brace) or git (`..`
//   after a link) turns into the project root is still not allowed.
//
// Same fixture as S-047.oracle-by-git-state.test.ts; no network.
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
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

/** The real git the hook would find on the test's PATH. */
function realGit(): string {
  for (const dir of PATH_DIRS) {
    try {
      accessSync(join(dir, "git"), constants.X_OK);
      return join(dir, "git");
    } catch {} // not there
  }
  throw new Error("no git on PATH");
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
  const dir = tempDir("spl-s047r4-");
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

/** A folder holding a `git` that prints `version` for `git version` and runs the real git. */
function standIn(version: string, dropAttrSource: boolean): string {
  const dir = tempDir("spl-s047r4-git-");
  const drop = dropAttrSource ? "unset GIT_ATTR_SOURCE\n" : "";
  writeFileSync(
    join(dir, "git"),
    `#!/bin/sh\neval "last=\\\${$#}"\nif [ "$last" = version ]; then echo '${version}'; exit 0; fi\n${drop}exec '${realGit()}' "$@"\n`,
  );
  chmodSync(join(dir, "git"), 0o755);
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

describe("S-047 AC1 (strict): a git that ignores GIT_ATTR_SOURCE does not let attributes hide a change", () => {
  it("exits 2 when a .gitattributes written in the work tree would turn the new bytes into HEAD's", () => {
    for (const version of ["git version 2.39.5 (Apple Git-154)", "git version 2.34.1"]) {
      for (const [attributes, text] of [
        // UTF-7: `+AAo-` is a newline, so the line after a comment would join it.
        ["specs/** working-tree-encoding=UTF-7\n", "original a+AAo-\n"],
        ["specs/** text eol=lf\n", "original a\r\n"],
      ] as const) {
        const dir = project();
        writeFileSync(join(dir, ".gitattributes"), attributes);
        writeFileSync(join(dir, A), text);
        const r = post(dir, standIn(version, true));
        expect(r.code, `${version}: ${attributes}`).toBe(2);
        expect(r.stderr, `${version}: ${attributes}`).not.toBe("");
      }
    }
  });
});

describe("S-047 AC2 (strict): git 2.40 or later is accepted whatever its platform suffix", () => {
  it("is silent when nothing changed, on a git that names 2.40 or later with a suffix", () => {
    for (const version of [
      "git version 2.40.0.windows.1",
      "git version 2.50.1 (Apple Git-155)",
      "git version 3.0.0",
    ]) {
      const dir = project();
      const r = post(dir, standIn(version, false));
      expect(r, version).toEqual({ code: 0, stderr: "" });
    }
  });
});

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

describe("S-047 AC6 (strict): the printed commands for names with glob characters are allowed", () => {
  it("allows each printed command, which then makes the files equal to HEAD again", () => {
    const dir = project();
    const [tracked, fresh, other] = [
      "specs/accept/[id].test.txt",
      "specs/accept/page-*.txt",
      "data/golden/{a,b}?.json",
    ];
    writeFileSync(join(dir, tracked), "original id\n");
    git(dir, ["add", "--", tracked]);
    git(dir, ["commit", "-q", "-m", "test(S-471): one more"]);
    writeFileSync(join(dir, tracked), "weakened\n");
    writeFileSync(join(dir, fresh), "new\n");
    writeFileSync(join(dir, other), "new\n");
    const r = post(dir);
    expect(r.code).toBe(2);
    const lines = restoreLines(r.stderr);
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(pre(dir, line), line).toEqual({ code: 0, decision: undefined });
      const run = spawnSync("sh", ["-c", line], {
        cwd: dir,
        env: { ...GIT_ENV, PATH: "/usr/bin:/bin" },
      });
      expect(run.status, line).toBe(0);
    }
    expect(readFileSync(join(dir, tracked), "utf8")).toBe("original id\n");
    expect(existsSync(join(dir, fresh))).toBe(false);
    expect(existsSync(join(dir, other))).toBe(false);
    expect(post(dir)).toEqual({ code: 0, stderr: "" });
  });

  it("allows the printed commands for names with a newline, which then restore HEAD", () => {
    const dir = project();
    const [tracked, fresh] = ["specs/accept/two\nlines.txt", "data/golden/new\nfile.json"];
    writeFileSync(join(dir, tracked), "original two\n");
    git(dir, ["add", "--", tracked]);
    git(dir, ["commit", "-q", "-m", "test(S-471): one more"]);
    writeFileSync(join(dir, tracked), "weakened\n");
    writeFileSync(join(dir, fresh), "new\n");
    const r = post(dir);
    expect(r.code).toBe(2);
    const lines = restoreLines(r.stderr);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(pre(dir, line), line).toEqual({ code: 0, decision: undefined });
      const run = spawnSync("sh", ["-c", line], {
        cwd: dir,
        env: { ...GIT_ENV, PATH: "/usr/bin:/bin" },
      });
      expect(run.status, line).toBe(0);
    }
    expect(readFileSync(join(dir, tracked), "utf8")).toBe("original two\n");
    expect(existsSync(join(dir, fresh))).toBe(false);
    expect(post(dir)).toEqual({ code: 0, stderr: "" });
  });

  it("does not allow an operand that bash or git turns into the project root", () => {
    const dir = project();
    // `L/..` is the project root for git, which reads `..` by name; through the link it is not.
    symlinkSync("specs/accept/nested", join(dir, "L"));
    for (const command of [
      "git clean -f -- specs/accept/{S-471.a.txt,../..}",
      "git restore --source=HEAD --staged --worktree -- specs/accept/{S-473.b.txt,../..}",
      "git clean -f -- L/..",
      "git restore --source=HEAD --staged --worktree -- L/..",
    ]) {
      expect(pre(dir, command).decision, command).toBe("deny");
    }
  });
});
