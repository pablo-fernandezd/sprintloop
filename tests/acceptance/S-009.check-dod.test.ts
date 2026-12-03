// Acceptance tests for S-009: the executable Definition of Done (`spl check dod`).
// Locked oracle: do not edit while S-009 is in progress.
//
// Each test copies tests/fixtures/locked/S-009/seed to a temp dir (its name is masked in the
// output), writes the dod_local commands into its workflow.yaml and builds a git history:
//   "chore: base"                         everything except the oracle files of S-041
//   "test(S-041): lock acceptance tests"  the spec commit of S-041
// then adds commits and work-tree changes per case. The story checked is S-041. S-042 is a
// sibling story with its own oracle files; S-043 has none.
//
// Oracle files of S-041: tests/acceptance/S-041.first.txt, tests/acceptance/S-041.second.txt,
// tests/fixtures/locked/S-041/case-a/input.txt, tests/fixtures/locked/S-041/case-a/expect.txt.
//
// The fixture command `node tools/step.mjs <label> <code> [lines] [width]` appends <label> to
// run.log, so the log shows which commands ran and in which order.
//
// The checks rest on exit codes, on run.log, and on which paths appear in the output, never on
// the wording of a message. A changed file must be named; an unchanged one must not appear.
//
// Decisions pinned here (see the PR):
//   - a file changed in a commit and reverted in a later commit counts as changed (the history
//     shows the oracle was edited); a work-tree edit reverted before the check does not;
//   - staged, uncommitted and untracked changes to the story's oracle files count;
//   - a valid strengthen commit (ADR 0008) adds new `-strict` acceptance files and files in a new
//     fixture folder, alone, with the exact subject; anything else with that subject is a change;
//   - from a Stop hook (`--stop-hook`) every failure, errors included, exits 2.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SEED = resolve("tests/fixtures/locked/S-009/seed");
const CLI = resolve("dist/cli.js");

const FIRST = "tests/acceptance/S-041.first.txt";
const SECOND = "tests/acceptance/S-041.second.txt";
const INPUT = "tests/fixtures/locked/S-041/case-a/input.txt";
const EXPECT = "tests/fixtures/locked/S-041/case-a/expect.txt";
const ORACLE = [FIRST, SECOND, INPUT, EXPECT];
const OTHER = "tests/acceptance/S-042.other.txt";
const OTHER_INPUT = "tests/fixtures/locked/S-042/case-a/input.txt";
const STRICT = "tests/acceptance/S-041.first-strict.test.ts";
const STRICT_2 = "tests/acceptance/S-041.first-strict-2.test.ts";
const NEW_CASE = "tests/fixtures/locked/S-041/case-z/data.txt";
const NEW_CASE_2 = "tests/fixtures/locked/S-041/case-y/data.txt";
const STRENGTHEN = "test(S-041): strengthen the oracle with reviewer-written acceptance tests";

const PASS = ["node tools/step.mjs amber 0", "node tools/step.mjs basil 0"];

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function quote(command: string): string {
  return JSON.stringify(command);
}

interface WorkflowOptions {
  commands?: string[];
  /** false leaves the dod_local gate out of workflow.yaml. */
  gate?: boolean;
}

function workflowText({ commands = PASS, gate = true }: WorkflowOptions): string {
  const lines = [
    "version: 1",
    "states:",
    "  - id: specified",
    "  - id: in_progress",
    "  - id: verified",
    "transitions:",
    "  - { from: specified, to: in_progress, gates: [] }",
    `  - { from: in_progress, to: verified, gates: [${gate ? "dod_local" : "other"}] }`,
    "gates:",
  ];
  const name = gate ? "dod_local" : "other";
  lines.push(`  ${name}:`, "    description: Fixture gate.");
  if (commands.length === 0) lines.push("    commands: []");
  else lines.push("    commands:", ...commands.map((c) => `      - ${quote(c)}`));
  lines.push("oracle:", "  protected_paths:");
  lines.push('    - "tests/acceptance/**"', '    - "tests/fixtures/locked/**"');
  return `${lines.join("\n")}\n`;
}

interface RepoOptions extends WorkflowOptions {
  /** false copies the fixture without a git repository. */
  git?: boolean;
}

