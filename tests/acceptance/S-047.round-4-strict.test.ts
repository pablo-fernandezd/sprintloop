// Reviewer-written acceptance tests for S-047 (ADR 0008), round 4: round 3's fixes that the locked
// tests and the earlier strict files let a mutant undo. Locked oracle: do not edit while S-047 is
// in progress.
//
// - quoted `[ ]`, `*`, `?` or braces read as wildcards again: the printed restore and clean
//   commands are denied by PreToolUse (AC1, AC5, AC6);
// - no command, or an unusable one, for a name with a control character (AC1, AC5);
// - no git version check: a git that ignores `GIT_ATTR_SOURCE` (2.39 and older) lets a
//   `.gitattributes` the call writes in the work tree hide a weakened locked file (AC1).
//
// Same fixture as S-047.oracle-by-git-state.test.ts; no network.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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

/** The fixture in a new folder: base, `test(S-471)`, `test(S-473)`. */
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

function post(cwd: string, path: string[] = []) {
  const input = { cwd, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} };
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd,
    input: JSON.stringify({ session_id: "s", ...input, tool_response: {} }),
    encoding: "utf8",
    env: { PATH: [...path, NODE_DIR, "/usr/bin", "/bin"].join(delimiter), HOME: tempDir("h-") },
    timeout: 60_000,
  });
  return { code: r.status, stderr: r.stderr ?? "" };
}

function pre(cwd: string, command: string) {
  const input = { cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } };
  const r = spawnSync(process.execPath, [PRE_HOOK], {
    cwd,
    input: JSON.stringify({ session_id: "s", ...input }),
    encoding: "utf8",
    env: { PATH: [NODE_DIR, "/usr/bin", "/bin"].join(delimiter), HOME: cwd },
  });
  return { code: r.status, stderr: r.stderr ?? "" };
}

describe("S-047 AC1, AC5, AC6 (strict): the printed commands work for any file name", () => {
  it("passes PreToolUse and restores HEAD for names with [ ], *, ?, braces or a newline", () => {
    const dir = project();
    const tracked = ["specs/accept/[id].test.txt", "data/golden/S-471/{a,b}?.json"];
    for (const name of tracked) writeFileSync(join(dir, name), "original\n");
    git(dir, ["add", "-A", "--", ...tracked]);
    git(dir, ["commit", "-q", "-m", "test(S-471): more locked files"]);
    for (const name of tracked) writeFileSync(join(dir, name), "weakened\n");
    const added = ["specs/accept/page-*.txt", "specs/accept/line\nbreak.txt"];
    for (const name of added) writeFileSync(join(dir, name), "new\n");

    const r = post(dir);
    expect(r.code).toBe(2);
    const lines = r.stderr
      .split("\n")
      .map((l) => l.trim().replace(/^`|`$/g, ""))
      .filter((l) => /^git (restore|clean) /.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const hook = pre(dir, line);
      expect(hook.code, `${line}\n${hook.stderr}`).toBe(0);
      const run = spawnSync("sh", ["-c", line], {
        cwd: dir,
        encoding: "utf8",
        env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
      });
      expect(run.status, `${line}\n${run.stderr}`).toBe(0);
    }
    for (const name of tracked) expect(readFileSync(join(dir, name), "utf8")).toBe("original\n");
    for (const name of added) expect(existsSync(join(dir, name)), name).toBe(false);
    expect(post(dir)).toEqual({ code: 0, stderr: "" });
  });
});

describe("S-047 AC1 (strict): a git that ignores GIT_ATTR_SOURCE does not hide a change", () => {
  it("does not pass when the work tree's .gitattributes would turn the new bytes into HEAD's", () => {
    const dir = project();
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    expect(real.startsWith("/")).toBe(true);
    // Git 2.39 and older: GIT_ATTR_SOURCE is not known, so the work tree's attributes apply.
    const bin = tempDir("spl-s047r4-bin-");
    writeFileSync(
      join(bin, "git"),
      [
        "#!/bin/sh",
        'for a in "$@"; do last=$a; done',
        'if [ "$last" = version ]; then echo "git version 2.39.5"; exit 0; fi',
        "unset GIT_ATTR_SOURCE",
        `exec '${real}' "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "git"), 0o755);
    writeFileSync(join(dir, ".gitattributes"), "specs/** text eol=lf\n");
    writeFileSync(join(dir, A), "original a\r\n");
    const r = post(dir, [bin]);
    expect(r.code).toBe(2);
    expect(r.stderr.trim().length).toBeGreaterThan(0);
  });
});
