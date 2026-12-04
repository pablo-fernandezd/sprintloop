// Stricter acceptance tests for S-037, written by the clean-context reviewer of PR #94 under
// ADR 0008. They assert only what S-037's acceptance criteria already require.
// Locked oracle: do not edit.
//
// Same fixture and history as S-037.no-oracle.test.ts (tests/fixtures/locked/S-037/seed, both
// stories in_progress, spec commits for S-401 and S-402). `node tools/step.mjs <label> <code>
// [lines]` appends <label> to run.log and prints [lines] lines of output before its tail line.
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
import { basename, delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SEED = resolve("tests/fixtures/locked/S-037/seed");
const CLI = resolve("dist/cli.js");
const PLUGIN = resolve("plugin");
const PLACEHOLDER = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");

const FIRST = "tests/acceptance/S-401.first.txt";
const INPUT = "tests/fixtures/locked/S-401/case-a/input.txt";
const SECOND = "tests/acceptance/S-402.second.txt";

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

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function workflowText(commands: string[]): string {
  return `${[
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
    "  protected_paths:",
    '    - "tests/acceptance/**"',
    '    - "tests/fixtures/locked/**"',
  ].join("\n")}\n`;
}

/** A temp copy of the seed with the base commit and the spec commits of S-401 and S-402. */
function repo(commands: string[]): string {
  const dir = tempDir("spl-r-");
  cpSync(SEED, dir, { recursive: true });
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), workflowText(commands));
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

interface Run {
  code: number | null;
  out: string;
  stdout: string;
  stderr: string;
  lines: string[];
  ms: number;
}

