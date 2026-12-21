import { spawnSync } from "node:child_process";
import {
  cpSync,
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
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// S-063, round 2 (ADR 0008): a `.sprint` that another user owns is skipped by every hook even
// when it cannot be followed (AC1), and text read from a project's files is escaped in the
// hooks' fail-closed messages too (AC3).

const CLI = resolve("dist/cli.js");
const PRELOAD = pathToFileURL(resolve("tests/fixtures/locked/S-063/owner-preload.mjs")).href;
const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const RAW = /[\u2028\u2029\u202e]/;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** A copy of S-014's fixture project at `dir`, with `inProgress` in progress. */
function project(dir: string, inProgress: string[]): string {
  mkdirSync(dir, { recursive: true });
  cpSync(PROJECT, dir, { recursive: true });
  for (const id of inProgress) setStatus(dir, id, "in_progress");
  return dir;
}

function setStatus(dir: string, id: string, status: string): void {
  const file = join(dir, ".sprint", "stories", `${id}.md`);
  writeFileSync(file, readFileSync(file, "utf8").replace(/^status: .*$/m, `status: ${status}`));
}

function git(dir: string, ...args: string[]): void {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  Object.assign(env, { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid" });
  Object.assign(env, { GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" });
  const r = spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
}

type Run = { env?: Record<string, string>; lstat4242?: string[]; cwd?: string };

/** `spl hook <event>` with the owner preload; `lstat4242` paths report uid 4242 to `lstatSync`. */
function hook(event: string, input: Record<string, unknown>, run: Run = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(S063_|SPRINTLOOP_|SPL_|CLAUDE_PROJECT_DIR$)/.test(name)) delete env[name];
  }
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" });
  Object.assign(env, run.env ?? {}, { S063_LSTAT_UID_4242: (run.lstat4242 ?? []).join("\n") });
  const r = spawnSync(process.execPath, ["--import", PRELOAD, CLI, "hook", event], {
    cwd: run.cwd ?? tmpdir(),
    env,
    input: JSON.stringify({ session_id: "s063", ...input }),
    encoding: "utf8",
    timeout: 120_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const write = (cwd: string, file: string) => ({
  hook_event_name: "PreToolUse",
  tool_name: "Write",
  tool_input: { file_path: file, content: "x\n" },
  cwd,
});

const quiet = (r: { status: number | null; stdout: string; stderr: string }) => {
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout).toBe("");
  expect(r.stderr).toBe("");
};

describe("S-063 round 2: a .sprint that cannot be followed, and fail-closed messages", () => {
  it("a looping .sprint link another user owns, below the user's own project, is skipped by every hook", () => {
    const outer = project(join(temp("s063-r2-a-"), "outer"), ["S-301"]);
    const inner = join(outer, "work", "inner");
    mkdirSync(inner, { recursive: true });
    const loop = join(inner, ".sprint");
    symlinkSync(loop, loop);
    git(outer, "init", "-q", "-b", "main");
    git(outer, "add", "-A");
    git(outer, "commit", "-q", "-m", "fixture");
    const run = { env: { CLAUDE_PROJECT_DIR: inner }, lstat4242: [loop], cwd: inner };
    const locked = hook(
      "pre-tool-use",
      write(inner, join(outer, "tests", "acceptance", "S-301.alpha.txt")),
      run,
    );
    expect(locked.status, locked.stderr).toBe(2);
    expect(locked.stderr).toContain("S-301");
    expect(locked.stderr).not.toContain("ELOOP");
    quiet(hook("pre-tool-use", write(inner, join(inner, "notes.txt")), run));
    const agent = { subagent_type: "sprintloop:implementer", prompt: "go" };
    quiet(
      hook(
        "pre-tool-use",
        { hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: agent, cwd: inner },
        run,
      ),
    );
    quiet(
      hook(
        "post-tool-use",
        {
          hook_event_name: "PostToolUse",
          tool_name: "Bash",
          tool_input: { command: "true" },
          tool_response: {},
          cwd: inner,
        },
        run,
      ),
    );
    setStatus(outer, "S-301", "specified");
    quiet(hook("stop", { hook_event_name: "Stop", cwd: inner }, run));
    const end = hook(
      "session-end",
      { hook_event_name: "SessionEnd", reason: "other", cwd: inner },
      run,
    );
    expect(end.status, end.stderr).toBe(0);
    expect(existsSync(join(outer, ".sprint", "ledger.jsonl"))).toBe(true);
  });

  it("PostToolUse: text from the project's .git file in the fail-closed message is escaped", () => {
    const p = project(join(temp("s063-r2-b-"), "proj"), ["S-301"]);
    writeFileSync(join(p, ".git"), "gitdir: /nonexistent/s063\u2028gitdir\u202ex\n");
    const input = {
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: "true" },
      tool_response: {},
      cwd: p,
    };
    const r = hook("post-tool-use", input, { env: { CLAUDE_PROJECT_DIR: p }, cwd: p });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("s063");
    expect(r.stderr).not.toMatch(RAW);
  });

  it("Stop: a story file's path in the fail-closed message is escaped", () => {
    const p = project(join(temp("s063-r2-c-"), "proj"), []);
    writeFileSync(join(p, ".sprint", "stories", "S-399\u2028x\u202ey.md"), "x\n");
    const expected = join(temp("s063-r2-d-"), "expect.json");
    writeFileSync(expected, "{}");
    const env = { CLAUDE_PROJECT_DIR: p, SPL_BENCH_EXPECT: expected };
    const r = hook("stop", { hook_event_name: "Stop", cwd: p }, { env, cwd: p });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("S-399");
    expect(r.stderr).not.toMatch(RAW);
  });
});
