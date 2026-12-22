// Stricter tests for S-068 AC3, from its round 1 clean-context review (ADR 0008): the locked file
// changes a record of the base branch to new bytes only. Here the pull request undoes what the base
// branch did to a record after both had the same one: it puts back the earlier text, drops a record
// that the base branch added, or restores one that it removed. Each is a change of that record, so
// the gate `exceptions` lists it and asks for the label:
// - with the event's `base.sha` older than what the branch has merged;
// - when each branch has merged a commit of the other, so that there are two merge bases, whichever
//   of them git names first, with the base branch's tip or its merge base as `base.sha`.
// A branch that only merged the base branch's records changes none, in the same histories.
// Locked oracle: do not edit after its commit.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const LABEL = "exception-approved";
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
const WORKFLOW = `version: 1
states:
  - id: in_progress
transitions: []
oracle:
  protected_paths:
    - "tests/acceptance/**"
limits:
  max_pr_changed_lines: 600
`;
const STORY = `---
id: S-041
title: "Fixture S-041"
epic: E1
status: in_progress
risk: low
scope:
  include: ["src/**"]
---

- **AC1.** Given a, When b, Then c.
`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s068c-")));
  dirs.push(dir);
  return dir;
}
function git(dir: string, args: string[], minute = 0): string {
  const date = `2026-01-01T00:${String(minute).padStart(2, "0")}:00Z`;
  const env = { ...ENV, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date };
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Files by path from the top: text, or null for none. */
type Files = Record<string, string | null>;
function commit(dir: string, minute: number, files: Files): string {
  for (const [path, text] of Object.entries(files)) {
    const full = join(dir, path);
    rmSync(full, { force: true });
    if (text === null) continue;
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "docs(S-041): files"], minute);
  return git(dir, ["rev-parse", "HEAD"]);
}
const merge = (dir: string, minute: number, rev: string) =>
  git(dir, ["merge", "-q", "--no-ff", "-m", "Merge", rev], minute);

const X = ".sprint/exceptions/X-001.md";
/** What the base branch does to the record: its text before, and after. */
const DONE: [string, string | null, string | null][] = [
  ["changed", "one\n", "two\n"],
  ["added", null, "two\n"],
  ["removed", "one\n", null],
];

interface History {
  dir: string;
  /** The commits to try as the event's `base.sha`. */
  shas: string[];
}
/** `main` and `topic` with the record as `before`; `topic` is checked out. */
function start(before: string | null) {
  const dir = temp();
  git(dir, ["init", "-q", "-b", "main"]);
  const files = { ".sprint/workflow.yaml": WORKFLOW, ".sprint/stories/S-041.md": STORY };
  const first = commit(dir, 1, { ...files, "docs/a.md": "a\n", [X]: before });
  git(dir, ["checkout", "-q", "-b", "topic"]);
  return { dir, first };
}
/** The branch has merged main's change; `base.sha` is from before it. */
function older(before: string | null, after: string | null): History {
  const { dir, first } = start(before);
  git(dir, ["checkout", "-q", "main"]);
  commit(dir, 2, { [X]: after });
  git(dir, ["checkout", "-q", "topic"]);
  merge(dir, 3, "main");
  return { dir, shas: [first] };
}
/** The branch has merged main's change, and main an earlier commit of the branch: two merge bases. */
function crossed(before: string | null, after: string | null, mine: number): History {
  const { dir } = start(before);
  const ours = commit(dir, mine, { "docs/mine.md": "mine\n" });
  git(dir, ["checkout", "-q", "main"]);
  const theirs = commit(dir, 5, { [X]: after });
  merge(dir, 10, ours);
  git(dir, ["checkout", "-q", "topic"]);
  merge(dir, 11, theirs);
  const bases = git(dir, ["merge-base", "--all", "main", "HEAD"]).split("\n");
  expect(bases.sort()).toEqual([ours, theirs].sort());
  // As base.sha: the tip, and the merge base that git names first.
  return {
    dir,
    shas: [
      ["rev-parse", "main"],
      ["merge-base", "main", "HEAD"],
    ].map((a) => git(dir, a)),
  };
}
const HISTORIES: [string, (before: string | null, after: string | null) => History][] = [
  ["base.sha is older than what the branch merged", older],
  ["two merge bases, the branch's own the older", (b, a) => crossed(b, a, 4)],
  ["two merge bases, the branch's own the newer", (b, a) => crossed(b, a, 6)],
];

/** The check's exit code and the lines of the gate `exceptions`, for the head of `topic`. */
function check(dir: string, baseSha: string, labels: string[] = []) {
  git(dir, ["update-ref", "refs/remotes/origin/main", "main"]);
  const event = join(temp(), "event.json");
  const pull = {
    number: 7,
    title: "S-041 fixture change",
    body: "",
    labels: labels.map((name) => ({ name })),
    base: { ref: "main", sha: baseSha },
    head: { ref: "topic", sha: git(dir, ["rev-parse", "HEAD"]) },
  };
  writeFileSync(event, JSON.stringify({ action: "synchronize", number: 7, pull_request: pull }));
  const args = [CLI, "check", "pr", "--dir", dir, "--event", event];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  const [, gate = ""] = /^(\S exceptions: .*(?:\n {4}.*)*)/m.exec(r.stdout) ?? [];
  return { code: r.status, gate, out: r.stdout + r.stderr };
}

describe("S-068 AC3 (strict): undoing what the base branch did to a record is a change of it", () => {
  for (const [what, history] of HISTORIES) {
    it(`lists the record and asks for the label: ${what}`, () => {
      for (const [how, before, after] of DONE) {
        const { dir, shas } = history(before, after);
        commit(dir, 20, { [X]: before });
        for (const sha of shas) {
          const r = check(dir, sha);
          expect(r.code, `${how}: ${r.out}`).toBe(1);
          expect(r.gate, how).toMatch(/^✗ /);
          expect(r.gate, how).toContain(LABEL);
          expect(r.gate.split("\n").slice(1), how).toEqual([`      ${JSON.stringify(X)}`]);
        }
        if (how !== "changed") continue;
        const labelled = check(dir, shas[0] ?? "", [LABEL]);
        expect(labelled.code, labelled.out).toBe(0);
        expect(labelled.gate).toMatch(/^✓ /);
        expect(labelled.gate).toContain(JSON.stringify(X));
      }
    }, 120_000);

    it(`prints nothing when the branch only merged the record: ${what}`, () => {
      for (const [how, before, after] of DONE) {
        const { dir, shas } = history(before, after);
        commit(dir, 20, { "docs/mine.md": "more\n" });
        for (const sha of shas) {
          const r = check(dir, sha);
          expect(r.code, `${how}: ${r.out}`).toBe(0);
          expect(r.gate, how).toBe("");
        }
      }
    }, 120_000);
  }
});
