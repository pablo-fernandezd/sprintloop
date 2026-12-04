// Acceptance tests for S-037: the Definition of Done without the oracle check (`--no-oracle`).
// Locked oracle: do not edit while S-037 is in progress.
//
// Each test copies tests/fixtures/locked/S-037/seed to a temp dir (its name is masked in the
// output), writes its workflow.yaml (the dod_local commands and the protected paths) and builds
// a git history:
//   "chore: base"                         everything except the locked files of S-401 and S-402
//   "test(S-401): lock acceptance tests"  the spec commit of S-401
//   "test(S-402): lock acceptance tests"  the spec commit of S-402
// Both stories are in_progress. The sprint file sprint-01 plans both.
//
// The fixture command `node tools/step.mjs <label> <code>` appends <label> to run.log, so the
// log shows which commands ran and in which order.
//
// Decisions pinned here (see the story's Notes):
//   - the ledger note of AC4 is the gate line's `command`, `spl check dod --no-oracle`; the lines
//     with and without the option differ in that field only (and the time);
//   - `spl report` counts those failures as `dod_local (oracle skipped)`.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SEED = resolve("tests/fixtures/locked/S-037/seed");
const CLI = resolve("dist/cli.js");
const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");

const FIRST = "tests/acceptance/S-401.first.txt";
const INPUT = "tests/fixtures/locked/S-401/case-a/input.txt";
const SECOND = "tests/acceptance/S-402.second.txt";

const PASS = ["node tools/step.mjs amber 0", "node tools/step.mjs basil 0"];
const PASS_ALT = ["node tools/step.mjs cobalt 0"];
const FAIL_MIDDLE = [
  "node tools/step.mjs amber 0",
  "node tools/step.mjs basil 3",
  "node tools/step.mjs cobalt 0",
];
const FAIL_FIRST = ["node tools/step.mjs delta 5", "node tools/step.mjs ember 0"];

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const GIT_ENV: NodeJS.ProcessEnv = {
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

interface Options {
  commands?: string[];
  /** false writes `protected_paths: []`. */
  paths?: boolean;
}

function workflowText({ commands = PASS, paths = true }: Options): string {
  const lines = [
    "version: 1",
    "states:",
    "  - id: specified",
    "  - id: in_progress",
    "  - id: verified",
    "transitions:",
    "  - { from: specified, to: in_progress, gates: [] }",
    "  - { from: in_progress, to: verified, gates: [dod_local] }",
    "gates:",
    "  dod_local:",
    "    description: Fixture gate.",
    "    commands:",
    ...commands.map((c) => `      - ${JSON.stringify(c)}`),
    "oracle:",
  ];
  if (paths) {
    lines.push("  protected_paths:", '    - "tests/acceptance/**"');
    lines.push('    - "tests/fixtures/locked/**"');
  } else lines.push("  protected_paths: []");
  return `${lines.join("\n")}\n`;
}

/** A temp copy of the seed with the base commit and the spec commits of S-401 and S-402. */
function repo(options: Options = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-r-"));
  dirs.push(dir);
  cpSync(SEED, dir, { recursive: true });
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), workflowText(options));
  writeFileSync(join(dir, ".gitignore"), "run.log\n.sprint/ledger.jsonl\nnode_modules/\n");
  git(dir, "init", "-q");
  git(dir, "add", "-A", "--", ".", ":(exclude)tests/acceptance", ":(exclude)tests/fixtures");
  git(dir, "commit", "-q", "-m", "chore: base");
  git(dir, "add", "-A", "--", FIRST, INPUT);
  git(dir, "commit", "-q", "-m", "test(S-401): lock acceptance tests");
  git(dir, "add", "-A", "--", SECOND);
  git(dir, "commit", "-q", "-m", "test(S-402): lock acceptance tests");
  return dir;
}

function read(dir: string, path: string): string {
  return readFileSync(join(dir, path), "utf8");
}

interface Run {
  code: number | null;
  out: string;
  stdout: string;
  stderr: string;
  lines: string[];
  ms: number;
}

/** Runs the CLI with `args`, the temp dir name masked in the output. */
function spl(dir: string, args: string[], input = "", env: NodeJS.ProcessEnv = {}): Run {
  const start = Date.now();
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, CLAUDE_PROJECT_DIR: dir, ...env },
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  const ms = Date.now() - start;
  const mask = (text: string) => text.split(basename(dir)).join("<dir>");
  const out = mask(`${r.stdout}${r.stderr}`);
  const lines = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  return { code: r.status, out, stdout: mask(r.stdout), stderr: mask(r.stderr), lines, ms };
}

