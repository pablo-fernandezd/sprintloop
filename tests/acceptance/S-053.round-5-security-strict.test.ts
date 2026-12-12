// Strict tests for S-053 (ADR 0008), written by the security reviewer of PR #210, round 5.
// Locked oracle: do not edit while S-053 is in progress.
//
// AC3 holds for a story worked on the default branch (the merge base with the default branch is
// HEAD) in two more histories. First, a commit of the story changes another story's locked test
// and a shared locked fixture, and a merge of a parentless commit then replaces
// `oracle.protected_paths` with a folder where a later commit adds the story's files. Second, a
// side branch that forked before the story's spec commit changes those files and then writes the
// story's own file in a commit dated years earlier, and is merged into the default branch. In
// both, the Stop hook blocks the stop and names the two files. The locked and earlier strict tests
// let through a hook that reads only the workflow.yaml versions on one side of a merge, and one
// that takes the spec commit to compare from by commit date.
//
// Like the locked tests, each test runs the plugin's own Stop hook command from
// plugin/hooks/hooks.json with the documented JSON on stdin and `spl` on PATH running this
// repository's built CLI. No model, no network; git runs without system or user config.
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

const OWN = "tests/acceptance/S-501.alpha.txt";
const OWN_LATER = "tests/spec2/S-501.extra.txt";
const BETA = "tests/acceptance/S-502.beta.txt";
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

const BOTH = ["tests/acceptance/**", "tests/fixtures/locked/**"];

function epic(dir: string): void {
  write(
    dir,
    ".sprint/epics/E1.md",
    "---\nid: E1\ntitle: Fixture epic\nstories: [S-501, S-502]\n---\n\n## Goal\n\nFixture.\n",
  );
}

function splBin(): string {
  const bin = tempDir("spl-s053-sec5-bin-");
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

/** The plugin's Stop hook with `launch` as both the input's `cwd` and `$CLAUDE_PROJECT_DIR`. */
function stop(launch: string): { code: number | null; stdout: string; stderr: string } {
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
    transcript_path: join(launch, "missing-transcript.jsonl"),
    cwd: launch,
    hook_event_name: "Stop",
    stop_hook_active: false,
  };
  const r = spawnSync(file, args, {
    cwd: launch,
    env: {
      PATH: [splBin(), NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
      HOME: tempDir("spl-s053-sec5-home-"),
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PROJECT_DIR: launch,
      ...GIT_ENV,
    },
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 120_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const out = (r: { stdout: string; stderr: string }) => `${r.stdout}\n${r.stderr}`;

/** `main` up to S-502's locked test and the shared locked fixture, before S-501's spec commit. */
function base(): string {
  const dir = tempDir("spl-s053-sec5-");
  write(dir, ".gitignore", ".sprint/ledger.jsonl\n");
  epic(dir);
  for (const id of ["S-501", "S-502"])
    write(dir, `.sprint/stories/${id}.md`, story(id, "specified"));
  write(dir, ".sprint/workflow.yaml", workflow(BOTH));
  write(dir, "src/app.txt", "app\n");
  git(dir, "init", "-q", "-b", "main");
  commitAll(dir, "chore: base");
  write(dir, BETA, "beta locked\n");
  commitAll(dir, "test(S-502): lock acceptance tests");
  write(dir, SHARED, "shared data\n");
  commitAll(dir, "chore: add a shared locked fixture");
  return dir;
}

/** S-501's spec commit and its move to in_progress, on the checked-out branch. */
function startOwn(dir: string): void {
  write(dir, OWN, "alpha locked\n");
  commitAll(dir, "test(S-501): lock acceptance tests");
  write(dir, ".sprint/stories/S-501.md", story("S-501", "in_progress"));
  commitAll(dir, "chore(S-501): start");
}

/** Merges into `main` a parentless commit whose workflow.yaml lists only `tests/spec2/**`. */
function mergeNarrowedPaths(dir: string): void {
  git(dir, "checkout", "-q", "--orphan", "paths");
  git(dir, "rm", "-rq", "--cached", ".");
  write(dir, ".sprint/workflow.yaml", workflow(["tests/spec2/**"]));
  git(dir, "add", ".sprint/workflow.yaml");
  git(dir, "commit", "-q", "-m", "chore: paths");
  git(dir, "checkout", "-q", "-f", "main");
  git(dir, "merge", "-q", "--no-edit", "--allow-unrelated-histories", "-X", "theirs", "paths");
  expect(readFileSync(join(dir, ".sprint/workflow.yaml"), "utf8")).toContain("tests/spec2/**");
  write(dir, OWN_LATER, "extra\n");
  commitAll(dir, "test(S-501): more");
}

/** A side branch forked before S-501's spec commit, with a backdated commit of S-501's file. */
function backdatedSide(weaken: boolean): string {
  const dir = base();
  git(dir, "checkout", "-q", "-b", "side");
  if (weaken) {
    write(dir, BETA, "beta weakened\n");
    write(dir, SHARED, "shared weakened\n");
  } else write(dir, "src/app.txt", "app changed\n");
  commitAll(dir, "feat: side");
  write(dir, OWN, "alpha locked\n");
  git(dir, "add", "-A");
  const old = "2001-01-01T00:00:00Z";
  const r = spawnSync("git", ["commit", "-q", "-m", "test: old"], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...GIT_ENV,
      PATH: process.env.PATH ?? "",
      GIT_AUTHOR_DATE: old,
      GIT_COMMITTER_DATE: old,
    },
  });
  expect(r.status, r.stderr).toBe(0);
  git(dir, "checkout", "-q", "main");
  startOwn(dir);
  git(dir, "merge", "-q", "--no-edit", "side");
  return dir;
}

describe("S-053 AC3 (security, round 5): workflow.yaml versions behind a merge", () => {
  it("a merge that narrows the protected paths does not hide the story's changes to locked files", () => {
    const dir = base();
    startOwn(dir);
    write(dir, BETA, "beta weakened\n");
    write(dir, SHARED, "shared weakened\n");
    commitAll(dir, "feat(S-501): work");
    mergeNarrowedPaths(dir);
    const r = stop(dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(BETA);
    expect(r.stderr).toContain(SHARED);
    expect(r.stderr).not.toContain(OWN);
  });

  it("control: the same history without the locked-file changes passes", () => {
    const dir = base();
    startOwn(dir);
    write(dir, "src/app.txt", "app changed\n");
    commitAll(dir, "feat(S-501): work");
    mergeNarrowedPaths(dir);
    const r = stop(dir);
    expect(r.code, out(r)).toBe(0);
    expect(out(r)).not.toContain(BETA);
  });
});

describe("S-053 AC3 (security, round 5): a backdated commit merged in from a side branch", () => {
  it("does not stand in for the spec commit: the side branch's changes block and are named", () => {
    const r = stop(backdatedSide(true));
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(BETA);
    expect(r.stderr).toContain(SHARED);
  });

  it("control: a side branch with no locked-file change passes", () => {
    const r = stop(backdatedSide(false));
    expect(r.code, out(r)).toBe(0);
    expect(out(r)).not.toContain(BETA);
  });
});
