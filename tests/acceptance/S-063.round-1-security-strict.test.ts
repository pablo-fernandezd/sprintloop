import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// S-063, round 1 (ADR 0008): every walk of the hooks uses only projects the user or root owns,
// the one below the session's own project included (AC1), and a value read from a project is
// cut at 200 characters, never inside one (AC3).

const CLI = resolve("dist/cli.js");
const PRELOAD = pathToFileURL(resolve("tests/fixtures/locked/S-063/owner-preload.mjs")).href;
const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]|\ufffd/;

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
  for (const id of inProgress) {
    const file = join(dir, ".sprint", "stories", `${id}.md`);
    writeFileSync(file, readFileSync(file, "utf8").replace(/^status: .*$/m, "status: in_progress"));
  }
  return dir;
}

function addProtected(dir: string, patterns: string[]): void {
  const workflow = join(dir, ".sprint", "workflow.yaml");
  const extra = patterns.map((p) => `    - ${JSON.stringify(p)}\n`).join("");
  const text = readFileSync(workflow, "utf8").replace(
    /(\s+- "tests\/fixtures\/locked\/\*\*"\n)/,
    `$1${extra}`,
  );
  writeFileSync(workflow, text);
}

/** `spl hook pre-tool-use` with the owner preload; `other` paths report uid 4242 to `statSync`. */
function preToolUse(input: Record<string, unknown>, anchor: string, other: string[] = []) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(S063_|SPRINTLOOP_|CLAUDE_PROJECT_DIR$)/.test(name)) delete env[name];
  }
  Object.assign(env, { CLAUDE_PROJECT_DIR: anchor, S063_STAT_UID_4242: other.join("\n") });
  const r = spawnSync(process.execPath, ["--import", PRELOAD, CLI, "hook", "pre-tool-use"], {
    cwd: anchor,
    env,
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 120_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const reasonOf = (stdout: string): string =>
  String(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason);

describe("S-063 round 1: every walk, and the cut", () => {
  it("a project below the session's own one is not read when another user owns its folder", () => {
    const own = project(join(temp("s063-rs-a-"), "proj"), []);
    const below = project(join(own, "vendor", "sub"), ["S-301"]);
    const call = {
      session_id: "s063",
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "rm -r vendor" },
      cwd: own,
    };
    const mine = preToolUse(call, own);
    expect(mine.status, mine.stderr).toBe(2);
    expect(reasonOf(mine.stdout)).toContain("S-301");
    const theirs = preToolUse(call, own, [below]);
    expect(theirs.status, theirs.stderr).toBe(0);
    expect(theirs.stdout).toBe("");
    expect(theirs.stderr).toBe("");
  });

  it("a value of characters outside the BMP is cut at 200 characters, never inside one", () => {
    const p = project(join(temp("s063-rs-b-"), "proj"), ["S-302"]);
    const part = "\u{1F600}".repeat(50);
    const pattern = `tests/${part}/${part}/${part}/${part}/**`;
    addProtected(p, [pattern]);
    const file = join(p, "tests", part, part, part, part, "f.txt");
    const call = {
      session_id: "s063",
      hook_event_name: "PreToolUse",
      tool_name: "Write",
      tool_input: { file_path: file, content: "x\n" },
      cwd: p,
    };
    const r = preToolUse(call, p);
    expect(r.status, r.stderr).toBe(2);
    const reason = reasonOf(r.stdout);
    expect(reason).toContain("S-302");
    const chars = [...pattern];
    expect(reason).toContain(`"${chars.slice(0, 200).join("")}`);
    expect(reason).not.toContain(chars.slice(0, 201).join(""));
    expect(reason).not.toMatch(LONE);
  });

  it("text from a workflow that fails to parse, or whose roles fail, is shown escaped", () => {
    const p = project(join(temp("s063-rs-c-"), "proj"), ["S-301"]);
    const workflow = join(p, ".sprint", "workflow.yaml");
    const good = readFileSync(workflow, "utf8");
    writeFileSync(workflow, "oracle:\n  protected_paths: *ab\u2028cd\n");
    const write = {
      session_id: "s063",
      hook_event_name: "PreToolUse",
      tool_name: "Write",
      tool_input: { file_path: join(p, "src", "app.txt"), content: "x\n" },
      cwd: p,
    };
    const broken = preToolUse(write, p);
    expect(broken.status, broken.stderr).toBe(2);
    expect(reasonOf(broken.stdout)).toContain("ab");
    expect(reasonOf(broken.stdout)).not.toMatch(/[\u2028\u2029]/);
    writeFileSync(
      workflow,
      `${good.trimEnd()}\nroles:\n  implementer:\n    tier: light\n  ab\u2028cd:\n    tier: light\n`,
    );
    const agent = {
      session_id: "s063",
      hook_event_name: "PreToolUse",
      tool_name: "Agent",
      tool_input: { subagent_type: "sprintloop:implementer", prompt: "go" },
      cwd: p,
    };
    const roles = preToolUse(agent, p);
    expect(roles.status, roles.stderr).toBe(2);
    expect(reasonOf(roles.stdout)).toContain("implementer");
    expect(reasonOf(roles.stdout)).not.toMatch(/[\u2028\u2029]/);
  });
});
