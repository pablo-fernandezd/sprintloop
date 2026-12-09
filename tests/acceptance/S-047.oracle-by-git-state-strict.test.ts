// Reviewer-written acceptance tests for S-047 (ADR 0008): cases the locked tests let through.
// Locked oracle: do not edit while S-047 is in progress.
//
// Same fixture and hook calls as S-047.oracle-by-git-state.test.ts. No network, no CLI session.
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
const A = "specs/accept/S-471.a.txt";
const RESTORE = "git restore --source=HEAD --staged --worktree --ignore-skip-worktree-bits --";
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

function git(dir: string, args: string[], input?: string): string {
  const r = spawnSync("git", args, {
    cwd: dir,
    input,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** The fixture with the history base, `test(S-471)`, `test(S-473)`; S-471 and S-473 in progress. */
function project(): string {
  const dir = tempDir("spl-s047s-");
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

function post(cwd: string, env: Record<string, string> = {}) {
  const input = { cwd, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} };
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd,
    input: JSON.stringify({ session_id: "s", ...input, tool_response: {} }),
    encoding: "utf8",
    env: { PATH: [NODE_DIR, "/usr/bin", "/bin"].join(delimiter), HOME: tempDir("h-"), ...env },
  });
  return { code: r.status, stderr: r.stderr ?? "" };
}

const restoreLines = (message: string) =>
  message
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^git (restore|clean) /.test(l));

describe("S-047 AC1 (strict): every case gets the command that restores it", () => {
  it("a new file added to the index gets the git restore command, which removes it", () => {
    const dir = project();
    const file = "specs/accept/S-471.staged.txt";
    writeFileSync(join(dir, file), "new and staged\n");
    git(dir, ["add", "--", file]);
    const r = post(dir);
    expect(r.code).toBe(2);
    expect(restoreLines(r.stderr)).toEqual([`${RESTORE} ${file}`]);
    for (const line of restoreLines(r.stderr)) {
      const env = { ...GIT_ENV, PATH: "/usr/bin:/bin" };
      const run = spawnSync("sh", ["-c", line], { cwd: dir, env });
      expect(run.status, line).toBe(0);
    }
    expect(existsSync(join(dir, file))).toBe(false);
    expect(post(dir)).toEqual({ code: 0, stderr: "" });
  });
});

describe("S-047 AC1 (strict): the check is against HEAD wherever the call left the cwd", () => {
  it("reports the session's project when the cwd is outside it", () => {
    const dir = project();
    writeFileSync(join(dir, A), "weakened\n");
    const elsewhere = tempDir("spl-s047s-cwd-");
    const r = post(elsewhere, { CLAUDE_PROJECT_DIR: dir });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(A);
  });

  it("compares with the commit HEAD names, not a replacement of it", () => {
    const dir = project();
    writeFileSync(join(dir, A), "weakened\n");
    git(dir, ["add", "--", A]);
    const tree = git(dir, ["write-tree"]).trim();
    const fake = git(dir, ["commit-tree", tree, "-p", "HEAD", "-m", "fake"]).trim();
    git(dir, ["replace", "HEAD", fake]);
    const r = post(dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(A);
  });
});

describe("S-047 AC6 (strict): python3 -c on a later line is still denied", () => {
  it("denies a second line that writes a protected file named in the command", () => {
    const dir = project();
    const command = `head -n 1 /dev/null\npython3 -c "open('${A}','w').write('x')"`;
    const input = JSON.stringify({
      session_id: "s",
      cwd: dir,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command },
    });
    const env = { PATH: [NODE_DIR, "/usr/bin", "/bin"].join(delimiter), HOME: dir };
    const r = spawnSync(process.execPath, [PRE_HOOK], { input, encoding: "utf8", env });
    expect(r.status).toBe(2);
    const out = JSON.parse(r.stdout) as { hookSpecificOutput?: { permissionDecision?: string } };
    expect(out.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(readFileSync(join(dir, A), "utf8")).toBe("original a\n");
  });
});
