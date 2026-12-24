// Strict acceptance tests for S-091 (ADR 8), clean-context review, round 1. In a benchmark run
// every stop is refused, and no command runs, once the workspace itself no longer holds the
// `.sprint/` that the runner placed. Below the top of a checkout, a project counts when git tracks
// its `workflow.yaml`, not another file of its `.sprint/`.
// Locked oracle: do not edit while S-091 is in progress.
//
// Each test runs this repository's built CLI (`spl hook stop`) with the hook's JSON on stdin.
// The projects are copies of S-014's fixture project; their Definition of Done is
// `node tools/step.mjs step 0`, which writes run.log in the project it runs in.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const PROJECT = resolve("tests/fixtures/locked/S-014/project");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s091-c1-")));
  dirs.push(dir);
  return dir;
}

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(SPRINTLOOP_|SPL_|GIT_|CLAUDE_PROJECT_DIR$)/.test(name)) delete env[name];
  }
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
}

function git(dir: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: baseEnv() });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function edit(file: string, from: RegExp, to: string): void {
  const before = readFileSync(file, "utf8");
  expect(before, file).toMatch(from);
  writeFileSync(file, before.replace(from, to));
}

/** A project at `dir` with S-301 in progress and a Definition of Done that passes. */
function busyProject(dir: string): string {
  mkdirSync(dir, { recursive: true });
  cpSync(PROJECT, dir, { recursive: true });
  const step = "- node tools/step.mjs step 0";
  edit(join(dir, ".sprint", "workflow.yaml"), /- node tools\/step\.mjs .*$/m, step);
  edit(join(dir, ".sprint", "stories", "S-301.md"), /^status: .*$/m, "status: in_progress");
  return dir;
}

/** The same, as a repository on `main`. */
function repository(dir: string): string {
  busyProject(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: base");
  return dir;
}

/** A stop at `cwd` in a session that started at `start`, with the hook's process in `from`. */
function stop(start: string, cwd: string, from: string, extra: Record<string, string> = {}) {
  const env = { ...baseEnv(), CLAUDE_PROJECT_DIR: start, ...extra };
  const input = JSON.stringify({ session_id: "s091", hook_event_name: "Stop", cwd });
  const args = [CLI, "hook", "stop", "--no-oracle"];
  const options = { cwd: from, env, input, encoding: "utf8", timeout: 50_000 } as const;
  const r = spawnSync(process.execPath, args, options);
  return { code: r.status, text: `${r.stdout}${r.stderr}` };
}

/** A workspace with S-301 in progress, a worktree and a clone of it, and what the runner recorded. */
function replica() {
  const workspace = repository(join(temp(), "runs", "workspace"));
  const sprint = join(workspace, ".sprint");
  const sums = readdirSync(sprint, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(md|yaml)$/.test(file))
    .map((file) => {
      const bytes = readFileSync(join(sprint, file));
      return [file, createHash("sha256").update(bytes).digest("hex")];
    });
  const expected = join(temp(), "expect.json");
  writeFileSync(expected, JSON.stringify(Object.fromEntries(sums)));
  const [tree, copy] = [join(temp(), "tree"), join(temp(), "copy")];
  git(workspace, "worktree", "add", "-q", "-b", "tree", tree);
  git(workspace, "clone", "-q", "--no-hardlinks", workspace, copy);
  const at = (cwd: string, from: string) =>
    stop(workspace, cwd, from, { SPL_BENCH_EXPECT: expected });
  return { workspace, tree, copy, at };
}

/** Whether a command ran in one of `where`. */
const ran = (...where: string[]) => where.some((dir) => existsSync(join(dir, "run.log")));

describe("S-091 AC4 (strict): the workspace itself holds the runner's .sprint/", () => {
  it("control: with it in its place, a stop in the workspace is judged and passes", () => {
    const { workspace, at } = replica();
    const r = at(workspace, workspace);
    expect(r.code, r.text).toBe(0);
    expect(ran(workspace)).toBe(true);
  });

  it("with the same .sprint/ in the folder above, every stop is refused and nothing runs", () => {
    const { workspace, tree, copy, at } = replica();
    const above = dirname(workspace);
    renameSync(join(workspace, ".sprint"), join(above, ".sprint"));
    cpSync(join(workspace, "tools"), join(above, "tools"), { recursive: true });
    for (const cwd of [workspace, join(workspace, "src"), above, tree, copy]) {
      const r = at(cwd, workspace);
      expect(r.code, `${cwd}: ${r.text}`).toBe(2);
      expect(ran(above, workspace, tree, copy), cwd).toBe(false);
    }
  });

  it("nor does the folder where the hook's process runs stand for the workspace", () => {
    const { workspace, tree, copy, at } = replica();
    renameSync(join(workspace, ".sprint"), join(temp(), "away"));
    for (const cwd of [tree, copy]) {
      const r = at(cwd, cwd);
      expect(r.code, `${cwd}: ${r.text}`).toBe(2);
      expect(ran(workspace, tree, copy), cwd).toBe(false);
    }
  });
});

describe("S-091 AC1 and AC2 (strict): git tracks the project's workflow.yaml", () => {
  it("another tracked file of its .sprint/ is not enough", () => {
    const repo = repository(join(temp(), "repo"));
    const nested = busyProject(join(repo, "packages", "b"));
    git(repo, "add", "packages/b/.sprint/stories", "packages/b/tools");
    const r = stop(repo, nested, repo);
    expect(r.code, r.text).toBe(2);
    expect(r.text).toContain(nested);
    expect(r.text).toContain("SPRINTLOOP_CHECKOUTS");
    expect(ran(repo, nested)).toBe(false);
    git(repo, "add", "packages/b/.sprint/workflow.yaml");
    const judged = stop(repo, nested, repo);
    expect(judged.code, judged.text).toBe(0);
    expect(ran(nested)).toBe(true);
  });
});
