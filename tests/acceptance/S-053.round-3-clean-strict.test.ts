// Strict tests for S-053 (ADR 0008), written by the clean-context reviewer of PR #210, round 3.
// Locked oracle: do not edit while S-053 is in progress.
//
// AC1: the Stop hook runs the Definition of Done of `$CLAUDE_PROJECT_DIR`'s project, also when
// that project lies under another project's protected paths, and it blocks the stop, without
// hanging, when the input's `cwd` is in a project below a folder whose `.sprint/workflow.yaml` is
// a FIFO. AC3: for a story worked on the default branch (the merge base is HEAD), a commit that
// drops the fixtures from `oracle.protected_paths` and changes a shared locked fixture still
// blocks and names the fixture. The locked and earlier strict tests let through a hook that
// chooses `$CLAUDE_PROJECT_DIR`'s project through the protected-paths filter, one that opens the
// workflow files above the `cwd`'s project without checking that they are regular files, and one
// that reads the protected paths at HEAD only once the base has moved before the spec commit.
//
// The AC3 test runs the plugin's own Stop hook command from plugin/hooks/hooks.json; the AC1
// tests run this repository's built CLI directly so that a hung hook can be killed. No model, no
// network; git runs without system or user config.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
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

const OWN = "tests/acceptance/S-501.alpha.txt";
const BETA = "tests/acceptance/S-502.beta.txt";
const SHARED = "tests/fixtures/locked/common/data.txt";
const BOTH = ["tests/acceptance/**", "tests/fixtures/locked/**"];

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

function workflow(paths: string[], command = "node -e 0"): string {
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
    `      - ${JSON.stringify(command)}`,
    "oracle:",
    "  protected_paths:",
    ...paths.map((p) => `    - ${JSON.stringify(p)}`),
    "",
  ].join("\n");
}

/** A `.sprint/` with no story in progress at `dir`, folders that only the owner can write. */
function idle(dir: string): string {
  write(dir, ".sprint/workflow.yaml", workflow(BOTH));
  mkdirSync(join(dir, ".sprint", "stories"), { recursive: true });
  for (const d of [dir, join(dir, ".sprint")]) chmodSync(d, 0o755);
  return dir;
}

/** A git project at `dir` whose story S-601 is in progress, locked, and fails its DoD. */
function failing(dir: string): string {
  mkdirSync(dir, { recursive: true });
  write(dir, ".gitignore", ".sprint/ledger.jsonl\nran.txt\n");
  write(dir, ".sprint/epics/E1.md", "---\nid: E1\ntitle: Fixture epic\nstories: [S-601]\n---\n");
  write(dir, ".sprint/stories/S-601.md", story("S-601", "specified"));
  write(dir, ".sprint/workflow.yaml", workflow(BOTH, "node tools/fail.mjs"));
  write(
    dir,
    "tools/fail.mjs",
    'import { writeFileSync } from "node:fs";\nwriteFileSync("ran.txt", "ran\\n");\nprocess.exit(1);\n',
  );
  git(dir, "init", "-q", "-b", "main");
  commitAll(dir, "chore: base");
  write(dir, "tests/acceptance/S-601.alpha.txt", "alpha locked\n");
  commitAll(dir, "test(S-601): lock acceptance tests");
  write(dir, ".sprint/stories/S-601.md", story("S-601", "in_progress"));
  commitAll(dir, "chore(S-601): start");
  return dir;
}

