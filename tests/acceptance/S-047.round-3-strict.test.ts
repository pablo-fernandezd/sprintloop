// Reviewer-written acceptance tests for S-047 (ADR 0008), round 3: round 2's fixes that the locked
// tests and the round 1 and round 2 strict files let a mutant undo. Locked oracle: do not edit
// while S-047 is in progress.
//
// - no `GIT_ATTR_SOURCE`: a `.gitattributes` the call writes in the work tree hides a weakened
//   locked file again (UTF-7, or `text` with CRLF line ends) (AC1);
// - the round 2 HEAD lookup (`HEAD^{commit}` in the repository, no `GIT_ALLOW_PROTOCOL`): a
//   promisor remote's `ext::` command puts HEAD's text back while the check runs (AC1);
// - the round 2 work tree test (`<top>/.git` exists): `core.worktree` on the parent and a planted
//   gitfile there point the check at other files (AC1).
//
// Same fixture as S-047.oracle-by-git-state.test.ts; no network.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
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

/** The fixture in `dir` (a new folder when absent): base, `test(S-471)`, `test(S-473)`. */
function project(dir = tempDir("spl-s047r3-")): string {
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

function post(cwd: string) {
  const input = { cwd, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} };
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd,
    input: JSON.stringify({ session_id: "s", ...input, tool_response: {} }),
    encoding: "utf8",
    env: { PATH: [NODE_DIR, "/usr/bin", "/bin"].join(delimiter), HOME: tempDir("h-") },
    timeout: 60_000,
  });
  return { code: r.status, stderr: r.stderr ?? "" };
}

describe("S-047 AC1 (strict): a .gitattributes written in the work tree hides no change", () => {
  it("reports a locked file whose new bytes the work tree's attributes would turn into HEAD's", () => {
    for (const [attributes, text] of [
      // UTF-7: `+AAo-` is a newline, so the line after the comment would join it.
      ["specs/** working-tree-encoding=UTF-7\n", "original a+AAo-\n"],
      ["specs/** text eol=lf\n", "original a\r\n"],
    ] as const) {
      const dir = project();
      writeFileSync(join(dir, ".gitattributes"), attributes);
      writeFileSync(join(dir, A), text);
      const r = post(dir);
      expect(r.code, attributes).toBe(2);
      expect(r.stderr, attributes).toContain(A);
    }
  });
});

describe("S-047 AC1 (strict): the repository's remotes cannot answer for HEAD", () => {
  it("does not pass when a promisor remote's command puts HEAD's text back during the check", () => {
    const dir = project();
    const head = git(dir, ["rev-parse", "HEAD"]).trim();
    const object = join(dir, ".git", "objects", head.slice(0, 2), head.slice(2));
    const away = join(tempDir("spl-s047r3-obj-"), "commit");
    const helper = join(tempDir("spl-s047r3-ext-"), "ext.sh");
    // During the check, HEAD's commit and HEAD's text come back; a hidden writer would weaken the
    // file again once the check has passed, so only the exit code is checked.
    writeFileSync(
      helper,
      `#!/bin/sh\ncp '${away}' '${object}'\nprintf 'original a\\n' > '${join(dir, A)}'\nexit 1\n`,
    );
    chmodSync(helper, 0o755);
    git(dir, ["config", "extensions.partialClone", "origin"]);
    git(dir, ["config", "remote.origin.promisor", "true"]);
    git(dir, ["config", "remote.origin.url", `ext::${helper}`]);
    git(dir, ["config", "protocol.ext.allow", "always"]);
    renameSync(object, away);
    writeFileSync(join(dir, A), "weakened\n");
    expect(post(dir).code).toBe(2);
  });
});

describe("S-047 AC1 (strict): core.worktree cannot point the check at other files", () => {
  it("does not pass when core.worktree names the parent and a gitfile there names the repository", () => {
    const parent = tempDir("spl-s047r3-parent-");
    const dir = project(join(parent, "project"));
    writeFileSync(join(dir, A), "weakened\n");
    git(dir, ["config", "core.worktree", parent]);
    writeFileSync(join(parent, ".git"), `gitdir: ${join(dir, ".git")}\n`);
    writeFileSync(join(parent, ".gitignore"), "project/\n");
    expect(post(dir).code).toBe(2);
  });
});
