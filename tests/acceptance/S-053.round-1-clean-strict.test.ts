// Strict acceptance tests for S-053, written by the clean-context reviewer of PR #210 (round 1)
// under ADR 0008. They assert only what AC1 and AC3 already require, and kill two mutants that
// the locked file lets through:
// - the Stop hook judges other stories' locked files with the branch's protected paths only, so
//   a branch that drops a folder from `oracle.protected_paths` also unlocks it (AC3);
// - the Stop hook skips the project at the input's cwd when a story file there cannot be read,
//   so a failing Definition of Done there lets the stop through (AC1).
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
const SHARED = "tests/fixtures/locked/common/data.txt";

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

function commitAll(dir: string, message: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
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

const PATHS = ["tests/acceptance/**", "tests/fixtures/locked/**"];

function workflow(commands: string[], paths = PATHS): string {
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
    ...commands.map((c) => `      - ${JSON.stringify(c)}`),
    "oracle:",
    "  protected_paths:",
    ...paths.map((p) => `    - ${JSON.stringify(p)}`),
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

/** On `main`: S-402's spec commit and a shared fixture; with `story`, S-401 started on `s-401`. */
function project(commands: string[], startStory = true): string {
  const dir = tempDir("spl-s053s-proj-");
  write(dir, ".gitignore", "run.log\n.sprint/ledger.jsonl\n");
  write(
    dir,
    ".sprint/epics/E1.md",
    "---\nid: E1\ntitle: Fixture epic\nstories: [S-401, S-402]\n---\n\n## Goal\n\nFixture.\n",
  );
  for (const id of ["S-401", "S-402"])
    write(dir, `.sprint/stories/${id}.md`, story(id, "specified"));
  write(dir, ".sprint/workflow.yaml", workflow(commands));
  write(dir, "tools/step.mjs", STEP);
  write(dir, "src/app.txt", "app\n");
  git(dir, "init", "-q", "-b", "main");
  commitAll(dir, "chore: base");
  write(dir, BETA, "beta locked\n");
  commitAll(dir, "test(S-402): lock acceptance tests");
  write(dir, SHARED, "shared data\n");
  commitAll(dir, "chore: add a shared locked fixture");
  if (startStory) {
    git(dir, "checkout", "-q", "-b", "s-401");
    write(dir, OWN, "alpha locked\n");
    commitAll(dir, "test(S-401): lock acceptance tests");
    write(dir, ".sprint/stories/S-401.md", story("S-401", "in_progress"));
    commitAll(dir, "chore(S-401): start");
  }
  return dir;
}

function splBin(): string {
  const bin = tempDir("spl-s053s-bin-");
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

/** Runs hooks.json's only Stop command with `cwd` in the input and `projectDir` as the anchor. */
function stop(projectDir: string, cwd: string): { code: number | null; out: string } {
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
    transcript_path: join(projectDir, "missing-transcript.jsonl"),
    cwd,
    hook_event_name: "Stop",
    stop_hook_active: false,
  };
  const r = spawnSync(file, args, {
    cwd: projectDir,
    env: {
      PATH: [splBin(), NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
      HOME: tempDir("spl-s053s-home-"),
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PROJECT_DIR: projectDir,
      ...GIT_ENV,
    },
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 120_000,
  });
  return { code: r.status, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

describe("S-053 AC3 (strict): the default branch's protected paths stay locked", () => {
  it("a branch that drops tests/fixtures/locked/** from protected_paths and changes the shared fixture is blocked", () => {
    const dir = project(["node tools/step.mjs amber 0"]);
    write(
      dir,
      ".sprint/workflow.yaml",
      workflow(["node tools/step.mjs amber 0"], ["tests/acceptance/**"]),
    );
    write(dir, SHARED, "shared weakened\n");
    commitAll(dir, "feat(S-401): work");
    const r = stop(dir, dir);
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain(SHARED);
  });
});

describe("S-053 AC1 (strict): the cwd's project is not skipped", () => {
  it("a failing DoD in the cwd's project blocks even when another story file there cannot be read", () => {
    const anchor = project(["node tools/step.mjs birch 0"], false);
    const other = project(["node tools/step.mjs cedar 1"]);
    write(other, ".sprint/stories/S-404.md", "---\nid: S-404\nstatus: [\n---\n");
    const r = stop(anchor, other);
    expect(r.code, r.out).toBe(2);
  });
});
