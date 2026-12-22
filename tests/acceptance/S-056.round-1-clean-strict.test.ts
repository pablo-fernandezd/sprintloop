// Stricter acceptance tests for S-056, written by the pull request's clean-context reviewer in
// round 1 (ADR 0008). Locked oracle: do not edit while S-056 is in progress.
//
// AC1. The reviewer's definition names three classes of blocking finding and no other.
// AC2. A wrong `review.max_rounds` changes nothing for the commands and hooks that read
//      workflow.yaml for something else: the Definition of Done, the Stop hook and the report.
// AC3. A finding's text does not reach the ledger as the reviewer, with hyphens for spaces either.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("S-056 AC1: the three classes and no other", () => {
  const lines = readFileSync("plugin/agents/reviewer.md", "utf8").split("\n");
  const CLASSES = ["AC<n>", "boundary", "rule"];

  it("lists exactly the three classes after the rule for a blocking finding", () => {
    const at = lines.findIndex((l) => /\bblocking only (when|if)\b/i.test(l));
    expect(at).toBeGreaterThanOrEqual(0);
    const list: string[] = [];
    for (const line of lines.slice(at + 1)) {
      if (line.startsWith("- ")) list.push(line);
      else if (line.trim() !== "" && list.length > 0) break;
    }
    expect(list.map((l) => /^- `([^`]+)`/.exec(l)?.[1])).toEqual(CLASSES);
  });

  it("offers exactly the three classes for an item of the Blocking list", () => {
    const at = lines.indexOf("Blocking:");
    const rest = lines.slice(at + 1);
    const items = rest.slice(
      0,
      rest.findIndex((l) => !l.startsWith("- ")),
    );
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      const offered = /^- <(.+?)>: /.exec(item)?.[1]?.split(" | ");
      expect(offered, item).toEqual(CLASSES);
    }
  });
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

const story = (id: string, status: string) =>
  `---
id: ${id}
title: "A thing"
epic: E1
status: ${status}
risk: low
sprint: 1
depends_on: []
scope: { include: ["src/**"] }
---

## Acceptance criteria

- **AC1.** Given a, When b, Then c.
`;

const workflow = (review: string) => `version: 1
states: [{ id: backlog }, { id: in_progress }, { id: verified }, { id: in_review }, { id: merged }]
transitions:
  - { from: in_progress, to: verified, gates: [dod_local] }
  - { from: verified, to: in_review, gates: [] }
  - { from: in_review, to: in_progress, gates: [review_cap] }
gates:
  dod_local: { description: Done., commands: ["true"] }
  review_cap: { description: The cap. }
oracle: { protected_paths: ["tests/acceptance/**"] }
review: ${review}
`;

/** A story in progress on its branch, with its spec commit; another story is in review. */
function project(review: string): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s056-strict-"));
  dirs.push(dir);
  const write = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  write({
    ".sprint/workflow.yaml": workflow(review),
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: An epic\nstories: []\n---\n",
    ".sprint/sprints/sprint-01.md":
      "---\nid: sprint-01\nstories: [S-201, S-203]\n---\n\n# Sprint 1\n",
    ".sprint/stories/S-201.md": story("S-201", "in_review"),
    ".sprint/stories/S-203.md": story("S-203", "in_progress"),
  });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "chore: base");
  git("checkout", "-q", "-b", "s-203-work");
  write({ "tests/acceptance/S-203.a.test.ts": "// locked\n" });
  git("add", "-A");
  git("commit", "-q", "-m", "test(S-203): acceptance tests");
  return dir;
}

function spl(dir: string, args: readonly string[], input = "") {
  const env = { ...ENV, CLAUDE_PROJECT_DIR: dir };
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env, input });
  const plain = (text: string) =>
    text.replaceAll(dir, "<dir>").replace(/\b[0-9a-f]{7,40}\b/g, "<commit>");
  return { status: r.status, out: plain(r.stdout), err: plain(r.stderr) };
}

describe("S-056 AC2: a wrong review.max_rounds leaves the other commands as they are", () => {
  it.each(["{ max_rounds: 0 }", '{ max_rounds: "3" }', "{}"])("with review: %s", (review) => {
    const wrong = project(review);
    const good = project("{ max_rounds: 3 }");
    const stop = (dir: string) =>
      JSON.stringify({ hook_event_name: "Stop", session_id: "s", cwd: dir });

    for (const [args, input] of [
      [["check", "dod", "S-203"], () => ""],
      [["hook", "stop"], stop],
      [["report", "sprint-01"], () => ""],
      [["move", "S-203", "verified"], () => ""],
    ] as const) {
      const a = spl(wrong, args, input(wrong));
      expect(a, args.join(" ")).toEqual(spl(good, args, input(good)));
      expect(a.status, a.err).toBe(0);
    }
    expect(spl(wrong, ["move", "S-201", "in_progress"]).status).toBe(1);
    expect(spl(good, ["move", "S-201", "in_progress"]).status).toBe(0);
  });
});

describe("S-056 AC3: counts only, never a finding's text", () => {
  const add = (dir: string, reviewer: string) =>
    spl(dir, [
      ...["ledger", "add-review", "--story", "S-203", "--round", "1", "--reviewer", reviewer],
      ...["--commit", "3f2a9c41d07be5586a1c9e02f4d7b8830e6c5a19"],
      ...["--blocking", "1", "--follow-up", "0"],
    ]);

  it("refuses a finding written as one long word, and takes a role", () => {
    const dir = project("{ max_rounds: 3 }");
    const finding =
      "the-cap-is-compared-with-the-number-of-lines-and-not-with-the-number-of-the-round-in-the-gate";
    expect(add(dir, finding).status).toBe(1);
    expect(existsSync(join(dir, ".sprint/ledger.jsonl"))).toBe(false);
    const role = add(dir, "clean-context");
    expect(role.status, role.err).toBe(0);
  });
});
