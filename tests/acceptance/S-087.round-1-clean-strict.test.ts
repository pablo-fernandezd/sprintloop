// S-087 AC2: the gates read the merge's result also for the attributes of the files that the judge
// trusts, and for the locked files that the merge removes. Written by the pull request's reviewer
// (ADR 0008). Locked oracle: do not edit.
//
// Each test builds a git repository offline: `main`, and `topic`, the pull request's branch, from an
// earlier commit of `main`. A branch whose one commit, on top of `main`, holds what `git merge` makes
// of both says what the check must say of the pull request.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const ENV: Record<string, string> = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: tmpdir(),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};
const LABELS = ["oracle-change-approved", "judge-change-approved", "exception-approved"];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s087c-")));
  dirs.push(dir);
  return dir;
}
function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout.trim();
}
function commit(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: files");
}

const PROJECT = {
  ".sprint/workflow.yaml":
    'version: 1\noracle:\n  protected_paths:\n    - "tests/acceptance/**"\nlimits:\n  max_pr_changed_lines: 600\n',
  ".sprint/stories/S-041.md": "---\nid: S-041\n---\n",
  "vitest.config.ts":
    'export default {\n  test: {\n    setupFiles: ["./tests/setup.ts"],\n  },\n};\n',
  "tests/setup.ts": "export {};\n",
};
/** `topic`, checked out, with `mine`, and `main`, which has moved since. */
function repo(mine: Record<string, string>): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, PROJECT);
  git(dir, "checkout", "-q", "-b", "topic");
  commit(dir, mine);
  git(dir, "checkout", "-q", "main");
  commit(dir, { "docs/later.md": "later\n" });
  git(dir, "checkout", "-q", "topic");
  return dir;
}
/** Checks out a branch whose one commit, on top of `main`, holds what `git merge` makes of both. */
function asOneCommit(dir: string): void {
  git(dir, "checkout", "-q", "--detach", "main");
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge", "topic");
  const tree = git(dir, "rev-parse", "HEAD^{tree}");
  git(dir, "checkout", "-q", "-B", "one", git(dir, "commit-tree", "-p", "main", "-m", "one", tree));
}

/** Runs the check on HEAD, with `main` as the clone's own ref and, by default, the merge base. */
function check(dir: string, labels: string[] = [], baseSha?: string) {
  git(dir, "update-ref", "refs/remotes/origin/main", "main");
  const pull = {
    number: 7,
    title: "S-041 fixture change",
    body: "",
    labels: labels.map((name) => ({ name })),
    base: { ref: "main", sha: baseSha ?? git(dir, "merge-base", "main", "HEAD") },
    head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD") },
  };
  const event = join(temp(), "event.json");
  writeFileSync(event, JSON.stringify({ number: 7, pull_request: pull }));
  const r = spawnSync(process.execPath, [CLI, "check", "pr", "--dir", dir, "--event", event], {
    encoding: "utf8",
    env: ENV,
  });
  const lines = r.stdout.split("\n");
  /** The gate's mark and first line, and its listed lines. */
  const gate = (name: string) => {
    const at = lines.findIndex((l) => l.slice(2).startsWith(`${name}: `));
    const rest = at < 0 ? [] : lines.slice(at + 1);
    const end = rest.findIndex((l) => !l.startsWith("    "));
    return { head: lines[at] ?? "", listed: rest.slice(0, end).filter((l) => /^ {6}"/.test(l)) };
  };
  return { status: r.status, out: r.stdout + r.stderr, gate };
}
const NOT_USED = /merge's result was not used/;

describe("S-087 AC2: the attributes of what the judge trusts, in the merge's result", () => {
  it.each(["vitest.config.ts", "tests/setup.ts"])(
    "names %s when the branch gives it an attribute that checkout applies",
    (path) => {
      const dir = repo({ ".gitattributes": `${path} ident\n` });
      const r = check(dir, LABELS);
      expect(r.out).not.toMatch(NOT_USED);
      expect(r.gate("trusted").head, r.out).toMatch(/^✗/);
      expect(r.gate("trusted").head).toContain(JSON.stringify(path));
      expect(r.status).toBe(1);
      asOneCommit(dir);
      const one = check(dir, LABELS);
      expect(one.gate("trusted").head).toContain(JSON.stringify(path));
      expect(one.status).toBe(1);
    },
  );
});

describe("S-087 AC2: the locked files that the merge removes", () => {
  it("lists each one, for a base branch set back to an earlier commit", () => {
    const [help, story] = ["tests/acceptance/help.ts", "tests/acceptance/S-042.a.test.ts"];
    const dir = temp();
    git(dir, "init", "-q", "-b", "main");
    commit(dir, { ...PROJECT, [help]: "help\n", [story]: "story\n" });
    const start = git(dir, "rev-parse", "HEAD");
    git(dir, "rm", "-q", help, story);
    git(dir, "commit", "-q", "-m", "chore: remove");
    const left = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "-b", "topic");
    commit(dir, { "docs/mine.md": "mine\n" });
    git(dir, "branch", "-f", "main", start);
    for (const baseSha of [start, left]) {
      const r = check(dir, [], baseSha);
      expect(r.out).not.toMatch(NOT_USED);
      const listed = r.gate("oracle").listed.map((l) => /"[^"]*"/.exec(l)?.[0]);
      expect(listed.sort(), r.out).toEqual([story, help].map((p) => JSON.stringify(p)));
      expect(r.gate("oracle").head).toMatch(/^✗/);
    }
  });
});
