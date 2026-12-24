// Acceptance tests for S-053: the Stop and SessionEnd hooks judge the checkout being written, and
// the Stop hook checks every locked file, not only the story's own.
// Locked oracle: do not edit while S-053 is in progress.
//
// Each test runs the plugin's own hook command from plugin/hooks/hooks.json (spl-hook.sh), as
// Claude Code would, with the documented JSON on stdin and `spl` on PATH running this
// repository's built CLI. No model is involved, so nothing leaves the machine. Git runs with the
// system and user config switched off and a fixed identity.
//
// The fixture project is written per test: stories S-401, S-402 and S-403, a shared locked
// fixture that belongs to no story, and DoD commands `node tools/step.mjs <label> <code>` that
// append <label> to run.log in the project they run in. The default branch is `main`; the story
// branch `s-401` has S-401's spec commit and S-401 in_progress.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const HOOKS_JSON = join(ROOT, "plugin", "hooks", "hooks.json");
const NODE_DIR = dirname(process.execPath);
const PLACEHOLDER = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");

const OWN = "tests/acceptance/S-401.alpha.txt";
const BETA = "tests/acceptance/S-402.beta.txt";
const GAMMA = "tests/acceptance/S-403.gamma.txt";
const GAMMA_CASE = "tests/fixtures/locked/S-403/case/in.txt";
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

const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");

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