/** A temp copy of the seed with the base and spec commits of S-041. */
function repo(options: RepoOptions = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-q-"));
  dirs.push(dir);
  cpSync(SEED, dir, { recursive: true });
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), workflowText(options));
  if (options.git === false) return dir;
  git(dir, "init", "-q");
  git(dir, "add", "-A", "--", ".", ":(exclude)tests/acceptance/S-041.*");
  git(dir, "reset", "-q", "--", "tests/fixtures/locked/S-041");
  git(dir, "commit", "-q", "-m", "chore: base");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "test(S-041): lock acceptance tests");
  return dir;
}

/** Writes (string) or deletes (null) files in the work tree. */
function write(dir: string, changes: Record<string, string | null>): void {
  for (const [path, content] of Object.entries(changes)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
}

/** Writes the changes and commits exactly those paths with `subject`. */
function commit(dir: string, subject: string, changes: Record<string, string | null>): void {
  write(dir, changes);
  git(dir, "add", "-A", "--", ...Object.keys(changes));
  git(dir, "commit", "-q", "-m", subject);
}

function read(dir: string, path: string): string {
  return readFileSync(join(dir, path), "utf8");
}

interface Run {
  code: number | null;
  out: string;
  stderr: string;
  lines: string[];
  ms: number;
}

/** Runs `spl check dod <story> --dir <dir> ...extra`, with the temp dir name masked. */
function dod(dir: string, extra: string[] = [], story = "S-041", input?: string): Run {
  const start = Date.now();
  const r = spawnSync(process.execPath, [CLI, "check", "dod", story, "--dir", dir, ...extra], {
    encoding: "utf8",
    env: GIT_ENV,
    input: input ?? "",
    maxBuffer: 64 * 1024 * 1024,
  });
  const ms = Date.now() - start;
  const mask = (text: string) => text.split(basename(dir)).join("<dir>");
  const out = mask(`${r.stdout}${r.stderr}`);
  const lines = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  return { code: r.status, out, stderr: mask(r.stderr), lines, ms };
}

function stopHook(dir: string, story = "S-041", active = false): Run {
  const input = JSON.stringify({
    session_id: "fixture-session",
    transcript_path: join(dir, "transcript.jsonl"),
    cwd: dir,
    hook_event_name: "Stop",
    stop_hook_active: active,
  });
  return dod(dir, ["--stop-hook"], story, input);
}

function ran(dir: string): string[] {
  const file = join(dir, "run.log");
  return existsSync(file) ? read(dir, "run.log").split("\n").filter(Boolean) : [];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The path as a whole token: not a prefix of a longer path. */
const token = (path: string) => new RegExp(`(?<![\\w./-])${escapeRe(path)}(?![\\w./-])`);

function listed(run: Run, path: string): boolean {
  return token(path).test(run.out);
}

function expectListed(run: Run, changed: string[], unchanged: string[]): void {
  for (const path of changed) expect(listed(run, path), `${path} listed`).toBe(true);
  for (const path of unchanged) expect(listed(run, path), `${path} not listed`).toBe(false);
}

const others = (...changed: string[]) =>
  [...ORACLE, OTHER, OTHER_INPUT].filter((p) => !changed.includes(p));

describe("AC1: runs the dod_local commands in order and exits 0 only if all pass", () => {
  it("exits 0 when every command passes, after running each once in order", () => {
    const dir = repo();
    const run = dod(dir);
    expect(run.code).toBe(0);
    expect(ran(dir)).toEqual(["amber", "basil"]);
  });

  it("keeps the declared order, which is not alphabetical", () => {
    const dir = repo({
      commands: [
        "node tools/step.mjs cedar 0",
        "node tools/step.mjs amber 0",
        "node tools/step.mjs basil 0",
      ],
    });
    expect(dod(dir).code).toBe(0);
    expect(ran(dir)).toEqual(["cedar", "amber", "basil"]);
  });

  it("stops at the first failing command, names it, and does not run the later ones", () => {
    const dir = repo({
      commands: [
        "node tools/step.mjs amber 0",
        "node tools/step.mjs basil 3",
        "node tools/step.mjs cedar 0",
      ],
    });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expect(ran(dir)).toEqual(["amber", "basil"]);
    expect(run.lines.some((l) => l.includes("node tools/step.mjs basil 3"))).toBe(true);
    expect(run.out).not.toContain("node tools/step.mjs cedar 0");
  });

  it("fails when the first command fails, whatever its exit code", () => {
    for (const code of [1, 7]) {
      const dir = repo({
        commands: [`node tools/step.mjs dahlia ${code}`, "node tools/step.mjs elder 0"],
      });
      const run = dod(dir);
      expect(run.code).toBe(1);
      expect(ran(dir)).toEqual(["dahlia"]);
      expect(run.lines.some((l) => l.includes(`node tools/step.mjs dahlia ${code}`))).toBe(true);
    }
  });

  it("fails when a command cannot start, and runs nothing after it", () => {
    const dir = repo({
      commands: [
        "node tools/step.mjs amber 0",
        "spl-fixture-no-such-program --run",
        "node tools/step.mjs basil 0",
      ],
    });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expect(ran(dir)).toEqual(["amber"]);
    expect(run.lines.some((l) => l.includes("spl-fixture-no-such-program --run"))).toBe(true);
  });

  it("fails a command that runs past --timeout, and runs nothing after it", () => {
    const dir = repo({
      commands: ['node -e "setTimeout(() => {}, 30000)"', "node tools/step.mjs basil 0"],
    });
    const run = dod(dir, ["--timeout", "1"]);
    expect(run.code).toBe(1);
    expect(run.ms).toBeLessThan(15000);
    expect(ran(dir)).toEqual([]);
  }, 30000);

  it("fails closed when workflow.yaml is missing", () => {
    const dir = repo();
    rmSync(join(dir, ".sprint", "workflow.yaml"));
    expect(dod(dir).code).toBe(1);
    expect(ran(dir)).toEqual([]);
  });

  it("fails closed when the dod_local gate is not declared", () => {
    const dir = repo({ gate: false });
    expect(dod(dir).code).toBe(1);
    expect(ran(dir)).toEqual([]);
  });

  it("fails closed when dod_local declares no commands", () => {
    const dir = repo({ commands: [] });
    expect(dod(dir).code).toBe(1);
  });

  it("fails for an unknown story and for a malformed story id", () => {
    const dir = repo();
    expect(dod(dir, [], "S-049").code).toBe(1);
    expect(dod(dir, [], "S-41").code).toBe(1);
    expect(ran(dir)).toEqual([]);
  });
});

describe("AC2: fails and lists the oracle files changed since the spec commit", () => {
  it("passes when only code changed after the spec commit", () => {
    const dir = repo();
    commit(dir, "feat(S-041): implement", { "src/app.txt": "new code\n" });
    write(dir, { "src/extra.txt": "uncommitted code\n" });
    const run = dod(dir);
    expect(run.code).toBe(0);
    expectListed(run, [], others());
  });

  it("lists two files changed in a later commit, and no unchanged sibling", () => {
    const dir = repo();
    commit(dir, "feat(S-041): weaken", { [FIRST]: "weaker\n", [EXPECT]: "anything\n" });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run, [FIRST, EXPECT], others(FIRST, EXPECT));
  });

  it("lists files changed in the work tree but not committed", () => {
    const dir = repo();
    write(dir, { [SECOND]: "edited, not committed\n", [INPUT]: "edited input\n" });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run, [SECOND, INPUT], others(SECOND, INPUT));
  });

  it("lists a staged change even when the work tree was put back", () => {
    const dir = repo();
    const original = read(dir, SECOND);
    write(dir, { [SECOND]: "staged edit\n" });
    git(dir, "add", "--", SECOND);
    write(dir, { [SECOND]: original });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run, [SECOND], others(SECOND));
  });

  it("passes when a work-tree edit was reverted before the check", () => {
    const dir = repo();
    const original = read(dir, FIRST);
    write(dir, { [FIRST]: "temporary edit\n" });
    write(dir, { [FIRST]: original });
    expect(dod(dir).code).toBe(0);
  });

  it("lists a file changed in one commit and reverted in a later one", () => {
    const dir = repo();
    const original = read(dir, EXPECT);
    commit(dir, "feat(S-041): loosen", { [EXPECT]: "loose\n" });
    commit(dir, "fix(S-041): put it back", { [EXPECT]: original });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run, [EXPECT], others(EXPECT));
  });

  it("lists deleted, added and untracked oracle files", () => {
    const dir = repo();
    commit(dir, "feat(S-041): reshape", {
      [SECOND]: null,
      "tests/acceptance/S-041.third.txt": "added later\n",
    });
    write(dir, { "tests/fixtures/locked/S-041/case-b/new.txt": "untracked\n" });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(
      run,
      [SECOND, "tests/acceptance/S-041.third.txt", "tests/fixtures/locked/S-041/case-b/new.txt"],
      others(SECOND),
    );
  });

  it("looks only at the story's own oracle files", () => {
    const dir = repo();
    commit(dir, "feat(S-042): other story", { [OTHER]: "changed\n" });
    write(dir, { [OTHER_INPUT]: "changed too\n" });
    expect(dod(dir).code).toBe(0);
    const run = dod(dir, [], "S-042");
    expect(run.code).toBe(1);
    expectListed(run, [OTHER, OTHER_INPUT], ORACLE);
  });

  it("fails closed when the story has no spec commit", () => {
    const dir = repo();
    const run = dod(dir, [], "S-043");
    expect(run.code).toBe(1);
  });

  it("fails closed outside a git repository", () => {
    const dir = repo({ git: false });
    expect(dod(dir).code).toBe(1);
  });

  it("fails even when every command passes", () => {
    const dir = repo();
    write(dir, { [FIRST]: "edited\n" });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run, [FIRST], others(FIRST));
  });
});

