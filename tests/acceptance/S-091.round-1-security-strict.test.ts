// S-091, round 1, security: stricter cases for AC2 (ADR 0008). A folder in the session's checkout
// that git does not track runs nothing, also when git cannot answer, and when the environment
// points git at another repository or index.
import { spawnSync } from "node:child_process";
import {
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
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const PROJECT = resolve("tests/fixtures/locked/S-014/project");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s091-r1-")));
  dirs.push(dir);
  return dir;
}

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env))
    if (/^(SPRINTLOOP_|SPL_|GIT_|CLAUDE_PROJECT_DIR$)/.test(name)) delete env[name];
  return { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
}

function git(dir: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: baseEnv() });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
}

/** A project with S-301 in progress; its Definition of Done writes run.log and passes. */
function project(dir: string): string {
  mkdirSync(dir, { recursive: true });
  cpSync(PROJECT, dir, { recursive: true });
  const story = join(dir, ".sprint", "stories", "S-301.md");
  const text = readFileSync(story, "utf8");
  writeFileSync(story, text.replace(/^status: .*$/m, "status: in_progress"));
  return dir;
}

/** A repository that tracks `packages/a`, and `unpacked`, which only lies in it. */
function checkout() {
  const repo = join(temp(), "repo");
  const tracked = project(join(repo, "packages", "a"));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  return { repo, tracked, loose: project(join(repo, "unpacked")) };
}

function stop(repo: string, cwd: string, env: NodeJS.ProcessEnv = {}) {
  const r = spawnSync(process.execPath, [CLI, "hook", "stop", "--no-oracle"], {
    cwd: repo,
    env: { ...baseEnv(), CLAUDE_PROJECT_DIR: repo, ...env },
    input: JSON.stringify({ session_id: "s091", hook_event_name: "Stop", cwd }),
    encoding: "utf8",
    timeout: 50_000,
  });
  return { code: r.status, stderr: r.stderr };
}

const ran = (dir: string) => existsSync(join(dir, "run.log"));

function expectBlocked(r: ReturnType<typeof stop>, dir: string, what: string) {
  expect(r.code, `${what}: ${r.stderr}`).toBe(2);
  expect(ran(dir), what).toBe(false);
  expect(r.stderr.trimEnd().split("\n"), what).toHaveLength(1);
  expect(r.stderr, what).toContain(dir);
  expect(r.stderr, what).toContain("SPRINTLOOP_CHECKOUTS");
}

describe("S-091 AC2 (strict): a folder of the session's checkout that git does not track", () => {
  it("runs nothing when git cannot answer", () => {
    const { repo, tracked, loose } = checkout();
    const bin = temp();
    writeFileSync(join(bin, "git"), "#!/bin/sh\necho 'fatal: no answer' >&2\nexit 128\n", {
      mode: 0o755,
    });
    const PATH = `${bin}${delimiter}${process.env.PATH}`;
    expectBlocked(stop(repo, loose, { PATH }), loose, "git fails");
    const r = stop(repo, tracked);
    expect(r.code, r.stderr).toBe(0);
    expect(ran(tracked)).toBe(true);
    writeFileSync(join(repo, ".git", "index"), "not an index");
    expectBlocked(stop(repo, loose), loose, "an index that git cannot read");
  });

  it("runs nothing when the environment names a repository or an index that tracks it", () => {
    const { repo, tracked, loose } = checkout();
    const other = temp();
    project(join(other, "unpacked"));
    git(other, "init", "-q", "-b", "main");
    git(other, "add", "-A");
    const at = join(other, ".git");
    for (const env of [
      { GIT_DIR: at },
      { GIT_INDEX_FILE: join(at, "index") },
      { GIT_DIR: at, GIT_WORK_TREE: repo },
      { GIT_DIR: at, GIT_WORK_TREE: repo, GIT_COMMON_DIR: at, GIT_INDEX_FILE: join(at, "index") },
    ]) {
      const what = Object.keys(env).join(", ");
      expectBlocked(stop(repo, loose, env), loose, what);
      const r = stop(repo, tracked, env);
      expect(r.code, `${what}: ${r.stderr}`).toBe(0);
      expect(ran(tracked), what).toBe(true);
      rmSync(join(tracked, "run.log"));
    }
  });
});