/** This repository's Stop hook, run directly, with `anchor` as $CLAUDE_PROJECT_DIR. */
function stopCli(anchor: string, cwd: string) {
  const input = { session_id: "fixture-session", cwd, hook_event_name: "Stop" };
  const r = spawnSync(process.execPath, [CLI, "hook", "stop"], {
    cwd: anchor,
    env: {
      PATH: [NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
      HOME: tempDir("spl-s053-c3-home-"),
      CLAUDE_PROJECT_DIR: anchor,
      ...GIT_ENV,
    },
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 30_000,
    killSignal: "SIGKILL",
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const out = (r: { stdout: string; stderr: string }) => `${r.stdout}\n${r.stderr}`;

describe("S-053 AC1 (clean, round 3): $CLAUDE_PROJECT_DIR's project is always judged", () => {
  it("a launch project under another project's protected paths still runs its failing DoD", () => {
    const outer = idle(tempDir("spl-s053-c3-outer-"));
    const anchor = failing(join(outer, "tests", "fixtures", "locked", "S-900", "proj"));
    const elsewhere = idle(tempDir("spl-s053-c3-cwd-"));
    const r = stopCli(anchor, elsewhere);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain("S-601");
    expect(existsSync(join(anchor, "ran.txt"))).toBe(true);
  });

  it("a cwd below a folder whose workflow.yaml is a FIFO blocks the stop without hanging", () => {
    const anchor = failing(join(tempDir("spl-s053-c3-anchor-"), "proj"));
    const outer = tempDir("spl-s053-c3-fifo-");
    mkdirSync(join(outer, ".sprint"));
    chmodSync(outer, 0o755);
    chmodSync(join(outer, ".sprint"), 0o755);
    const fifo = spawnSync("mkfifo", [join(outer, ".sprint", "workflow.yaml")]);
    expect(fifo.status, String(fifo.stderr)).toBe(0);
    const inner = idle(join(outer, "sub"));
    const r = stopCli(anchor, inner);
    expect(r.code, out(r)).toBe(2);
  });
});

/** The plugin's Stop hook command from hooks.json, with `dir` as cwd and $CLAUDE_PROJECT_DIR. */
function stop(dir: string) {
  const config = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
    hooks: Record<string, { hooks: { command?: string; args?: string[] }[] }[]>;
  };
  const hooks = (config.hooks.Stop ?? []).flatMap((e) => e.hooks);
  expect(hooks.length, "Stop hooks").toBe(1);
  const hook = hooks[0] as { command?: string; args?: string[] };
  const pluginRoot = join(ROOT, "plugin");
  const sub = (s: string) => s.replaceAll(PLACEHOLDER, pluginRoot);
  const [file, args] =
    hook.args !== undefined
      ? [sub(hook.command ?? ""), hook.args.map(sub)]
      : ["sh", ["-c", sub(hook.command ?? "")]];
  const bin = tempDir("spl-s053-c3-bin-");
  writeFileSync(
    join(bin, "spl"),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} "$@"\n`,
  );
  chmodSync(join(bin, "spl"), 0o755);
  const input = { session_id: "fixture-session", cwd: dir, hook_event_name: "Stop" };
  const r = spawnSync(file, args, {
    cwd: dir,
    env: {
      PATH: [bin, NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
      HOME: tempDir("spl-s053-c3-home-"),
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PROJECT_DIR: dir,
      ...GIT_ENV,
    },
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 120_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

describe("S-053 AC3 (clean, round 3): a story worked on the default branch", () => {
  it("a commit that drops the fixtures from the protected paths still names the shared fixture", () => {
    const dir = tempDir("spl-s053-c3-main-");
    write(dir, ".gitignore", ".sprint/ledger.jsonl\n");
    write(
      dir,
      ".sprint/epics/E1.md",
      "---\nid: E1\ntitle: Fixture epic\nstories: [S-501, S-502]\n---\n",
    );
    for (const id of ["S-501", "S-502"])
      write(dir, `.sprint/stories/${id}.md`, story(id, "specified"));
    write(dir, ".sprint/workflow.yaml", workflow(BOTH));
    write(dir, "src/app.txt", "app\n");
    git(dir, "init", "-q", "-b", "main");
    commitAll(dir, "chore: base");
    write(dir, BETA, "beta locked\n");
    write(dir, SHARED, "shared data\n");
    commitAll(dir, "test(S-502): lock acceptance tests and a shared fixture");
    write(dir, OWN, "alpha locked\n");
    commitAll(dir, "test(S-501): lock acceptance tests");
    write(dir, ".sprint/stories/S-501.md", story("S-501", "in_progress"));
    commitAll(dir, "chore(S-501): start");
    write(dir, ".sprint/workflow.yaml", workflow(["tests/acceptance/**"]));
    write(dir, SHARED, "shared weakened\n");
    commitAll(dir, "feat(S-501): work");
    const r = stop(dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(SHARED);
    expect(r.stderr).not.toContain(OWN);
  });
});
