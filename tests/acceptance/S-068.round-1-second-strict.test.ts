// S-068 AC5, a stricter case added at review (ADR 0008): today's size line for an up-to-date pull
// request whose `base.sha` is old and whose limit is the merged one. Locked oracle: do not edit.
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
const CONFIG = ".sprint/workflow.yaml";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s068s-")));
  dirs.push(dir);
  return dir;
}
function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function commit(dir: string, subject: string, files: Record<string, string | null>): string {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}
const workflow = (limit: number) =>
  `version: 1\nstates:\n  - id: in_progress\ntransitions: []\noracle:\n  protected_paths:\n    - "tests/acceptance/**"\nlimits:\n  max_pr_changed_lines: ${limit}\n`;
const STORY = `---\nid: S-041\ntitle: "Fixture"\nepic: E1\nstatus: in_progress\nrisk: low\nscope:\n  include: ["src/**"]\n---\n\n- **AC1.** Given a, When b, Then c.\n`;

function repo(): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    [CONFIG]: workflow(600),
    ".sprint/stories/S-041.md": STORY,
    "src/core.ts": "export {};\n",
  });
  return dir;
}
const mergeMain = (dir: string) => git(dir, "merge", "-q", "--no-ff", "-m", "Merge main", "main");

/** Runs the check on HEAD with `refs/remotes/origin/main` at main's tip. */
function check(dir: string, baseSha: string, labels: string[] = []) {
  git(dir, "update-ref", "refs/remotes/origin/main", "main");
  const event = join(temp(), "event.json");
  const pull = {
    number: 7,
    title: "S-041 fixture change",
    body: "",
    labels: labels.map((name) => ({ name })),
    base: { ref: "main", sha: baseSha },
    head: { sha: git(dir, "rev-parse", "HEAD") },
  };
  writeFileSync(event, JSON.stringify({ pull_request: pull }));
  const args = [CLI, "check", "pr", "--dir", dir, "--event", event];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  return { code: r.status, out: r.stdout + r.stderr };
}

describe("S-068: an up-to-date pull request keeps today's size line", () => {
  it("names no commit when base.sha is old and the merged rules set the limit", () => {
    const dir = repo();
    const start = git(dir, "rev-parse", "main");
    git(dir, "branch", "-q", "topic");
    commit(dir, "chore: limit", { [CONFIG]: workflow(20) });
    git(dir, "checkout", "-q", "topic");
    mergeMain(dir);
    commit(dir, "feat(S-041): code", { "src/a.ts": "export const a = 1;\n" });
    const r = check(dir, start, ["judge-change-approved"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(
      "(limit 20: limits.max_pr_changed_lines, the smaller of the merge base and HEAD)",
    );
  });
});
