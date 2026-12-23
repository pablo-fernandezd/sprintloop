// Stricter acceptance tests for S-058, written by the clean-context reviewer (ADR 0008).
// Locked oracle: do not edit while S-058 is in progress.
//
// AC1. A damaged line refuses the move whichever story, stage or kind it is about, and whichever
//      field is wrong; a review counts whoever made it; and a branch whose name is the short hash
//      of the spec commit does not make a review of another commit count. A story with no spec
//      commit is also told how its review is recorded.
// AC3. The start skill's own steps stop without a condition, and do not start the reviewer.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const LEDGER = ".sprint/ledger.jsonl";
const STORY = ".sprint/stories/S-401.md";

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

function write(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

const story = (id: string) => `---
id: ${id}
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

const WORKFLOW = `version: 1
states: [{ id: specified }, { id: in_progress }]
transitions:
  - { from: specified, to: in_progress, gates: [oracle_review] }
gates:
  oracle_review: { description: The tests were looked at. }
oracle: { protected_paths: ["tests/acceptance/**"] }
`;

/** S-401, specified, with its spec commit and one commit after it. */
function project(): { dir: string; spec: string; head: string } {
  const dir = mkdtempSync(join(tmpdir(), "spl-s058-strict-"));
  dirs.push(dir);
  write(dir, ".sprint/workflow.yaml", WORKFLOW);
  write(dir, ".sprint/epics/E1.md", "---\nid: E1\ntitle: An epic\nstories: []\n---\n");
  write(dir, STORY, story("S-401"));
  write(dir, ".sprint/stories/S-402.md", story("S-402"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: base");
  write(dir, "tests/acceptance/S-401.a.test.ts", "// a\n");
  git(dir, "add", "tests");
  git(dir, "commit", "-q", "-m", "test(S-401): the thing");
  const spec = git(dir, "rev-parse", "HEAD");
  git(dir, "commit", "-q", "--allow-empty", "-m", "docs: a note");
  return { dir, spec, head: git(dir, "rev-parse", "HEAD") };
}

const line = (commit: string, change: Record<string, unknown> = {}) =>
  JSON.stringify({
    kind: "review_round",
    story: "S-401",
    round: 1,
    stage: "oracle",
    reviewer: "clean-context",
    commit,
    blocking: 0,
    follow_up: 0,
    at: "2026-12-20T10:00:00.000Z",
    ...change,
  });

const setLedger = (dir: string, lines: string[]) =>
  write(dir, LEDGER, lines.map((l) => `${l}\n`).join(""));

interface Move {
  code: number | null;
  status: string | undefined;
}

/** The exit code of the move and the story's status after it, with what it printed. */
function moveWithOutput(dir: string): Move & { out: string } {
  const args = [CLI, "move", "S-401", "in_progress"];
  const r = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", env: ENV });
  const status = /^status: (\S+)$/m.exec(readFileSync(join(dir, STORY), "utf8"))?.[1];
  return { code: r.status, status, out: `${r.stdout}\n${r.stderr}` };
}

function move(dir: string): Move {
  const { code, status } = moveWithOutput(dir);
  return { code, status };
}
const REFUSED = { code: 1, status: "specified" };
const MOVED = { code: 0, status: "in_progress" };

describe("S-058 AC1: the record of the review", () => {
  const damaged: Array<[string, (spec: string) => string]> = [
    ["a short hash, for another story", (s) => line(s.slice(0, 7), { story: "S-402" })],
    ["a short hash, of the pr stage", (s) => line(s.slice(0, 7), { stage: "pr" })],
    [
      "round 0, for another story and stage",
      (s) => line(s, { story: "S-402", stage: "pr", round: 0 }),
    ],
    ["no story", (s) => line(s, { story: undefined })],
    ["an unknown stage", (s) => line(s, { stage: "later" })],
    ["no stage", (s) => line(s, { stage: undefined })],
    ["no reviewer", (s) => line(s, { reviewer: undefined })],
    ["a count below zero", (s) => line(s, { blocking: -1 })],
    ["a count that is a word", (s) => line(s, { follow_up: "two" })],
    ["no time", (s) => line(s, { at: undefined })],
    ["a cut line of another kind", () => '{"kind":"run","story":"S-402"'],
    ["a line of plain text", () => "a note"],
  ];
  it.each(damaged)("does not move the story next to a damaged line: %s", (_, bad) => {
    const { dir, spec } = project();
    for (const lines of [
      [bad(spec), line(spec)],
      [line(spec), bad(spec)],
    ]) {
      setLedger(dir, lines);
      expect(move(dir)).toEqual(REFUSED);
    }
    setLedger(dir, [line(spec)]);
    expect(move(dir)).toEqual(MOVED);
  });

  it("says how to record the review of a story that has no spec commit yet", () => {
    const { dir, spec } = project();
    git(dir, "reset", "-q", "--soft", `${spec}^`);
    // The tests are staged, then only written, then not written; then there is no repository.
    for (const step of [
      () => {},
      () => git(dir, "reset", "-q"),
      () => rmSync(join(dir, "tests"), { recursive: true }),
      () => rmSync(join(dir, ".git"), { recursive: true }),
    ]) {
      step();
      setLedger(dir, [line(spec)]);
      const { out, ...result } = moveWithOutput(dir);
      expect(result).toEqual(REFUSED);
      expect(out).toMatch(/spl ledger add-review\b[^\n]*--stage oracle\b/);
    }
  });

  it("counts a review whichever role made it", () => {
    const { dir, spec } = project();
    setLedger(dir, [line(spec, { reviewer: "second-reader", round: 2, blocking: 1 })]);
    expect(move(dir)).toEqual(MOVED);
  });

  it("does not count a review of the commit of a branch that is named like the spec commit", () => {
    const { dir, spec, head } = project();
    git(dir, "branch", spec.slice(0, 7), head);
    setLedger(dir, [line(head)]);
    expect(move(dir)).toEqual(REFUSED);
  });
});

/** The numbered steps of the skill's Steps section, without code marks. */
const steps = (skill: string) =>
  (/^## Steps\n([\s\S]*?)^## /m.exec(skill)?.[1] ?? "")
    .split("\n")
    .filter((l) => /^\d+\. /.test(l))
    .map((l) => l.replace(/[*`]/g, ""));

describe("S-058 AC3: the start skill's own steps", () => {
  const list = steps(readFileSync("plugin/skills/start/SKILL.md", "utf8"));

  it("stop after the move to specified without a condition", () => {
    const text = list.join(" ");
    const [, after = ""] = text.split("spl move $0 specified");
    const [between = ""] = after.split("spl move $0 in_progress");
    const stops = between.split(/(?<=[.;:]) /).filter((s) => /\bstop\b/i.test(s));
    expect(stops).not.toEqual([]);
    for (const s of stops) {
      expect(s).not.toMatch(/\b(?:if|when|unless|while)\b|\b(?:not|never) stop\b/i);
    }
  });

  it("do not start the reviewer, in whatever words", () => {
    expect(list.length).toBeGreaterThan(0);
    const sentences = list.flatMap((step) => step.split(/(?<=[.;:]) /));
    for (const s of sentences.filter((x) => /\bsprintloop:reviewer\b/.test(x))) {
      expect(s).toMatch(/\b(?:not|never|nor|person)\b/i);
    }
  });
});
