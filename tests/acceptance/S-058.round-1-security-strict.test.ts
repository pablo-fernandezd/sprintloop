// Stricter acceptance tests for S-058 (ADR 0008), written by the round 1 security reviewer.
// AC1: only a `review_round` line of stage `oracle` for this story and its own spec commit counts,
// whoever made the review, and whatever else in the repository has a name like that commit's.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const STORY = ".sprint/stories/S-301.md";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(dir: string, subject: string, files: Record<string, string>): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", "--", ...Object.keys(files));
  git(dir, "commit", "-q", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}

const WORKFLOW = `version: 1
states: [{ id: specified }, { id: in_progress }]
transitions:
  - { from: specified, to: in_progress, gates: [oracle_review] }
gates:
  oracle_review: { description: The tests were looked at. }
oracle: { protected_paths: ["tests/acceptance/**"] }
`;

const STORY_TEXT = `---
id: S-301
title: "A thing"
epic: E1
status: specified
risk: low
sprint: 1
depends_on: []
scope: { include: ["src/**"] }
---

## Acceptance criteria

- **AC1.** Given a, When b, Then c.
`;

/** S-301 specified, with its spec commit and one commit after it. */
function repo(): { dir: string; spec: string; later: string } {
  const dir = mkdtempSync(join(tmpdir(), "spl-s058-strict-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: An epic\nstories: []\n---\n",
    [STORY]: STORY_TEXT,
  });
  const spec = commit(dir, "test(S-301): the thing", {
    "tests/acceptance/S-301.work.test.ts": "// a\n",
  });
  const later = commit(dir, "docs: a note", { "docs/note.md": "A note.\n" });
  return { dir, spec, later };
}

function setLedger(dir: string, commitHash: string, change: Record<string, unknown> = {}): void {
  const line = {
    kind: "review_round",
    story: "S-301",
    round: 1,
    stage: "oracle",
    reviewer: "clean-context",
    commit: commitHash,
    blocking: 0,
    follow_up: 0,
    at: "2026-12-20T10:00:00.000Z",
    ...change,
  };
  writeFileSync(join(dir, ".sprint/ledger.jsonl"), `${JSON.stringify(line)}\n`);
}

function move(dir: string): { status: number | null; out: string; story: string } {
  const args = [CLI, "move", "S-301", "in_progress"];
  const r = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", env: ENV });
  const story = readFileSync(join(dir, STORY), "utf8");
  return { status: r.status, out: `${r.stdout}\n${r.stderr}`, story };
}

function refused(dir: string): void {
  const r = move(dir);
  expect(r.status, r.out).toBe(1);
  expect(r.story).toBe(STORY_TEXT);
}

function moved(dir: string): void {
  const r = move(dir);
  expect(r.status, r.out).toBe(0);
  expect(r.story).toBe(STORY_TEXT.replace("status: specified", "status: in_progress"));
}

describe("S-058 AC1, stricter: which recorded review counts", () => {
  it.each(["branch", "tag"])(
    "does not count a review of the commit that a %s named like the spec commit points to",
    (kind) => {
      const { dir, spec, later } = repo();
      git(dir, kind, spec.slice(0, 7), later);
      setLedger(dir, later);
      refused(dir);
      git(dir, kind, "-d", spec.slice(0, 7));
      refused(dir);
      setLedger(dir, spec);
      moved(dir);
    },
  );

  it("does not count a line for a story whose id starts with this story's", () => {
    const { dir, spec } = repo();
    setLedger(dir, spec, { story: "S-3010" });
    refused(dir);
  });

  it("counts a review by any role, whatever its round and its follow-ups", () => {
    const { dir, spec } = repo();
    setLedger(dir, spec, { reviewer: "second-model", round: 2, follow_up: 3 });
    moved(dir);
  });
});