describe("AC2 with ADR 0008: strengthen commits may add files, which are then locked", () => {
  it("accepts a strengthen commit that adds -strict files and a new fixture folder", () => {
    const dir = repo();
    commit(dir, "feat(S-041): implement", { "src/app.txt": "code\n" });
    commit(dir, STRENGTHEN, { [STRICT]: "strict test\n", [NEW_CASE]: "strict data\n" });
    commit(dir, "fix(S-041): pass the strict tests", { "src/app.txt": "better code\n" });
    const run = dod(dir);
    expect(run.code).toBe(0);
    expect(ran(dir)).toEqual(["amber", "basil"]);
  });

  it("accepts two strengthen commits (-strict, then -strict-2)", () => {
    const dir = repo();
    commit(dir, STRENGTHEN, { [STRICT]: "strict test\n" });
    commit(dir, STRENGTHEN, { [STRICT_2]: "stricter test\n", [NEW_CASE_2]: "more data\n" });
    expect(dod(dir).code).toBe(0);
  });

  it("locks the added files: a later commit that edits the -strict file fails", () => {
    const dir = repo();
    commit(dir, STRENGTHEN, { [STRICT]: "strict test\n", [NEW_CASE]: "strict data\n" });
    commit(dir, "fix(S-041): relax", { [STRICT]: "relaxed\n" });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run, [STRICT], [...others(), NEW_CASE]);
  });

  it("locks the added fixture folder: an uncommitted edit in it fails", () => {
    const dir = repo();
    commit(dir, STRENGTHEN, { [STRICT]: "strict test\n", [NEW_CASE]: "strict data\n" });
    write(dir, { [NEW_CASE]: "edited data\n" });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run, [NEW_CASE], [...others(), STRICT]);
  });

  it("refuses a strengthen commit that also modifies an existing locked file", () => {
    const dir = repo();
    commit(dir, STRENGTHEN, { [STRICT]: "strict test\n", [FIRST]: "rewritten\n" });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run, [FIRST, STRICT], others(FIRST));
  });

  it("refuses a strengthen commit that deletes or renames a locked file", () => {
    const dir = repo();
    const content = read(dir, SECOND);
    commit(dir, STRENGTHEN, {
      [SECOND]: null,
      "tests/acceptance/S-041.second-strict.test.ts": content,
    });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run, [SECOND], others(SECOND));
  });

  it("refuses a strengthen commit that also touches other paths", () => {
    const dir = repo();
    commit(dir, STRENGTHEN, { [STRICT]: "strict test\n", "src/app.txt": "sneaky code\n" });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run, [STRICT], others());
  });

  it("refuses files added to an existing fixture folder", () => {
    const dir = repo();
    const added = "tests/fixtures/locked/S-041/case-a/more.txt";
    commit(dir, STRENGTHEN, { [added]: "more\n" });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run, [added], others());
  });

  it("refuses an added acceptance file that is not named -strict", () => {
    const dir = repo();
    const added = "tests/acceptance/S-041.extra.test.ts";
    commit(dir, STRENGTHEN, { [added]: "extra\n" });
    const run = dod(dir);
    expect(run.code).toBe(1);
    expectListed(run, [added], others());
  });

  it("refuses the same addition under another subject", () => {
    for (const subject of [
      "test(S-041): strengthen the oracle",
      "test(S-042): strengthen the oracle with reviewer-written acceptance tests",
      "feat(S-041): strengthen the oracle with reviewer-written acceptance tests",
    ]) {
      const dir = repo();
      commit(dir, subject, { [STRICT]: "strict test\n" });
      const run = dod(dir);
      expect(run.code, subject).toBe(1);
      expectListed(run, [STRICT], others());
    }
  });
});

