// Stricter acceptance tests for S-070, written by the clean-context reviewer (ADR 0008).
// Locked oracle: do not edit. They kill three mutants that the first file lets through: the
// absolute PATH left out for `spl bench`; the file of `origin/main` looked for in `<top>/.git`,
// which is a file in a linked worktree; and a project's folder not resolved before the folders
// above it are read.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const PRELOAD = pathToFileURL(resolve("tests/fixtures/locked/S-070/owner-preload.mjs")).href;
const OTHER_USER = 4242;
const CLI = resolve("dist/cli.js");
const PATHS = [dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(":");
const OWN = "tests/acceptance/S-701.own.txt";
const STORY = ".sprint/stories/S-701.md";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s070-")));
  dirs.push(dir);
  return dir;
}

/** The environment without the runner's own settings, with the system's programs on PATH. */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^(GIT_|GITHUB_|GH_|CLAUDE|SPRINTLOOP|NODE_OPTIONS)/.test(k),
    ),
  ),
  PATH: PATHS,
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

function write(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

function commit(dir: string, subject: string, files: Record<string, string>): string {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}

const story = (id: string, status: string) =>
  [
    "---",
    `id: ${id}`,
    `title: "Fixture story ${id}"`,
    "epic: E1",
    `status: ${status}`,
    "risk: low",
    "sprint: 1",
    "depends_on: []",
    "scope:",
    "  include:",
    '    - "src/**"',
    "---",
    "",
    "## Story",
    "",
    "As a tester, I want a fixture, so that tests run.",
    "",
    "## Acceptance criteria",
    "",
    "- **AC1.** Given a fixture, When it is checked, Then the gate decides.",
    "",
  ].join("\n");

const workflow = (command: string) =>
  [
    "version: 1",
    "states:",
    "  - id: refined",
    "  - id: in_progress",
    "  - id: verified",
    "  - id: merged",
    "transitions:",
    "  - { from: refined, to: in_progress, gates: [] }",
    "  - { from: in_progress, to: verified, gates: [dod_local] }",
    "gates:",
    "  dod_local:",
    "    description: Fixture gate.",
    "    commands:",
    `      - ${JSON.stringify(command)}`,
    "oracle:",
    "  protected_paths:",
    '    - "tests/acceptance/**"',
    "limits:",
    "  max_pr_changed_lines: 600",
    "",
  ].join("\n");

/** The files of a project whose story S-701 is in progress. */
const project = (attributes: string): Record<string, string> => ({
  ".gitattributes": attributes,
  ".sprint/workflow.yaml": workflow("true"),
  ".sprint/epics/E1.md": '---\nid: E1\ntitle: "Epic"\nstories: [S-701]\n---\n\nFixture.\n',
  [STORY]: story("S-701", "in_progress"),
  "src/app.txt": "app\n",
});

/** A repository on `s-701-work`, one commit ahead of `main`, with the project in `at`. */
function repo(attributes: string, dir = join(tempDir(), "repo"), at = "."): string {
  mkdirSync(join(dir, at), { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  commit(join(dir, at), "chore: base", project(attributes));
  commit(join(dir, at), "test(S-701): lock acceptance tests", { [OWN]: "own\n" });
  git(dir, "checkout", "-q", "-b", "s-701-work");
  commit(join(dir, at), "feat(S-701): work", { "src/app.txt": "app 2\n" });
  return dir;
}

interface Run {
  code: number | null;
  out: string;
}

function spl(
  dir: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
  input = "",
  node: string[] = [],
): Run {
  const r = spawnSync(process.execPath, [...node, CLI, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...ENV, ...env },
    input,
    timeout: 50_000,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

type Gate = "check dod" | "move" | "Stop hook";
const GATES: Gate[] = ["check dod", "move", "Stop hook"];
/** The exit code of each gate when it fails. */
const FAILED: Record<Gate, number> = { "check dod": 1, move: 1, "Stop hook": 2 };

/** Runs a gate on the project at `at`, from the folder `from`. */
function gate(
  which: Gate,
  at: string,
  env: NodeJS.ProcessEnv = {},
  node: string[] = [],
  from = at,
): Run {
  if (which === "check dod")
    return spl(from, ["check", "dod", "S-701", "--dir", at], env, "", node);
  if (which === "move") return spl(from, ["move", "S-701", "verified", "--dir", at], env, "", node);
  const input = JSON.stringify({ hook_event_name: "Stop", cwd: at, stop_hook_active: false });
  return spl(from, ["hook", "stop"], { CLAUDE_PROJECT_DIR: at, ...env }, input, node);
}

describe("S-070 AC1: a benchmark command starts programs from the absolute entries of PATH", () => {
  it("bench validate gives the same result with relative and empty entries first", () => {
    const root = tempDir();
    const cwd = join(root, "cwd");
    const ran = join(root, "ran");
    mkdirSync(ran);
    for (const at of ["", "tools"]) {
      mkdirSync(join(cwd, at), { recursive: true });
      const body = `#!/bin/sh\n: > "${ran}/$$"\nexit 1\n`;
      writeFileSync(join(cwd, at, "git"), body, { mode: 0o755 });
    }
    const fixtures = resolve("tests/fixtures/locked/S-026");
    const bundle = join(fixtures, "repo.bundle");
    const args = ["bench", "validate", join(fixtures, "valid-url"), "--repo", bundle];
    const expected = spl(cwd, args);
    expect(expected.code, expected.out).toBe(0);
    for (const first of [".", "", "tools"]) {
      expect(spl(cwd, args, { PATH: `${first}:${PATHS}` }), `with "${first}" first`).toEqual(
        expected,
      );
    }
    expect(readdirSync(ran)).toEqual([]);
  });
});

describe("S-070 AC4: an origin/main that cannot be read, in a linked worktree", () => {
  for (const which of GATES) {
    it(`${which}: a ref file that holds words fails closed`, () => {
      const dir = repo("* text=auto\n");
      const change = commit(dir, "test(S-701): adjust", { [OWN]: "own, adjusted\n" });
      git(dir, "checkout", "-q", "main");
      const record = [
        "---",
        "id: X-701",
        "story: S-701",
        "rule: oracle_lock",
        "case:",
        `  commit: ${change}`,
        "  files:",
        `    - ${OWN}`,
        "approved_by: Rowan Vale",
        "approved_on: 2026-01-02",
        "approved_in: https://example.invalid/approval",
        "---",
        "",
        "Fixture.",
        "",
      ].join("\n");
      commit(dir, "chore: record", { ".sprint/exceptions/X-701.md": record });
      const linked = join(tempDir(), "linked");
      git(dir, "worktree", "add", "-q", linked, "s-701-work");
      git(linked, "merge", "-q", "--no-edit", "main");
      const copy = gate("check dod", linked);
      expect(copy.code, copy.out).toBe(0);
      write(dir, { ".git/refs/remotes/origin/main": "words\n" });
      const r = gate(which, linked);
      expect(r.code, r.out).toBe(FAILED[which]);
      expect(r.out).toMatch(/origin\/main\b.*\b(cannot|could not|can't) be read/);
      expect(r.out).not.toContain("X-701");
    });
  }
});

describe("S-070 AC7: a project named by a link to its folder", () => {
  for (const which of GATES) {
    it(`${which}: a repository in another user's folder above it is not used`, () => {
      const outer = join(tempDir(), "outer");
      repo("* text=auto\n", outer, "team/app");
      const link = join(tempDir(), "link");
      symlinkSync(join(outer, "team/app"), link);
      const today = gate("check dod", link, {}, ["--import", PRELOAD], tempDir());
      expect(today.code, today.out).toBe(0);
      const owners = { S070_OWNERS: `${OTHER_USER} ${outer}` };
      const r = gate(which, link, owners, ["--import", PRELOAD], tempDir());
      expect(r.code, r.out).toBe(FAILED[which]);
      expect(r.out).toContain("not a git repository");
    });
  }
});
