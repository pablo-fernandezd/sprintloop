// Strict acceptance tests for S-047, written by its security reviewer under ADR 0008.
// Locked oracle: do not edit while S-047 is in progress.
//
// Two mutants of `spl hook post-tool-use` pass the spec commit's tests and break AC1:
// - ignoring $CLAUDE_PROJECT_DIR (only the cwd's projects are checked): a tool call whose cwd has
//   left the project (a `cd /tmp` that persists) leaves a changed locked file unreported;
// - dropping `--no-replace-objects`: a replace ref of HEAD's tree makes a changed and staged
//   locked file look equal to HEAD.
// AC1: after a tool call, a file under the protected paths that differs from HEAD (changed or
// staged, whatever process wrote it) makes the hook exit 2 and name it.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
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

function git(dir: string, args: string[], env: Record<string, string> = {}): string {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "", ...env },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** The fixture with a git history: base, then the locked files. Returns the project root. */
function project(): string {
  const dir = tempDir("spl-s047s-");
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
      HOME: tempDir("spl-s047s-home-"),
      ...env,
    },
    timeout: 60_000,
  });
  return { code: r.status, stderr: r.stderr ?? "" };
}

describe("S-047 AC1 (strict): a locked file unlike HEAD is reported", () => {
  it("when the call's cwd is outside the project and $CLAUDE_PROJECT_DIR names it", () => {
    const dir = project();
    const elsewhere = tempDir("spl-s047s-cwd-");
    writeFileSync(join(dir, A), "weakened\n");
    const r = post(elsewhere, { CLAUDE_PROJECT_DIR: dir });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(A);
  });

  it("when a replace ref of HEAD's tree matches the changed and staged file", () => {
    const dir = project();
    mkdirSync(join(dir, ".git", "spl-strict"), { recursive: true });
    writeFileSync(join(dir, A), "weakened\n");
    const index = { GIT_INDEX_FILE: join(dir, ".git", "spl-strict", "index") };
    git(dir, ["read-tree", "HEAD"], index);
    git(dir, ["add", "--", A], index);
    const weakened = git(dir, ["write-tree"], index).trim();
    git(dir, ["replace", git(dir, ["rev-parse", "HEAD^{tree}"]).trim(), weakened]);
    git(dir, ["add", "--", A]);
    expect(git(dir, ["status", "--porcelain", "--", "specs"])).toBe(""); // git sees nothing
    const r = post(dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(A);
  });
});
