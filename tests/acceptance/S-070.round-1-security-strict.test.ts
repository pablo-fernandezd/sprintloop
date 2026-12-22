// Stricter acceptance tests for S-070, AC2, written by a reviewer (ADR 0008).
// Locked oracle: do not edit while S-070 is in progress.
//
// Each test builds a git repository in a temp dir, offline, with its git config isolated, and
// runs this repository's built CLI in it. The repository's configuration names a clean filter
// that writes a line to a log outside the repository. The gates must not run it, and must decide
// as they do in a copy without that setting.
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
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const OWN = "tests/acceptance/S-701.own.txt";
const STORY = ".sprint/stories/S-701.md";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^(GIT_|GITHUB_|GH_|CLAUDE|SPRINTLOOP|NODE_OPTIONS)/.test(k),
    ),
  ),
  PATH: [dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(":"),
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

type Files = Record<string, string>;

function write(dir: string, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

function commit(dir: string, subject: string, files: Files): void {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", subject);
}

const WORKFLOW = `version: 1
states:
  - id: in_progress
  - id: verified
transitions:
  - { from: in_progress, to: verified, gates: [dod_local] }
gates:
  dod_local:
    description: Fixture gate.
    commands:
      - "true"
oracle:
  protected_paths:
    - "tests/acceptance/**"
limits:
  max_pr_changed_lines: 600
`;

const STORY_TEXT = `---
id: S-701
title: "Fixture story"
epic: E1
status: in_progress
risk: low
sprint: 1
depends_on: []
scope:
  include:
    - "src/**"
---

## Story

As a tester, I want a fixture, so that tests run.

## Acceptance criteria

- **AC1.** Given a fixture, When it is checked, Then the gate decides.
`;

/** A repository with one story in progress and its locked file, on the story's branch. */
function repo(files: Files): { dir: string; log: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s070-strict-")));
  dirs.push(root);
  const dir = join(root, "repo");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/epics/E1.md": '---\nid: E1\ntitle: "Epic"\nstories: [S-701]\n---\n\nFixture.\n',
    ".sprint/sprints/sprint-01.md":
      '---\nid: sprint-01\ndates: { start: 2026-01-01, end: 2026-01-09 }\ngoal: "Fixture."\nstories: [S-701]\n---\n\nFixture.\n',
    [STORY]: STORY_TEXT,
    ...files,
  });
  commit(dir, "test(S-701): lock acceptance tests", { [OWN]: "own\n" });
  git(dir, "checkout", "-q", "-b", "s-701-work");
  return { dir, log: join(root, "log.txt") };
}

type Gate = "check dod" | "move" | "Stop hook";
const GATES: Gate[] = ["check dod", "move", "Stop hook"];

function gate(which: Gate, dir: string): { code: number | null; out: string } {
  const args = {
    "check dod": ["check", "dod", "S-701"],
    move: ["move", "S-701", "verified"],
    "Stop hook": ["hook", "stop"],
  }[which];
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...ENV, ...(which === "Stop hook" && { CLAUDE_PROJECT_DIR: dir }) },
    input: JSON.stringify({ hook_event_name: "Stop", cwd: dir, stop_hook_active: false }),
    timeout: 50_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}`.replaceAll(dir, "") };
}

/** Each gate gives the same result with and without the filter `name`, and never runs it. */
function expectSame(which: Gate, dir: string, log: string, name: string): number | null {
  const plain = `${dir}-plain`;
  cpSync(dir, plain, { recursive: true });
  const expected = gate(which, plain);
  const filter = join(dir, ".git", "fixture-clean");
  writeFileSync(filter, `#!/bin/sh\necho ran >> "${log}"\ncat\n`, { mode: 0o755 });
  git(dir, "config", `filter.${name}.clean`, filter);
  const got = gate(which, dir);
  expect(existsSync(log) ? readFileSync(log, "utf8") : "").toBe("");
  expect(got).toEqual(expected);
  return got.code;
}

describe("S-070 AC2 (strict): no clean filter of the repository runs, whatever its name", () => {
  for (const which of GATES) {
    for (const name of ["unspecified", "unset", "a=b"]) {
      it(`${which}: the filter ${name} on every file`, () => {
        const { dir, log } = repo({ ".gitattributes": `* filter=${name}\n` });
        write(dir, { [OWN]: "own, changed\n" });
        expect(expectSame(which, dir, log, name)).not.toBe(0);
      });
    }

    it(`${which}: a .gitattributes that the index has and the work tree does not`, () => {
      const { dir, log } = repo({
        ".gitattributes": "* filter=tidy\n",
        "tests/acceptance/.gitattributes": "* -filter\n",
      });
      rmSync(join(dir, "tests/acceptance/.gitattributes"));
      write(dir, { [OWN]: "own, changed\n" });
      expect(expectSame(which, dir, log, "tidy")).not.toBe(0);
    });

    it(`${which}: two file names that differ in a last carriage return`, () => {
      const { dir, log } = repo({ ".gitattributes": "* filter=tidy\nnote.txt? -filter\n" });
      write(dir, {
        ".sprint/exceptions/note.txt": "one\n",
        ".sprint/exceptions/note.txt\r": "two\n",
        [OWN]: "own, changed\n",
      });
      expect(expectSame(which, dir, log, "tidy")).not.toBe(0);
    });
  }
});