interface SplOptions {
  input?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

/** Runs the CLI with `args` (cwd: the project unless given), the temp dir names masked. */
function spl(dir: string, args: string[], options: SplOptions = {}): Run {
  const start = Date.now();
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: options.cwd ?? dir,
    encoding: "utf8",
    env: { ...GIT_ENV, CLAUDE_PROJECT_DIR: dir, ...options.env },
    input: options.input ?? "",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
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

const stopInput = (dir: string) =>
  JSON.stringify({
    session_id: "fixture-session",
    transcript_path: join(dir, "transcript.jsonl"),
    cwd: dir,
    hook_event_name: "Stop",
    stop_hook_active: false,
  });

function ran(dir: string): string[] {
  const file = join(dir, "run.log");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

function clearRun(dir: string): void {
  rmSync(join(dir, "run.log"), { force: true });
}

function ledger(dir: string): Record<string, unknown>[] {
  const file = join(dir, ".sprint", "ledger.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

describe("S-037 AC2/AC3 (strict): long command output is summarised the same way", () => {
  // 40 lines of output before the tail: the Stop hook keeps only the last lines of a command.
  const LONG = ["node tools/step.mjs amber 0", "node tools/step.mjs basil 3 40"];

  it("spl check dod --stop-hook: the same summary with and without --no-oracle", () => {
    const dir = repo(LONG);
    const without = spl(dir, ["check", "dod", "S-401", "--dir", dir, "--stop-hook"]);
    clearRun(dir);
    const withOption = spl(dir, [
      "check",
      "dod",
      "S-401",
      "--dir",
      dir,
      "--stop-hook",
      "--no-oracle",
    ]);
    expect(without.code).toBe(2);
    expect(withOption.code).toBe(2);
    expect(without.stderr).toContain("tail-basil");
    expect(without.stderr).not.toContain("head-basil");
    expect(withOption.stderr).toBe(without.stderr);
    expect(withOption.stdout).toBe(without.stdout);
  });

  it("spl hook stop: the same summary with and without --no-oracle", () => {
    const dir = repo(LONG);
    const without = spl(dir, ["hook", "stop"], { input: stopInput(dir) });
    clearRun(dir);
    const withOption = spl(dir, ["hook", "stop", "--no-oracle"], { input: stopInput(dir) });
    expect(without.code).toBe(2);
    expect(withOption.code).toBe(2);
    expect(without.stderr).not.toContain("head-basil");
    expect(withOption.stderr).toBe(without.stderr);
    expect(withOption.stdout).toBe(without.stdout);
  });

  it("by hand: the same full output with and without --no-oracle", () => {
    const dir = repo(LONG);
    const without = spl(dir, ["check", "dod", "S-402", "--dir", dir]);
    clearRun(dir);
    const withOption = spl(dir, ["check", "dod", "S-402", "--dir", dir, "--no-oracle"]);
    expect(without.code).toBe(1);
    expect(withOption.code).toBe(1);
    expect(withOption.stdout).toBe(without.stdout);
    expect(withOption.stderr).toBe(without.stderr);
  });
});

describe("S-037 AC1/AC3 (strict): the commands run in the project, wherever spl starts", () => {
  const PASS = ["node tools/step.mjs amber 0", "node tools/step.mjs basil 0"];

  it("spl check dod --dir <project> --no-oracle from another folder", () => {
    const dir = repo(PASS);
    const elsewhere = tempDir("spl-cwd-");
    const without = spl(dir, ["check", "dod", "S-401", "--dir", dir], { cwd: elsewhere });
    expect(without.code, without.out).toBe(0);
    expect(ran(dir)).toEqual(["amber", "basil"]);
    clearRun(dir);
    const r = spl(dir, ["check", "dod", "S-401", "--dir", dir, "--no-oracle"], { cwd: elsewhere });
    expect(r.code, r.out).toBe(0);
    expect(ran(dir)).toEqual(["amber", "basil"]);
    expect(existsSync(join(elsewhere, "run.log"))).toBe(false);
  });

  it("spl hook stop --no-oracle started below the project", () => {
    const dir = repo(PASS);
    const below = join(dir, "src");
    const r = spl(dir, ["hook", "stop", "--no-oracle"], { input: stopInput(dir), cwd: below });
    expect(r.code, r.out).toBe(0);
    expect(ran(dir)).toEqual(["amber", "basil", "amber", "basil"]);
    expect(existsSync(join(below, "run.log"))).toBe(false);
  });
});

describe("S-037 AC3 (strict): spl hook stop --no-oracle keeps the Stop hook's deadline", () => {
  // The Stop hook must finish every check 1,700 s after it starts. A preloaded clock moves
  // Date.now() forward by 1,700 s minus SLACK_S as soon as run.log exists, that is once the first
  // command has run: the next command gets only the time left, and the second story's check
  // must not run at all.
  const SLACK_S = 4;
  const HANG = 'node -e "setTimeout(() => {}, 25000)"';
  const COMMANDS = ["node tools/step.mjs amber 0", HANG, "node tools/step.mjs basil 0"];

  function clock(dir: string): NodeJS.ProcessEnv {
    const folder = tempDir("spl-clock-");
    const file = join(folder, "clock.mjs");
    writeFileSync(
      file,
      [
        'import { existsSync } from "node:fs";',
        "const real = Date.now.bind(Date);",
        "const skew = Number(process.env.S037_SKEW_MS);",
        "const marker = process.env.S037_MARKER;",
        "Date.now = () => real() + (existsSync(marker) ? skew : 0);",
        "",
      ].join("\n"),
    );
    return {
      NODE_OPTIONS: `--import=${pathToFileURL(file).href}`,
      S037_SKEW_MS: String((1700 - SLACK_S) * 1000),
      S037_MARKER: join(dir, "run.log"),
    };
  }

  /** The stderr with the timeout's exact value, which depends on the moment, made generic. */
  const generic = (text: string) =>
    text.replace(/timed out after [\d.]+ s/g, "timed out after N s");

  it("cuts the command that runs past the deadline and skips the next story, as without the option", () => {
    const dir = repo(COMMANDS);
    const env = clock(dir);
    const without = spl(dir, ["hook", "stop"], { input: stopInput(dir), env });
    const ranWithout = ran(dir);
    clearRun(dir);
    const r = spl(dir, ["hook", "stop", "--no-oracle"], { input: stopInput(dir), env });
    // Without the option: the reference behaviour of `spl hook stop`.
    expect(without.code, without.out).toBe(2);
    expect(ranWithout).toEqual(["amber"]);
    expect(without.stderr).toMatch(/S-401[\s\S]*timed out after [\d.]+ s/);
    expect(without.stderr).toContain("S-402: the Definition of Done did not run");
    expect(without.ms).toBeLessThan(20_000);
    // With the option: the same deadline, messages and exit code.
    expect(r.code, r.out).toBe(2);
    expect(ran(dir)).toEqual(["amber"]);
    expect(r.ms).toBeLessThan(20_000);
    expect(generic(r.stderr)).toBe(generic(without.stderr));
    expect(r.stdout).toBe(without.stdout);
  }, 90_000);
});

describe("S-037 AC4 (strict): spl report tells the two kinds of dod_local failure apart", () => {
  const FAIL = ["node tools/step.mjs delta 5", "node tools/step.mjs ember 0"];

  const row = (r: Run, story: string) =>
    r.lines.find((l) => l.includes(story) && /dod_local/.test(l)) ?? "";

  it("a failure of spl move <story> verified, which checks the oracle, is not counted as skipped", () => {
    const dir = repo(FAIL);
    const move = spl(dir, ["move", "S-401", "verified", "--dir", dir]);
    expect(move.code).not.toBe(0);
    spl(dir, ["check", "dod", "S-401", "--dir", dir, "--no-oracle"]);
    const lines = ledger(dir);
    expect(lines.map((l) => [l.gate, l.command])).toEqual([
      ["dod_local", "spl move"],
      ["dod_local", "spl check dod --no-oracle"],
    ]);
    const r = spl(dir, ["report", "sprint-01", "--dir", dir]);
    expect(r.code, r.out).toBe(0);
    expect(row(r, "S-401")).toMatch(/dod_local: 1(?!\d)/);
    expect(row(r, "S-401")).toMatch(/dod_local \(oracle skipped\): 1(?!\d)/);
  });

  it("a line of spl check dod --no-oracle with ok: true is not a failure", () => {
    const dir = repo(FAIL);
    spl(dir, ["check", "dod", "S-402", "--dir", dir, "--no-oracle"]);
    spl(dir, ["check", "dod", "S-402", "--dir", dir, "--no-oracle"]);
    const [first] = ledger(dir);
    const passed = { ...first, ok: true };
    const file = join(dir, ".sprint", "ledger.jsonl");
    writeFileSync(file, `${readFileSync(file, "utf8")}${JSON.stringify(passed)}\n`);
    const r = spl(dir, ["report", "sprint-01", "--dir", dir]);
    expect(r.code, r.out).toBe(0);
    expect(row(r, "S-402")).toMatch(/dod_local \(oracle skipped\): 2(?!\d)/);
    expect(row(r, "S-402")).not.toMatch(/dod_local: /);
  });
});

describe("S-037 AC5 (strict): the plugin's Stop hook, as hooks.json runs it, passes no option", () => {
  it("every Stop hook in plugin/hooks/hooks.json ends in `spl hook stop` with no other argument", () => {
    const dir = repo(["node tools/step.mjs amber 0"]);
    const bin = join(dir, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    const record = join(dir, "args.txt");
    const stub = join(bin, "spl");
    writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${record}"\nexit 0\n`);
    chmodSync(stub, 0o755);
    const config = JSON.parse(readFileSync(join(PLUGIN, "hooks", "hooks.json"), "utf8")) as {
      hooks: { Stop: { hooks: { type: string; command: string; args?: string[] }[] }[] };
    };
    const hooks = config.hooks.Stop.flatMap((group) => group.hooks);
    expect(hooks.length).toBeGreaterThan(0);
    for (const hook of hooks) {
      rmSync(record, { force: true });
      expect(hook.type).toBe("command");
      const sub = (s: string) => s.split(PLACEHOLDER).join(PLUGIN);
      const r = spawnSync(sub(hook.command), (hook.args ?? []).map(sub), {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...GIT_ENV,
          CLAUDE_PROJECT_DIR: dir,
          CLAUDE_PLUGIN_ROOT: PLUGIN,
          PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
        },
        input: stopInput(dir),
      });
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      expect(readFileSync(record, "utf8").split("\n").filter(Boolean)).toEqual(["hook", "stop"]);
    }
  });
});
