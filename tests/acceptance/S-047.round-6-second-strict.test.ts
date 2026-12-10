// Reviewer-written acceptance test for S-047 (ADR 0008), round 6, second-model review (green at head: kills the mutants that print one `?` per invalid byte, or no `./` before a `~` name). Locked
// oracle: do not edit while S-047 is in progress.
//
// - AC1 and AC6: the restore command the message gives for a locked file must restore it and be
//   allowed by PreToolUse. Names with invalid UTF-8 (bytes the message shows as U+FFFD) and root-level
//   names that start with `~` (`~user` reads as another user's home) are both covered.
//
// Same fixture as S-047.oracle-by-git-state.test.ts; no network.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

const run = (dir: string, command: string) =>
  spawnSync("sh", ["-c", command], {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: PATH_DIRS.join(delimiter) },
  });

function printed(stderr: string): string[] {
  return stderr
    .split("\n")
    .filter((l) => l.startsWith("  git "))
    .map((l) => l.trim());
}

describe("S-047 AC1 and AC6 (strict): the printed commands work for names with invalid UTF-8", () => {
  it("allows each printed command, and running them makes the files equal to HEAD", () => {
    const dir = project();
    const folder = Buffer.from(`${dir}/specs/accept/`);
    const names = [
      Buffer.from([0x62, 0x61, 0x64, 0xff, 0x6e, 0x2e, 0x74, 0x78, 0x74]), // bad\xffn.txt
      Buffer.from([0x78, 0xff, 0xfe, 0xfd, 0x79, 0x2e, 0x74, 0x78, 0x74]), // x\xff\xfe\xfdy.txt
      Buffer.from([0x61, 0xff, 0x01, 0x62, 0x2e, 0x74, 0x78, 0x74]), // a\xff\x01b.txt
    ];
    for (const name of names) writeFileSync(Buffer.concat([folder, name]), "orig\n");
    git(dir, ["add", "-A", "--", "specs/accept"]);
    git(dir, ["commit", "-q", "-m", "chore: invalid UTF-8 names"]);
    for (const name of names) writeFileSync(Buffer.concat([folder, name]), "weak\n");
    writeFileSync(
      Buffer.concat([folder, Buffer.from([0x6e, 0x65, 0x77, 0xff, 0x2e, 0x74])]),
      "new\n",
    );
    const first = post(dir);
    expect(first.code).toBe(2);
    const commands = printed(first.stderr);
    expect(commands.length).toBeGreaterThanOrEqual(4);
    for (const command of commands) {
      expect(pre(dir, command), command).toBe(0);
      const r = run(dir, command);
      expect(r.status, `${command}: ${r.stderr}`).toBe(0);
    }
    expect(post(dir)).toEqual({ code: 0, stderr: "" });
  });
});

describe("S-047 AC1 and AC6 (strict): the printed commands work for root-level names that start with ~", () => {
  it("allows each printed command, and running them makes the files equal to HEAD", () => {
    const dir = project();
    const workflow = join(dir, ".sprint/workflow.yaml");
    const yaml = readFileSync(workflow, "utf8");
    expect(yaml).toContain("data/golden");
    writeFileSync(workflow, yaml.replace(/^(\s*)- "?data\/golden\/\*\*"?$/m, '$&\n$1- "*.golden"'));
    for (const name of ["~t.golden", "~u\u0001.golden"]) writeFileSync(join(dir, name), "orig\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "chore: root-level locked names"]);
    for (const name of ["~t.golden", "~u\u0001.golden"]) writeFileSync(join(dir, name), "weak\n");
    writeFileSync(join(dir, "~n.golden"), "new\n");
    const first = post(dir);
    expect(first.code).toBe(2);
    const commands = printed(first.stderr);
    expect(commands.length).toBeGreaterThanOrEqual(3);
    for (const command of commands) {
      expect(pre(dir, command), command).toBe(0);
      const r = run(dir, command);
      expect(r.status, `${command}: ${r.stderr}`).toBe(0);
    }
    expect(post(dir)).toEqual({ code: 0, stderr: "" });
  });
});
