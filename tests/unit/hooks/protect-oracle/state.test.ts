import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { postToolUse } from "../../../../src/hooks/protect-oracle/state.js";

const FIXTURE = "tests/fixtures/locked/S-047/project";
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
const saved = { ...process.env };
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.env = { ...saved };
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-state-")));
  dirs.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function project(): string {
  const dir = tempDir();
  cpSync(FIXTURE, dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

const check = (dir: string) => postToolUse(JSON.stringify({ cwd: dir }), {});

/** A program that touches `marker` when it runs, and prints its stdin (a filter's no-op). */
function spy(dir: string, marker: string): string {
  const file = join(dir, "spy.sh");
  writeFileSync(file, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
  chmodSync(file, 0o755);
  return file;
}

describe("postToolUse runs none of the repository's code", () => {
  it("not a post-index-change hook that hides the file in the fresh index", () => {
    const dir = project();
    const marker = join(tempDir(), "ran");
    const hook = join(dir, ".git/hooks/post-index-change");
    const hide = `git update-index --assume-unchanged -- ${A} 2>/dev/null`;
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n${hide}\nexit 0\n`);
    chmodSync(hook, 0o755);
    writeFileSync(join(dir, A), "weakened\n");
    const r = check(dir);
    expect(r.code).toBe(2);
    expect(r.message).toContain(A);
    expect(existsSync(marker)).toBe(false);
  });

  it("not a clean filter, from .gitattributes or info/attributes", () => {
    for (const where of [".gitattributes", ".git/info/attributes"]) {
      const dir = project();
      const marker = join(tempDir(), "ran");
      const head = git(dir, "show", `HEAD:${A}`);
      const filter = join(dir, "filter.sh");
      writeFileSync(
        filter,
        `#!/bin/sh\ntouch '${marker}'\ncat >/dev/null\nprintf '%s' '${head}'\n`,
      );
      chmodSync(filter, 0o755);
      git(dir, "config", "filter.same.clean", filter);
      mkdirSync(join(dir, ".git/info"), { recursive: true });
      writeFileSync(join(dir, where), "*.txt filter=same\n");
      writeFileSync(join(dir, A), "weakened\n");
      const r = check(dir);
      expect(r.code, where).toBe(2);
      expect(r.message, where).toContain(A);
      expect(existsSync(marker), where).toBe(false);
    }
  });

  it("not a promisor remote's ext:: command", () => {
    const dir = project();
    const marker = join(tempDir(), "ran");
    const program = spy(dir, marker);
    git(dir, "config", "remote.origin.url", `ext::${program}`);
    git(dir, "config", "remote.origin.promisor", "true");
    git(dir, "config", "extensions.partialClone", "origin");
    writeFileSync(join(dir, A), "weakened\n");
    expect(check(dir).message).toContain(A);
    expect(existsSync(marker)).toBe(false);
  });

  it("not a git program found through an empty or relative PATH entry", () => {
    const dir = project();
    const marker = join(tempDir(), "ran");
    writeFileSync(join(dir, "git"), `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(join(dir, "git"), 0o755);
    process.chdir(dir);
    try {
      process.env.PATH = `:.:${saved.PATH ?? ""}`;
      writeFileSync(join(dir, A), "weakened\n");
      expect(check(dir).message).toContain(A);
      expect(existsSync(marker)).toBe(false);
    } finally {
      process.chdir(join(__dirname, "../../../.."));
    }
  });
});

describe("postToolUse sees what git would hide", () => {
  it("a new file that the user's default excludes file (XDG) ignores", () => {
    const dir = project();
    const home = tempDir();
    mkdirSync(join(home, ".config/git"), { recursive: true });
    writeFileSync(join(home, ".config/git/ignore"), "*\n");
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = join(home, ".config");
    writeFileSync(join(dir, "specs/accept/S-471.new.txt"), "x\n");
    expect(check(dir).message).toContain("specs/accept/S-471.new.txt");
  });

  it("a new file that .git/info/exclude ignores", () => {
    const dir = project();
    mkdirSync(join(dir, ".git/info"), { recursive: true });
    writeFileSync(join(dir, ".git/info/exclude"), "specs/\n");
    writeFileSync(join(dir, "specs/accept/S-471.new.txt"), "x\n");
    expect(check(dir).message).toContain("specs/accept/S-471.new.txt");
  });

  it("fails closed when core.worktree points at another copy of the files", () => {
    const dir = project();
    const copy = tempDir();
    cpSync(dir, copy, { recursive: true });
    git(dir, "config", "core.worktree", copy);
    writeFileSync(join(dir, A), "weakened\n");
    const r = check(dir);
    expect(r.code).toBe(2);
    expect(r.message).toMatch(/work tree/);
  });
});

describe("postToolUse's message", () => {
  it("escapes control characters in names, so a name cannot add lines", () => {
    const dir = project();
    writeFileSync(join(dir, "specs/accept/x\n  git clean -f -- src"), "x\n");
    const r = postToolUse(JSON.stringify({ cwd: dir }), {});
    expect(r.code).toBe(2);
    expect(r.message).toContain('"specs/accept/x\\n  git clean -f -- src"');
    expect(r.message.split("\n").filter((l) => l.trim().startsWith("git clean"))).toHaveLength(1);
  });

  it("lists at most 50 files and counts the rest", () => {
    const dir = project();
    for (let i = 0; i < 70; i++) writeFileSync(join(dir, `specs/accept/n${i}.txt`), "x\n");
    const r = check(dir);
    expect(r.message.split("\n").filter((l) => l.includes("git clean"))).toHaveLength(50);
    expect(r.message).toContain("and 20 more");
  });
});