const dod = (dir: string, story: string, extra: string[] = []) =>
  spl(dir, ["check", "dod", story, "--dir", dir, ...extra]);

const stopInput = (dir: string) =>
  JSON.stringify({
    session_id: "fixture-session",
    transcript_path: join(dir, "transcript.jsonl"),
    cwd: dir,
    hook_event_name: "Stop",
    stop_hook_active: false,
  });

const hookStop = (dir: string, extra: string[] = []) =>
  spl(dir, ["hook", "stop", ...extra], stopInput(dir));

function ran(dir: string): string[] {
  const file = join(dir, "run.log");
  return existsSync(file) ? read(dir, "run.log").split("\n").filter(Boolean) : [];
}

function clearRun(dir: string): void {
  rmSync(join(dir, "run.log"), { force: true });
}

function ledger(dir: string): Record<string, unknown>[] {
  const file = join(dir, ".sprint", "ledger.jsonl");
  if (!existsSync(file)) return [];
  return read(dir, ".sprint/ledger.jsonl")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

function status(dir: string, story: string): string {
  return /^status: (\S+)$/m.exec(read(dir, `.sprint/stories/${story}.md`))?.[1] ?? "";
}

/** Commits a change to a locked file after the spec commits. */
function tamper(dir: string, path: string): void {
  writeFileSync(join(dir, path), "rewritten\n");
  git(dir, "add", "--", path);
  git(dir, "commit", "-q", "-m", "chore: tweak");
}

const SKIPPED = /oracle[^\n]*skipped|skipped[^\n]*oracle/i;

describe("S-037 AC1: with empty protected_paths, --no-oracle passes on the commands alone", () => {
  for (const [story, commands, labels] of [
    ["S-401", PASS, ["amber", "basil"]],
    ["S-402", PASS_ALT, ["cobalt"]],
  ] as const) {
    it(`${story}: exits 0, runs every command in order and says the oracle check was skipped`, () => {
      const dir = repo({ commands: [...commands], paths: false });
      const r = dod(dir, story, ["--no-oracle"]);
      expect(r.code, r.out).toBe(0);
      expect(ran(dir)).toEqual(labels);
      expect(r.out).toMatch(SKIPPED);
      expect(r.out).toContain(story);
      expect(r.out).not.toMatch(/protected_paths is empty/);
      expect(ledger(dir)).toEqual([]);
    });

    it(`${story}: without the option, it fails on "oracle.protected_paths is empty"`, () => {
      const dir = repo({ commands: [...commands], paths: false });
      const r = dod(dir, story);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain("oracle.protected_paths is empty");
      expect(r.out).not.toMatch(SKIPPED);
    });
  }

  it("with the option, a locked file changed after the spec commit is not checked", () => {
    const dir = repo();
    tamper(dir, INPUT);
    const without = dod(dir, "S-401");
    expect(without.code).toBe(1);
    expect(without.out).toContain(INPUT);
    clearRun(dir);
    const r = dod(dir, "S-401", ["--no-oracle"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain(INPUT);
    expect(ran(dir)).toEqual(["amber", "basil"]);
  });

  it("the option still fails closed when the check cannot run", () => {
    const dir = repo({ paths: false });
    const unknown = dod(dir, "S-499", ["--no-oracle"]);
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain("S-499");
    const bad = dod(dir, "S-401", ["--no-oracle", "--timeout", "0"]);
    expect(bad.code).toBe(1);
    expect(ran(dir)).toEqual([]);
    writeFileSync(
      join(dir, ".sprint", "workflow.yaml"),
      read(dir, ".sprint/workflow.yaml").replace(/ {4}commands:\n(?: {6}- .*\n)+/, ""),
    );
    const none = dod(dir, "S-401", ["--no-oracle"]);
    expect(none.code).toBe(1);
    expect(none.out).toContain("no commands");
    expect(ran(dir)).toEqual([]);
  });
});

describe("S-037 AC2: a failing command fails the same way with and without the option", () => {
  for (const [name, commands, labels] of [
    ["a command in the middle", FAIL_MIDDLE, ["amber", "basil"]],
    ["the first command", FAIL_FIRST, ["delta"]],
  ] as const) {
    it(`${name}: same exit code, same output, same commands run`, () => {
      const dir = repo({ commands: [...commands] });
      const without = dod(dir, "S-401");
      const ranWithout = ran(dir);
      clearRun(dir);
      const withOption = dod(dir, "S-401", ["--no-oracle"]);
      expect(without.code).toBe(1);
      expect(withOption.code).toBe(1);
      expect(ranWithout).toEqual(labels);
      expect(ran(dir)).toEqual(labels);
      expect(withOption.stdout).toBe(without.stdout);
      expect(withOption.stderr).toBe(without.stderr);
      expect(without.out).toContain(`tail-${labels.at(-1)}`);
    });

    it(`${name}: from a Stop hook, both exit 2 with the same summary`, () => {
      const dir = repo({ commands: [...commands] });
      const without = dod(dir, "S-402", ["--stop-hook"]);
      clearRun(dir);
      const withOption = dod(dir, "S-402", ["--stop-hook", "--no-oracle"]);
      expect(without.code).toBe(2);
      expect(withOption.code).toBe(2);
      expect(withOption.stderr).toBe(without.stderr);
      expect(withOption.stdout).toBe(without.stdout);
      expect(ran(dir)).toEqual(labels);
    });
  }

  it("a command that hangs times out after the same --timeout, with the same message", () => {
    const hang = 'node -e "setTimeout(() => {}, 60000)"';
    const dir = repo({ commands: ["node tools/step.mjs amber 0", hang, PASS[1] as string] });
    const without = dod(dir, "S-401", ["--timeout", "2"]);
    clearRun(dir);
    const withOption = dod(dir, "S-401", ["--timeout", "2", "--no-oracle"]);
    expect(without.code).toBe(1);
    expect(withOption.code).toBe(1);
    expect(withOption.out).toBe(without.out);
    expect(withOption.out).toMatch(/timed out/);
    expect(withOption.ms).toBeLessThan(30_000);
    expect(ran(dir)).toEqual(["amber"]);
  });

  it("on a pass, the output differs only by the oracle line", () => {
    const dir = repo();
    const without = dod(dir, "S-401");
    const withOption = dod(dir, "S-401", ["--no-oracle"]);
    expect(without.code).toBe(0);
    expect(withOption.code).toBe(0);
    const extraWith = withOption.lines.filter((l) => !without.lines.includes(l));
    const extraWithout = without.lines.filter((l) => !withOption.lines.includes(l));
    expect(extraWith).toHaveLength(1);
    expect(extraWith[0]).toMatch(SKIPPED);
    expect(extraWithout).toHaveLength(1);
    expect(extraWithout[0]).toMatch(/oracle unchanged/);
    expect(withOption.lines.indexOf(extraWith[0] as string)).toBe(
      without.lines.indexOf(extraWithout[0] as string),
    );
  });

  it("the ledger lines differ only by the note that the oracle check was skipped", () => {
    const dir = repo({ commands: FAIL_MIDDLE });
    dod(dir, "S-401");
    dod(dir, "S-401", ["--no-oracle"]);
    const lines = ledger(dir);
    expect(lines).toHaveLength(2);
    const [plain, skipped] = lines.map(({ at: _at, ...rest }) => rest) as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    const keys = new Set([...Object.keys(plain), ...Object.keys(skipped)]);
    const differ = [...keys].filter((k) => JSON.stringify(plain[k]) !== JSON.stringify(skipped[k]));
    expect(differ).toEqual(["command"]);
    expect(plain).toMatchObject({ kind: "gate", gate: "dod_local", story: "S-401", ok: false });
    expect(plain.command).toBe("spl check dod");
    expect(skipped.command).toBe("spl check dod --no-oracle");
  });
});

describe("S-037 AC3: spl hook stop --no-oracle passes the option to every check", () => {
  it("with empty protected_paths, it lets the agent stop when every story's commands pass", () => {
    const dir = repo({ paths: false });
    const r = hookStop(dir, ["--no-oracle"]);
    expect(r.code, r.out).toBe(0);
    expect(ran(dir)).toEqual(["amber", "basil", "amber", "basil"]);
    expect(r.out).not.toMatch(/protected_paths is empty/);
    expect(ledger(dir)).toEqual([]);
  });

  for (const path of [INPUT, SECOND]) {
    it(`a locked file changed after its spec commit (${path}) does not block the stop`, () => {
      const dir = repo();
      tamper(dir, path);
      const without = hookStop(dir);
      expect(without.code).toBe(2);
      expect(without.stderr).toContain(path);
      clearRun(dir);
      const r = hookStop(dir, ["--no-oracle"]);
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toContain(path);
      expect(ran(dir)).toEqual(["amber", "basil", "amber", "basil"]);
    });
  }

  for (const [name, commands] of [
    ["a command in the middle", FAIL_MIDDLE],
    ["the first command", FAIL_FIRST],
  ] as const) {
    it(`${name} fails: it blocks with the same summary and exit code as without the option`, () => {
      const dir = repo({ commands: [...commands] });
      const without = hookStop(dir);
      const ranWithout = ran(dir);
      clearRun(dir);
      const r = hookStop(dir, ["--no-oracle"]);
      expect(without.code).toBe(2);
      expect(r.code).toBe(2);
      expect(r.stderr).toBe(without.stderr);
      expect(r.stdout).toBe(without.stdout);
      expect(ran(dir)).toEqual(ranWithout);
      expect(r.stderr).toContain("S-401");
      expect(r.stderr).toContain("S-402");
      expect(ledger(dir)).toEqual([]);
    });
  }

  it("with empty protected_paths, a failing command still blocks the stop", () => {
    const dir = repo({ commands: FAIL_FIRST, paths: false });
    const r = hookStop(dir, ["--no-oracle"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("tail-delta");
    expect(r.stderr).not.toMatch(/protected_paths is empty/);
  });
});

describe("S-037 AC4: the ledger and the report tell a run without the oracle check apart", () => {
  it("spl report counts the failures without the oracle check under their own name", () => {
    const dir = repo({ commands: FAIL_FIRST });
    dod(dir, "S-401");
    dod(dir, "S-401", ["--no-oracle"]);
    dod(dir, "S-401", ["--no-oracle"]);
    dod(dir, "S-402", ["--no-oracle"]);
    const r = spl(dir, ["report", "sprint-01", "--dir", dir]);
    expect(r.code, r.out).toBe(0);
    const row = (story: string) => r.lines.find((l) => l.includes(story) && /dod_local/.test(l));
    expect(row("S-401")).toMatch(/dod_local: 1(?!\d)/);
    expect(row("S-401")).toMatch(/dod_local \(oracle skipped\): 2(?!\d)/);
    expect(row("S-402")).toMatch(/dod_local \(oracle skipped\): 1(?!\d)/);
    expect(row("S-402")).not.toMatch(/dod_local: /);
  });

  it("a run that passes records nothing, with or without the option", () => {
    const dir = repo();
    expect(dod(dir, "S-401", ["--no-oracle"]).code).toBe(0);
    expect(dod(dir, "S-402").code).toBe(0);
    expect(existsSync(join(dir, ".sprint", "ledger.jsonl"))).toBe(false);
  });
});

describe("S-037 AC5: nothing a real project's gates rely on skips the oracle", () => {
  it("spl move <story> verified runs the oracle check: empty protected_paths fail", () => {
    const dir = repo({ paths: false });
    const r = spl(dir, ["move", "S-401", "verified", "--dir", dir]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("oracle.protected_paths is empty");
    expect(status(dir, "S-401")).toBe("in_progress");
  });

  it("spl move <story> verified fails on a locked file changed after the spec commit", () => {
    const dir = repo();
    tamper(dir, SECOND);
    const r = spl(dir, ["move", "S-402", "verified", "--dir", dir]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(SECOND);
    expect(status(dir, "S-402")).toBe("in_progress");
  });

  it("spl move and spl check pr refuse --no-oracle", () => {
    const dir = repo({ paths: false });
    const move = spl(dir, ["move", "S-401", "verified", "--dir", dir, "--no-oracle"]);
    expect(move.code).not.toBe(0);
    expect(move.out).toMatch(/unknown option/i);
    expect(status(dir, "S-401")).toBe("in_progress");
    expect(ran(dir)).toEqual([]);
    const pr = spl(dir, ["check", "pr", "--dir", dir, "--no-oracle"]);
    expect(pr.code).not.toBe(0);
    expect(pr.out).toMatch(/unknown option/i);
  });

  it("spl hook stop without the option blocks on empty protected_paths", () => {
    const dir = repo({ paths: false });
    const r = hookStop(dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("oracle.protected_paths is empty");
  });

  it("the plugin's Stop hook launcher calls `spl hook stop` with no other argument", () => {
    const dir = repo({ paths: false });
    const bin = join(dir, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    const stub = join(bin, "spl");
    writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' "$@" > "${join(dir, "args.txt")}"\nexit 0\n`);
    chmodSync(stub, 0o755);
    const r = spawnSync("sh", [LAUNCHER, "stop"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...GIT_ENV, CLAUDE_PROJECT_DIR: dir },
      input: stopInput(dir),
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    expect(read(dir, "args.txt").split("\n").filter(Boolean)).toEqual(["hook", "stop"]);
  });
});
