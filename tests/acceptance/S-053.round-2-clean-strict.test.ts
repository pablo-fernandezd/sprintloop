// Strict acceptance tests for S-053, written by the clean-context reviewer of PR #210 (round 2)
// under ADR 0008. They assert only what AC3 already requires, and kill mutants that the locked
// file and the round 1 strict files let through:
// - the Stop hook compares from HEAD when the merge base with the default branch is HEAD (a
//   story worked on the default branch), or from the newest commit that touches the story's
//   locked files instead of its spec commit, so a commit after the spec commit that changes
//   another story's locked test passes;
// - with two stories in progress there, it compares from one story's spec commit only;
// - an approved exception on the default branch does not cover the deletion of a shared fixture.
//
// Each test runs the plugin's own Stop hook command from plugin/hooks/hooks.json, with JSON on
// stdin and `spl` on PATH running this repository's built CLI. No model is involved, and git
// runs with the system and user config switched off.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const HOOKS_JSON = join(ROOT, "plugin", "hooks", "hooks.json");
const NODE_DIR = dirname(process.execPath);
const PLACEHOLDER = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");

const OWN = "tests/acceptance/S-401.alpha.txt";
const BETA = "tests/acceptance/S-402.beta.txt";
const GAMMA = "tests/acceptance/S-403.gamma.txt";
const SHARED = "tests/fixtures/locked/common/data.txt";
const STRENGTHEN = (id: string) =>
  `test(${id}): strengthen the oracle with reviewer-written acceptance tests`;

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

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function write(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

function commitAll(dir: string, message: string): string {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD").trim();
}

function story(id: string, status: string): string {
  return [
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
    "- **AC1.** Given a fixture, When it is checked, Then the hooks decide.",
    "",
  ].join("\n");
}

function workflow(): string {
  return [
    "version: 1",
    "states:",
    "  - id: specified",
    "  - id: in_progress",
    "  - id: verified",
    "  - id: merged",
    "transitions:",
    "  - { from: specified, to: in_progress, gates: [] }",
    "  - { from: in_progress, to: verified, gates: [dod_local] }",
    "  - { from: verified, to: merged, gates: [] }",
    "gates:",
    "  dod_local:",
    "    description: Fixture Definition of Done.",
    "    commands:",
    '      - "node tools/step.mjs amber 0"',
    "oracle:",
    "  protected_paths:",
    '    - "tests/acceptance/**"',
    '    - "tests/fixtures/locked/**"',
    "",
  ].join("\n");
}

const STEP = [
  "import { appendFileSync } from 'node:fs';",
  "const [label = 'step', code = '0'] = process.argv.slice(2);",
  "appendFileSync('run.log', label + '\\n');",
  "if (code !== '0') console.error(label + ' exited ' + code);",
  "process.exit(Number(code));",
  "",
].join("\n");

/** On `main`, the default branch: a base commit, S-402's spec commit and a shared fixture. */
function project(): string {
  const dir = tempDir("spl-s053r2-proj-");
  write(dir, ".gitignore", "run.log\n.sprint/ledger.jsonl\n");
  write(
    dir,
    ".sprint/epics/E1.md",
    "---\nid: E1\ntitle: Fixture epic\nstories: [S-401, S-402, S-403]\n---\n\n## Goal\n\nFixture.\n",
  );
  for (const id of ["S-401", "S-402", "S-403"]) {
    write(dir, `.sprint/stories/${id}.md`, story(id, "specified"));
  }
  write(dir, ".sprint/workflow.yaml", workflow());
  write(dir, "tools/step.mjs", STEP);
  write(dir, "src/app.txt", "app\n");
  git(dir, "init", "-q", "-b", "main");
  commitAll(dir, "chore: base");
  write(dir, BETA, "beta locked\n");
  commitAll(dir, "test(S-402): lock acceptance tests");
  write(dir, SHARED, "shared data\n");
  commitAll(dir, "chore: add a shared locked fixture");
  return dir;
}

/** On the current branch: the story's spec commit (`file`), then the story in progress. */
function startStory(dir: string, id: string, file: string): void {
  write(dir, file, `${id} locked\n`);
  commitAll(dir, `test(${id}): lock acceptance tests`);
  write(dir, `.sprint/stories/${id}.md`, story(id, "in_progress"));
  commitAll(dir, `chore(${id}): start`);
}

function exceptionRecord(storyId: string, commit: string, files: string[]): string {
  return [
    "---",
    "id: X-001",
    `story: ${storyId}`,
    "rule: oracle_lock",
    "case:",
    `  commit: ${commit}`,
    "  files:",
    ...files.map((f) => `    - ${f}`),
    "approved_by: Fixture Maintainer",
    "approved_on: 2026-01-02",
    "approved_in: https://example.invalid/approval",
    "---",
    "",
    "Approved for the fixture.",
    "",
  ].join("\n");
}

function splBin(): string {
  const bin = tempDir("spl-s053r2-bin-");
  writeFileSync(
    join(bin, "spl"),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} "$@"\n`,
  );
  chmodSync(join(bin, "spl"), 0o755);
  return bin;
}

interface HookCommand {
  type: string;
  command?: string;
  args?: string[];
}

/** Runs hooks.json's only Stop command, with the project as the input's cwd and the anchor. */
function stop(dir: string): { code: number | null; out: string } {
  const config = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
    hooks: Record<string, { hooks: HookCommand[] }[]>;
  };
  const hooks = (config.hooks.Stop ?? []).flatMap((e) => e.hooks);
  expect(hooks.length, "Stop hooks").toBe(1);
  const hook = hooks[0] as HookCommand;
  const pluginRoot = join(ROOT, "plugin");
  const sub = (s: string) => s.replaceAll(PLACEHOLDER, pluginRoot);
  const [file, args] =
    hook.args !== undefined
      ? [sub(hook.command ?? ""), hook.args.map(sub)]
      : ["sh", ["-c", sub(hook.command ?? "")]];
  const input = {
    session_id: "fixture-session",
    transcript_path: join(dir, "missing-transcript.jsonl"),
    cwd: dir,
    hook_event_name: "Stop",
    stop_hook_active: false,
  };
  const r = spawnSync(file, args, {
    cwd: dir,
    env: {
      PATH: [splBin(), NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
      HOME: tempDir("spl-s053r2-home-"),
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PROJECT_DIR: dir,
      ...GIT_ENV,
    },
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 120_000,
  });
  return { code: r.status, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

describe("S-053 AC3 (strict): a story worked on the default branch itself", () => {
  it("a commit after the spec commit that changes another story's locked test blocks, also after an own strengthen commit", () => {
    const dir = project();
    startStory(dir, "S-401", OWN);
    write(dir, BETA, "beta weakened\n");
    commitAll(dir, "feat(S-401): work");
    write(dir, "tests/acceptance/S-401.alpha-strict.test.ts", "strict\n");
    commitAll(dir, STRENGTHEN("S-401"));
    const r = stop(dir);
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain(BETA);
  });

  it("two stories in progress: a change between their spec commits blocks", () => {
    const dir = project();
    startStory(dir, "S-403", GAMMA);
    write(dir, BETA, "beta weakened\n");
    commitAll(dir, "feat(S-403): work");
    startStory(dir, "S-401", OWN);
    const r = stop(dir);
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain(BETA);
  });
});

describe("S-053 AC3 (strict): an approved exception covers a deletion", () => {
  it("the deletion of a shared fixture that an approved exception on the default branch covers passes", () => {
    const dir = project();
    git(dir, "checkout", "-q", "-b", "s-401");
    startStory(dir, "S-401", OWN);
    rmSync(join(dir, SHARED));
    const commit = commitAll(dir, "test(S-401): drop the shared fixture as approved");
    const before = stop(dir);
    expect(before.code, before.out).toBe(2);
    expect(before.out).toContain(SHARED);
    git(dir, "checkout", "-q", "main");
    write(dir, ".sprint/exceptions/X-001.md", exceptionRecord("S-401", commit, [SHARED]));
    commitAll(dir, "chore: record X-001");
    git(dir, "checkout", "-q", "s-401");
    git(dir, "merge", "-q", "--no-edit", "main");
    const r = stop(dir);
    expect(r.code, r.out).toBe(0);
  });
});
