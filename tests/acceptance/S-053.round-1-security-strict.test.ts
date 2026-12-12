// Strict tests for S-053 (ADR 0008), written by the security reviewer of PR #210, round 1.
// Locked oracle: do not edit while S-053 is in progress.
//
// AC3 names any file under the oracle's protected paths that the branch changed and that is not
// the story's own. The protected paths are the default branch's as well as the branch's: a branch
// whose workflow.yaml drops a protected path still changes a locked file when it edits one there.
// The locked tests let through a Stop hook that reads only the work tree's protected paths.
// An approved exception (ADR 0010) covers the change its record names, made by its commit: the
// locked tests also let through a hook that allows the same bytes from any later commit.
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

function workflow(paths: string[]): string {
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
    `      - ${JSON.stringify("node -e 0")}`,
    "oracle:",
    "  protected_paths:",
    ...paths.map((p) => `    - ${JSON.stringify(p)}`),
    "",
  ].join("\n");
}

const BOTH = ["tests/acceptance/**", "tests/fixtures/locked/**"];

/** `main`: S-502's spec commit and a shared locked fixture; `s-501`: S-501's spec, in progress. */
function project(): string {
  const dir = tempDir("spl-s053-sec-");
  write(dir, ".gitignore", ".sprint/ledger.jsonl\n");
  write(
    dir,
    ".sprint/epics/E1.md",
    "---\nid: E1\ntitle: Fixture epic\nstories: [S-501, S-502]\n---\n\n## Goal\n\nFixture.\n",
  );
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
  git(dir, "checkout", "-q", "-b", "s-501");
  write(dir, OWN, "alpha locked\n");
  commitAll(dir, "test(S-501): lock acceptance tests");
  write(dir, ".sprint/stories/S-501.md", story("S-501", "in_progress"));
  commitAll(dir, "chore(S-501): start");
  return dir;
}

function splBin(): string {
  const bin = tempDir("spl-s053-sec-bin-");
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

function stop(projectDir: string): { code: number | null; stdout: string; stderr: string } {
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
    cwd: projectDir,
    hook_event_name: "Stop",
    stop_hook_active: false,
  };
  const r = spawnSync(file, args, {
    cwd: projectDir,
    env: {
      PATH: [splBin(), NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
      HOME: tempDir("spl-s053-sec-home-"),
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PROJECT_DIR: projectDir,
      ...GIT_ENV,
    },
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 120_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

describe("S-053 AC3 (security, round 1): protected paths and approved exceptions", () => {
  it("a commit that drops a protected path and edits the shared fixture there still blocks", () => {
    const dir = project();
    write(dir, ".sprint/workflow.yaml", workflow(["tests/acceptance/**"]));
    write(dir, SHARED, "shared weakened\n");
    commitAll(dir, "feat(S-501): work");
    const r = stop(dir);
    expect(r.code, `${r.stdout}\n${r.stderr}`).toBe(2);
    expect(r.stderr).toContain(SHARED);
  });

  it("the same with the protected path dropped only in the work tree", () => {
    const dir = project();
    write(dir, SHARED, "shared weakened\n");
    commitAll(dir, "feat(S-501): work");
    write(dir, ".sprint/workflow.yaml", workflow(["tests/acceptance/**"]));
    const r = stop(dir);
    expect(r.code, `${r.stdout}\n${r.stderr}`).toBe(2);
    expect(r.stderr).toContain(SHARED);
  });

  it("an approved exception covers its own commit only: the same bytes written again on the branch block", () => {
    // On main: commit C changes the shared fixture, X-001 approves C for S-501, then main moves on.
    const dir = project();
    git(dir, "checkout", "-q", "main");
    write(dir, SHARED, "shared approved\n");
    commitAll(dir, "test(S-501): adjust the shared fixture as approved");
    const approved = git(dir, "rev-parse", "HEAD").trim();
    write(
      dir,
      ".sprint/exceptions/X-001.md",
      [
        "---",
        "id: X-001",
        "story: S-501",
        "rule: oracle_lock",
        "case:",
        `  commit: ${approved}`,
        "  files:",
        `    - ${SHARED}`,
        "approved_by: Fixture Maintainer",
        "approved_on: 2026-01-02",
        "approved_in: https://example.invalid/approval",
        "---",
        "",
        "Approved for the fixture.",
        "",
      ].join("\n"),
    );
    commitAll(dir, "chore: record X-001");
    write(dir, SHARED, "shared data, later\n");
    commitAll(dir, "chore: update the shared fixture");
    git(dir, "checkout", "-q", "s-501");
    git(dir, "merge", "-q", "--no-edit", "main");
    // The branch writes the approved bytes again, in a commit that no record names.
    write(dir, SHARED, "shared approved\n");
    commitAll(dir, "feat(S-501): work");
    const r = stop(dir);
    expect(r.code, `${r.stdout}\n${r.stderr}`).toBe(2);
    expect(r.stderr).toContain(SHARED);
  });

  it("control: with both paths kept, the stop passes when nothing else changed", () => {
    const dir = project();
    write(dir, "src/app.txt", "app changed\n");
    commitAll(dir, "feat(S-501): work");
    const r = stop(dir);
    expect(r.code, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(`${r.stdout}\n${r.stderr}`).not.toContain(SHARED);
  });
});