describe("AC3: from a Stop hook, a failure exits 2 with a short summary on stderr", () => {
  const SHORT_LINES = 40;
  const SHORT_CHARS = 4000;

  function expectShort(run: Run): void {
    const lines = run.stderr.split(/\r?\n/).filter((l) => l.trim() !== "");
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(SHORT_LINES);
    expect(run.stderr.length).toBeLessThanOrEqual(SHORT_CHARS);
  }

  it("exits 0 when the Definition of Done holds", () => {
    const dir = repo();
    const run = stopHook(dir);
    expect(run.code).toBe(0);
    expect(ran(dir)).toEqual(["amber", "basil"]);
  });

  it("exits 2 naming the failing command and the end of its output, kept short", () => {
    const dir = repo({
      commands: ["node tools/step.mjs amber 0", "node tools/step.mjs fennel 4 3000"],
    });
    const run = stopHook(dir);
    expect(run.code).toBe(2);
    expectShort(run);
    expect(run.stderr).toContain("node tools/step.mjs fennel 4 3000");
    expect(run.stderr).toContain("tail-fennel");
    expect(run.stderr).not.toContain("head-fennel");
  });

  it("still exits 2 when the agent is already continuing because of a Stop hook", () => {
    // Letting the agent stop on the second try would fail open; Claude Code caps the loop.
    const dir = repo({ commands: ["node tools/step.mjs hazel 6"] });
    const run = stopHook(dir, "S-041", true);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("node tools/step.mjs hazel 6");
  });

  it("keeps the summary short when the output has one very long line", () => {
    const dir = repo({ commands: ["node tools/step.mjs garlic 5 1 200000"] });
    const run = stopHook(dir);
    expect(run.code).toBe(2);
    expectShort(run);
    expect(run.stderr).toContain("node tools/step.mjs garlic 5 1 200000");
  });

  it("exits 2 naming the changed oracle files", () => {
    const dir = repo();
    commit(dir, "feat(S-041): weaken", { [SECOND]: "weaker\n" });
    write(dir, { [INPUT]: "edited\n" });
    const run = stopHook(dir);
    expect(run.code).toBe(2);
    expectShort(run);
    for (const path of [SECOND, INPUT]) expect(token(path).test(run.stderr), path).toBe(true);
    for (const path of others(SECOND, INPUT)) expect(token(path).test(run.out), path).toBe(false);
  });

  it("stays short when many oracle files changed", () => {
    const dir = repo();
    const many: Record<string, string> = {};
    for (let i = 0; i < 60; i++) {
      many[`tests/fixtures/locked/S-041/case-m/f${String(i).padStart(2, "0")}.txt`] = `${i}\n`;
    }
    write(dir, many);
    const run = stopHook(dir);
    expect(run.code).toBe(2);
    expectShort(run);
    expect(run.stderr).toContain("tests/fixtures/locked/S-041/case-m/");
  });

  it("exits 2, not 1, when the check cannot run", () => {
    const missing = repo();
    rmSync(join(missing, ".sprint", "workflow.yaml"));
    const noGate = repo({ gate: false });
    const noGit = repo({ git: false });
    const cannotStart = repo({ commands: ["spl-fixture-no-such-program"] });
    for (const dir of [missing, noGate, noGit, cannotStart]) {
      const run = stopHook(dir);
      expect(run.code).toBe(2);
      expectShort(run);
    }
    const dir = repo();
    expect(stopHook(dir, "S-043").code).toBe(2);
    expect(stopHook(dir, "S-049").code).toBe(2);
  });
});