function workflow(
  commands: string[],
  paths = '    - "tests/acceptance/**"\n    - "tests/fixtures/locked/**"\n',
) {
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
    paths.trimEnd(),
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

function setStatus(dir: string, id: string, status: string): void {
  write(dir, `.sprint/stories/${id}.md`, story(id, status));
}

function setCommands(dir: string, commands: string[]): void {
  write(dir, ".sprint/workflow.yaml", workflow(commands));
}

interface ProjectOptions {
  /** The default branch's name; `master` leaves the repository without one. */
  branch?: string;
  /** DoD commands on the story branch. */
  commands?: string[];
  /** Commit S-401's spec commit and in_progress status on `s-401` (default true). */
  storyBranch?: boolean;
}

/**
 * A project at a new temp folder: on the default branch a base commit, the spec commits of S-402
 * and S-403 and the shared fixture; then, on `s-401`, S-401's spec commit and its move to
 * in_progress (both committed).
 */
function project(options: ProjectOptions = {}): string {
  const { branch = "main", commands = ["node tools/step.mjs amber 0"] } = options;
  const dir = tempDir("spl-s053-proj-");
  write(dir, ".gitignore", "run.log\n.sprint/ledger.jsonl\n");
  write(
    dir,
    ".sprint/epics/E1.md",
    "---\nid: E1\ntitle: Fixture epic\nstories: [S-401, S-402, S-403]\n---\n\n## Goal\n\nFixture.\n",
  );
  for (const id of ["S-401", "S-402", "S-403"]) setStatus(dir, id, "specified");
  setCommands(dir, commands);
  write(dir, "tools/step.mjs", STEP);
  write(dir, "src/app.txt", "app\n");
  git(dir, "init", "-q", "-b", branch);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: base");
  write(dir, BETA, "beta locked\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "test(S-402): lock acceptance tests");
  write(dir, GAMMA, "gamma locked\n");
  write(dir, GAMMA_CASE, "gamma case\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "test(S-403): lock acceptance tests");
  write(dir, SHARED, "shared data\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: add a shared locked fixture");
  if (options.storyBranch !== false) startStory(dir);
  return dir;
}

/** On a new branch `s-401`: S-401's spec commit, then S-401 in_progress. */
function startStory(dir: string): void {
  git(dir, "checkout", "-q", "-b", "s-401");
  write(dir, OWN, "alpha locked\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "test(S-401): lock acceptance tests");
  setStatus(dir, "S-401", "in_progress");
  git(dir, "commit", "-q", "-am", "chore(S-401): start");
}

function commitAll(dir: string, message: string): string {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD").trim();
}

/** An approved oracle_lock record on `main` for `storyId`, covering `files` of `commit`. */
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

/** A folder with an executable `spl` that runs this repository's built CLI. */
function splBin(): string {
  const bin = tempDir("spl-s053-bin-");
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

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the event's only command hook of hooks.json, with `input` on stdin. */
function runHook(
  event: "Stop" | "SessionEnd",
  input: Record<string, unknown>,
  options: { projectDir: string; spawnCwd?: string },
): Run {
  const config = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
    hooks: Record<string, { hooks: HookCommand[] }[]>;
  };
  const hooks = (config.hooks[event] ?? []).flatMap((e) => e.hooks);
  expect(hooks.length, `${event} hooks`).toBe(1);
  const hook = hooks[0] as HookCommand;
  const pluginRoot = join(ROOT, "plugin");
  const sub = (s: string) => s.replaceAll(PLACEHOLDER, pluginRoot);
  const [file, args] =
    hook.args !== undefined
      ? [sub(hook.command ?? ""), hook.args.map(sub)]
      : ["sh", ["-c", sub(hook.command ?? "")]];
  const home = tempDir("spl-s053-home-");
  const r = spawnSync(file, args, {
    cwd: options.spawnCwd ?? options.projectDir,
    env: {
      PATH: [splBin(), NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
      HOME: home,
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PROJECT_DIR: options.projectDir,
      SPRINTLOOP_CHECKOUTS: clones.join(delimiter), // whose commands run is S-091's
      ...GIT_ENV,
    },
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 120_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function stop(projectDir: string, cwd: string, spawnCwd?: string): Run {
  const input = {
    session_id: "fixture-session",
    transcript_path: join(projectDir, "missing-transcript.jsonl"),
    cwd,
    hook_event_name: "Stop",
    stop_hook_active: false,
  };
  return runHook("Stop", input, { projectDir, ...(spawnCwd ? { spawnCwd } : {}) });
}

function sessionEnd(projectDir: string, cwd: string, sessionId: string): Run {
  const input = {
    session_id: sessionId,
    transcript_path: join(projectDir, "missing-transcript.jsonl"),
    cwd,
    hook_event_name: "SessionEnd",
    reason: "prompt_input_exit",
  };
  return runHook("SessionEnd", input, { projectDir });
}

function ranLog(dir: string): string[] {
  const file = join(dir, "run.log");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

function ledger(dir: string): Record<string, unknown>[] {
  const file = join(dir, ".sprint", "ledger.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

const out = (r: Run) => `${r.stdout}\n${r.stderr}`;

/** A project on `main` with no story in progress, used as $CLAUDE_PROJECT_DIR. */
function idleProject(label = "birch"): string {
  const dir = project({ storyBranch: false, commands: [`node tools/step.mjs ${label} 0`] });
  return dir;
}

/** A project used as $CLAUDE_PROJECT_DIR with S-402 in progress on its own branch. */
function busyProject(label: string, code = 0): string {
  const dir = project({ storyBranch: false });
  git(dir, "checkout", "-q", "-b", "s-402");
  setStatus(dir, "S-402", "in_progress");
  setCommands(dir, [`node tools/step.mjs ${label} ${code}`]);
  commitAll(dir, "chore(S-402): start");
  return dir;
}

/** The second clones, which the hooks' environment names as the person's own checkouts. */
const clones: string[] = [];

/** A second clone of `source`, on the story branch `s-401`, with DoD commands `commands`. */
function secondClone(source: string, commands: string[]): string {
  const dir = join(tempDir("spl-s053-clone-"), "copy");
  clones.push(dir);
  git(dirname(dir), "clone", "-q", "--no-hardlinks", source, dir);
  startStory(dir);
  setCommands(dir, commands);
  commitAll(dir, "chore(S-401): set the checks");
  return dir;
}

/** A git worktree of `source` on the story branch `s-401`, with DoD commands `commands`. */
function worktree(source: string, commands: string[]): string {
  const dir = join(tempDir("spl-s053-wt-"), "tree");
  git(source, "worktree", "add", "-q", "-b", "s-401", dir, "main");
  write(dir, OWN, "alpha locked\n");
  commitAll(dir, "test(S-401): lock acceptance tests");
  setStatus(dir, "S-401", "in_progress");
  setCommands(dir, commands);
  commitAll(dir, "chore(S-401): start");
  return dir;
}

// ---------------------------------------------------------------------------------------------

describe("S-053 AC1: the Stop hook runs the DoD of the project at the input's cwd too", () => {
  it("a git worktree of $CLAUDE_PROJECT_DIR's repository: its story's DoD runs there and blocks", () => {
    const main = idleProject();
    const tree = worktree(main, ["node tools/step.mjs cedar 1"]);
    const r = stop(main, join(tree, "src"));
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain("S-401");
    expect(r.stderr).toContain("cedar");
    expect(ranLog(tree)).toEqual(["cedar"]);
    expect(ranLog(main)).toEqual([]);
  });

  it("a second clone in another folder: its story's DoD runs, and the anchor's story's too", () => {
    const anchor = busyProject("delta");
    const source = idleProject();
    const clone = secondClone(source, ["node tools/step.mjs ember 1"]);
    const r = stop(anchor, clone);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain("S-401");
    expect(r.stderr).toContain("ember");
    expect(ranLog(clone)).toEqual(["ember"]);
    expect(ranLog(anchor)).toEqual(["delta"]);
    expect(ranLog(source)).toEqual([]);
  });

  it("the anchor's failing story still blocks when the cwd's project passes", () => {
    const anchor = busyProject("fennel", 1);
    const clone = secondClone(idleProject(), ["node tools/step.mjs grove 0"]);
    const r = stop(anchor, clone);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain("S-402");
    expect(r.stderr).toContain("fennel");
    expect(ranLog(clone)).toEqual(["grove"]);
    expect(ranLog(anchor)).toEqual(["fennel"]);
  });

  it("both projects pass: the stop is allowed, and each DoD ran once", () => {
    const anchor = busyProject("hazel");
    const clone = secondClone(idleProject(), ["node tools/step.mjs iris 0"]);
    const r = stop(anchor, join(clone, "src"));
    expect(r.code, out(r)).toBe(0);
    expect(ranLog(clone)).toEqual(["iris"]);
    expect(ranLog(anchor)).toEqual(["hazel"]);
  });

  it("a relative cwd is read from the hook's working directory", () => {
    const main = idleProject();
    const tree = worktree(main, ["node tools/step.mjs juniper 1"]);
    const r = stop(main, relative(main, join(tree, "src")), main);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain("juniper");
    expect(ranLog(tree)).toEqual(["juniper"]);
  });

  it("a cwd through a symlink is judged where the link leads", () => {
    const main = idleProject();
    const clone = secondClone(idleProject(), ["node tools/step.mjs kelp 1"]);
    const link = join(tempDir("spl-s053-link-"), "here");
    symlinkSync(join(clone, "src"), link);
    const r = stop(main, link);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain("kelp");
    expect(ranLog(clone)).toEqual(["kelp"]);
  });

  it("a cwd outside any project leaves only $CLAUDE_PROJECT_DIR's project", () => {
    const anchor = busyProject("laurel", 1);
    const outside = tempDir("spl-s053-outside-");
    const r = stop(anchor, outside);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain("laurel");
    expect(ranLog(anchor)).toEqual(["laurel"]);
  });

  it("a nested repository without .sprint/ inside the cwd's project: that project is judged", () => {
    const main = idleProject();
    const clone = secondClone(idleProject(), ["node tools/step.mjs maple 1"]);
    const nested = join(clone, "src", "vendor");
    mkdirSync(nested, { recursive: true });
    git(nested, "init", "-q", "-b", "main");
    const r = stop(main, nested);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain("maple");
    expect(ranLog(clone)).toEqual(["maple"]);
    expect(ranLog(nested)).toEqual([]);
  });
});

describe("S-053 AC2: SessionEnd writes to the cwd's project first", () => {
  it("a worktree: one line in the worktree's ledger with its story, none in the anchor's", () => {
    const main = idleProject();
    const tree = worktree(main, ["node tools/step.mjs nectar 0"]);
    const r = sessionEnd(main, join(tree, "src"), "session-wt");
    expect(r.code, out(r)).toBe(0);
    const lines = ledger(tree);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.session_id).toBe("session-wt");
    expect(lines[0]?.story).toBe("S-401");
    expect(ledger(main)).toEqual([]);
  });

  it("a second clone, with another story in progress at the anchor: the clone's story", () => {
    const anchor = busyProject("olive");
    const clone = secondClone(idleProject(), ["node tools/step.mjs pine 0"]);
    const r = sessionEnd(anchor, clone, "session-clone");
    expect(r.code, out(r)).toBe(0);
    const lines = ledger(clone);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.session_id).toBe("session-clone");
    expect(lines[0]?.story).toBe("S-401");
    expect(ledger(anchor)).toEqual([]);
  });

  it("a cwd outside any project: the line goes to $CLAUDE_PROJECT_DIR's project", () => {
    const anchor = busyProject("quince");
    const r = sessionEnd(anchor, tempDir("spl-s053-outside-"), "session-out");
    expect(r.code, out(r)).toBe(0);
    const lines = ledger(anchor);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.story).toBe("S-402");
  });
});

describe("S-053 AC3: the Stop hook blocks on another story's locked file", () => {
  it("a commit that changes another story's locked test blocks and names that file only", () => {
    const dir = project();
    write(dir, BETA, "beta weakened\n");
    commitAll(dir, "feat(S-401): work");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(BETA);
    expect(out(r)).not.toContain(GAMMA);
    expect(out(r)).not.toContain(SHARED);
    expect(out(r)).not.toContain(OWN);
    expect(ranLog(dir)).toEqual(["amber"]);
  });

  it("a commit that changes a shared locked fixture blocks and names it", () => {
    const dir = project();
    write(dir, SHARED, "shared weakened\n");
    commitAll(dir, "feat(S-401): work");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(SHARED);
    expect(out(r)).not.toContain(BETA);
  });

  it("a commit that deletes another story's fixture blocks and names it", () => {
    const dir = project();
    rmSync(join(dir, GAMMA_CASE));
    commitAll(dir, "feat(S-401): work");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(GAMMA_CASE);
  });

  it("a change reverted by a later commit still blocks (the branch's commits count)", () => {
    const dir = project();
    write(dir, GAMMA, "gamma weakened\n");
    commitAll(dir, "feat(S-401): work");
    write(dir, GAMMA, "gamma locked\n");
    commitAll(dir, "feat(S-401): more");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(GAMMA);
  });

  it("a staged change to another story's test blocks and names it", () => {
    const dir = project();
    write(dir, BETA, "beta staged\n");
    git(dir, "add", BETA);
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(BETA);
  });

  it("an unstaged change to a shared fixture and a new file in another story's folder block", () => {
    const dir = project();
    write(dir, SHARED, "shared edited\n");
    write(dir, "tests/fixtures/locked/S-403/case/extra.txt", "planted\n");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(SHARED);
    expect(r.stderr).toContain("tests/fixtures/locked/S-403/case/extra.txt");
  });

  it("in a second clone with origin/HEAD as the default branch, the change blocks", () => {
    const source = idleProject();
    const clone = secondClone(source, ["node tools/step.mjs amber 0"]);
    write(clone, BETA, "beta weakened\n");
    commitAll(clone, "feat(S-401): work");
    const r = stop(source, clone);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(BETA);
  });

  it("in a git worktree, the change blocks", () => {
    const main = idleProject();
    const tree = worktree(main, ["node tools/step.mjs amber 0"]);
    write(tree, SHARED, "shared weakened\n");
    commitAll(tree, "feat(S-401): work");
    const r = stop(main, tree);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(SHARED);
  });

  it("nothing else: the story's own spec commit, a later own strengthen commit and code pass", () => {
    const dir = project();
    write(dir, "tests/acceptance/S-401.alpha-strict.test.ts", "strict\n");
    commitAll(dir, STRENGTHEN("S-401"));
    write(dir, "src/app.txt", "app changed\n");
    commitAll(dir, "feat(S-401): work");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(0);
    expect(out(r)).not.toContain(OWN);
    expect(ranLog(dir)).toEqual(["amber"]);
  });

  it("files that came in by merging the default branch are not changes", () => {
    const dir = project();
    git(dir, "checkout", "-q", "main");
    write(dir, BETA, "beta updated on main\n");
    write(dir, SHARED, "shared updated on main\n");
    write(dir, "tests/acceptance/S-404.delta.txt", "delta locked\n");
    commitAll(dir, "test(S-404): lock acceptance tests, and update others on main");
    git(dir, "checkout", "-q", "s-401");
    git(dir, "merge", "-q", "--no-edit", "main");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(0);
    expect(out(r)).not.toContain(BETA);
    expect(out(r)).not.toContain(SHARED);
  });

  it("a strengthen commit (ADR 8) of another story passes", () => {
    const dir = project();
    write(dir, "tests/acceptance/S-402.beta-strict.test.ts", "strict\n");
    commitAll(dir, STRENGTHEN("S-402"));
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(0);
  });

  it("a commit with the strengthen subject that edits a locked file still blocks", () => {
    const dir = project();
    write(dir, BETA, "beta weakened\n");
    commitAll(dir, STRENGTHEN("S-402"));
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(BETA);
  });

  it("changes that an approved exception on the default branch covers pass (a test and a shared fixture)", () => {
    const dir = project();
    write(dir, BETA, "beta approved\n");
    write(dir, SHARED, "shared approved\n");
    const commit = commitAll(dir, "test(S-401): adjust locked files as approved");
    git(dir, "checkout", "-q", "main");
    write(dir, ".sprint/exceptions/X-001.md", exceptionRecord("S-401", commit, [BETA, SHARED]));
    commitAll(dir, "chore: record X-001");
    git(dir, "checkout", "-q", "s-401");
    git(dir, "merge", "-q", "--no-edit", "main");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(0);
  });

  it("an exception covers only its files: another change in the same commit blocks", () => {
    const dir = project();
    write(dir, BETA, "beta approved\n");
    write(dir, GAMMA, "gamma not approved\n");
    const commit = commitAll(dir, "test(S-401): adjust locked files");
    git(dir, "checkout", "-q", "main");
    write(dir, ".sprint/exceptions/X-001.md", exceptionRecord("S-401", commit, [BETA]));
    commitAll(dir, "chore: record X-001");
    git(dir, "checkout", "-q", "s-401");
    git(dir, "merge", "-q", "--no-edit", "main");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(GAMMA);
    expect(r.stderr).not.toContain(BETA);
  });

  it("an exception only on the story branch does not count", () => {
    const dir = project();
    write(dir, SHARED, "shared approved\n");
    const commit = commitAll(dir, "test(S-401): adjust the shared fixture");
    write(dir, ".sprint/exceptions/X-001.md", exceptionRecord("S-401", commit, [SHARED]));
    commitAll(dir, "chore: record X-001");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(SHARED);
  });

  it("an exception for a story that is not in progress does not count", () => {
    const dir = project();
    write(dir, BETA, "beta approved\n");
    const commit = commitAll(dir, "test(S-401): adjust locked files");
    git(dir, "checkout", "-q", "main");
    write(dir, ".sprint/exceptions/X-001.md", exceptionRecord("S-403", commit, [BETA]));
    commitAll(dir, "chore: record X-001");
    git(dir, "checkout", "-q", "s-401");
    git(dir, "merge", "-q", "--no-edit", "main");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain(BETA);
  });

  it("with no default branch, the check is skipped and the hook says so", () => {
    const dir = project({ branch: "master" });
    write(dir, BETA, "beta weakened\n");
    commitAll(dir, "feat(S-401): work");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(0);
    expect(out(r)).toMatch(/default branch/);
    expect(out(r)).toMatch(/not checked|skipp/);
    expect(ranLog(dir)).toEqual(["amber"]);
  });

  it("no merge base with the default branch fails closed", () => {
    const dir = project({ branch: "master" });
    git(dir, "checkout", "-q", "--orphan", "main");
    git(dir, "rm", "-rq", "--cached", ".");
    write(dir, "other.txt", "unrelated\n");
    git(dir, "add", "other.txt");
    git(dir, "commit", "-q", "-m", "chore: unrelated root");
    git(dir, "checkout", "-q", "-f", "s-401");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(2);
    expect(r.stderr).toContain("main");
  });

  it("an unreadable oracle config at the merge base fails closed", () => {
    const dir = project({ storyBranch: false });
    write(
      dir,
      ".sprint/workflow.yaml",
      workflow(["node tools/step.mjs amber 0"], "    - [unclosed\n"),
    );
    commitAll(dir, "chore: break the config");
    git(dir, "checkout", "-q", "-b", "s-401");
    setCommands(dir, ["node tools/step.mjs amber 0"]);
    write(dir, OWN, "alpha locked\n");
    commitAll(dir, "test(S-401): lock acceptance tests");
    setStatus(dir, "S-401", "in_progress");
    commitAll(dir, "chore(S-401): start");
    const r = stop(dir, dir);
    expect(r.code, out(r)).toBe(2);
    expect(read(dir, ".sprint/workflow.yaml")).toContain("tests/acceptance/**");
  });

  it("the oracle-free run (--no-oracle) and `spl check dod` keep their scope", () => {
    const dir = project();
    write(dir, BETA, "beta weakened\n");
    commitAll(dir, "feat(S-401): work");
    const dod = spawnSync(process.execPath, [CLI, "check", "dod", "S-401"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...GIT_ENV, PATH: [NODE_DIR, "/usr/bin", "/bin"].join(delimiter), HOME: dir },
    });
    expect(dod.status, `${dod.stdout}${dod.stderr}`).toBe(0);
    const input = JSON.stringify({ session_id: "s", cwd: dir, hook_event_name: "Stop" });
    const noOracle = spawnSync(process.execPath, [CLI, "hook", "stop", "--no-oracle"], {
      cwd: dir,
      input,
      encoding: "utf8",
      env: {
        ...GIT_ENV,
        PATH: [NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
        HOME: dir,
        CLAUDE_PROJECT_DIR: dir,
      },
    });
    expect(noOracle.status, `${noOracle.stdout}${noOracle.stderr}`).toBe(0);
  });
});

describe("S-053 AC4: the docs say what each local check covers", () => {
  const plugin = readFileSync(join(ROOT, "plugin/README.md"), "utf8");
  const limits = readFileSync(join(ROOT, "docs/limitations.md"), "utf8");
  const verify = readFileSync(join(ROOT, "plugin/skills/verify/SKILL.md"), "utf8");

  it.each([
    ["plugin/README.md", plugin],
    ["docs/limitations.md", limits],
    ["plugin/skills/verify/SKILL.md", verify],
  ])(
    "%s names the cwd's checkout, the other stories' locked files and CI's full check",
    (_, text) => {
      expect(text).toMatch(/\bcwd\b/);
      expect(text).toMatch(/worktree/);
      expect(text).toMatch(/every protected path/);
      expect(text).toContain("spl check pr");
      expect(text).toMatch(/default branch/);
      expect(text).toContain("spl check dod");
      expect(text).toContain("spl move");
    },
  );

  it("plugin/README.md says the Stop hook checks other stories' locked files and shared fixtures", () => {
    expect(plugin).toMatch(/another story's locked|other stories' locked/);
    expect(plugin).toMatch(/shared (locked )?fixture/);
    expect(plugin).toMatch(/SessionEnd[^\n]*cwd|cwd[^\n]*SessionEnd/);
  });
});
