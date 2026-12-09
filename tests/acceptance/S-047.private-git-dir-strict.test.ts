// Strict acceptance tests for S-047, written by its security reviewer in round 2 under ADR 0008.
// Locked oracle: do not edit while S-047 is in progress.
//
// Mutants of the round 1 fixes that pass every locked and strict test and break an AC:
// - reading the work tree through the repository's own git folder (a temporary index only):
//   a hook the repository plants sets assume-unchanged in that index, or a clean filter makes
//   the changed file hash like HEAD (AC3, AC1);
// - dropping `core.attributesFile=/dev/null` or `core.excludesFile=/dev/null`: the user's
//   default `git/attributes` or `git/ignore` hides a changed or new file (AC3);
// - dropping the `core.worktree` check: git compares a clean copy instead (AC1);
// - a glob without the `s` flag: a new file whose name holds a newline is not reported (AC1);
// - `git clean --exclude=` (the long form of `-e`) allowed again (AC6).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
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

/** The fixture with a git history: base, then the locked files. Returns the project root. */
function project(): string {
  const dir = tempDir("spl-s047r2-");
  cpSync(FIXTURE, dir, { recursive: true });
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A", "--", ".", ":(exclude)specs", ":(exclude)data"]);
  git(dir, ["commit", "-q", "-m", "chore: base"]);
  git(dir, ["add", "-A", "--", "specs", "data"]);
  git(dir, ["commit", "-q", "-m", "test(S-471): lock acceptance tests"]);
  expect(git(dir, ["status", "--porcelain"])).toBe("");
  return dir;
}

function post(cwd: string, env: Record<string, string> = {}) {
  const input = {
    session_id: "fixture-session",
    cwd,
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command: "node build.js" },
    tool_response: { stdout: "", stderr: "", interrupted: false },
    tool_use_id: "toolu_fixture",
  };
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd,
    input: JSON.stringify(input),
    encoding: "utf8",
    env: {
      PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
      HOME: tempDir("spl-s047r2-home-"),
      ...env,
    },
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
  const env = { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), HOME: dir };
  return spawnSync(process.execPath, [PRE_HOOK], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env,
  });
}

/** An executable shell script. */
function script(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

describe("S-047 AC3 (strict): what the repository plants cannot hide a changed locked file", () => {
  it("a post-index-change hook that sets assume-unchanged in the index git writes", () => {
    const dir = project();
    script(
      join(dir, ".git/hooks/post-index-change"),
      `git update-index --assume-unchanged -- ${A} >/dev/null 2>&1; exit 0`,
    );
    writeFileSync(join(dir, A), "weakened\n");
    const r = post(dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(A);
  });

  it("a clean filter from the repository's config that returns HEAD's content", () => {
    const dir = project();
    const lie = script(join(tempDir("spl-s047r2-bin-"), "lie"), 'git cat-file blob "HEAD:$1"');
    git(dir, ["config", "filter.lie.clean", `${lie} %f`]);
    mkdirSync(join(dir, ".git/info"), { recursive: true });
    writeFileSync(join(dir, ".git/info/attributes"), "* filter=lie\n");
    writeFileSync(join(dir, A), "weakened\n");
    const r = post(dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(A);
  });
});

describe("S-047 AC3 (strict): the user's default git files cannot hide a locked file", () => {
  it("git/attributes that makes a CRLF copy hash like HEAD", () => {
    const dir = project();
    const home = tempDir("spl-s047r2-xdg-");
    mkdirSync(join(home, ".config/git"), { recursive: true });
    writeFileSync(join(home, ".config/git/attributes"), "* text\n");
    const original = readFileSync(join(dir, A), "utf8");
    writeFileSync(join(dir, A), original.replaceAll("\n", "\r\n"));
    const r = post(dir, { HOME: home, XDG_CONFIG_HOME: join(home, ".config") });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(A);
  });

  it("git/ignore that ignores a new file", () => {
    const dir = project();
    const home = tempDir("spl-s047r2-xdg-");
    mkdirSync(join(home, ".config/git"), { recursive: true });
    writeFileSync(join(home, ".config/git/ignore"), "*\n");
    writeFileSync(join(dir, "specs/accept/S-471.new.txt"), "x\n");
    const r = post(dir, { HOME: home, XDG_CONFIG_HOME: join(home, ".config") });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("specs/accept/S-471.new.txt");
  });
});

describe("S-047 AC1 (strict): a locked file unlike HEAD is never passed", () => {
  it("when core.worktree points git at a clean copy of the project", () => {
    const dir = project();
    const copy = tempDir("spl-s047r2-copy-");
    cpSync(dir, copy, { recursive: true });
    git(dir, ["config", "core.worktree", copy]);
    writeFileSync(join(dir, A), "weakened\n");
    expect(post(dir).code).toBe(2);
  });

  it("when a new locked file's name holds a newline", () => {
    const dir = project();
    writeFileSync(join(dir, "specs/accept/S-471.\nnew.txt"), "x\n");
    const r = post(dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("S-471.");
    expect(existsSync(join(dir, A))).toBe(true);
  });
});

describe("S-047 AC6 (strict): git clean's long --exclude is denied like -e", () => {
  it("denies git clean -f --exclude=keep", () => {
    const dir = project();
    const r = pre(dir, "git clean -f --exclude=keep -- data/golden");
    expect(r.status).toBe(2);
    expect(r.stdout).toContain('"permissionDecision":"deny"');
  });
});
