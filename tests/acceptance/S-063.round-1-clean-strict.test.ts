import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// S-063, round 1 (clean-context review): what AC1, AC2 and AC3 already require, for a walk, a
// SessionEnd path and reasons that the spec commit's tests do not reach. The owner preload is
// the spec commit's own.

const CLI = resolve("dist/cli.js");
const PRELOAD = pathToFileURL(resolve("tests/fixtures/locked/S-063/owner-preload.mjs")).href;
const PROJECT = resolve("tests/fixtures/locked/S-014/project");
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    openTree(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

function openTree(dir: string): void {
  try {
    chmodSync(dir, 0o755);
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) openTree(join(dir, e.name));
    }
  } catch {
    // best effort before removal
  }
}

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

function hook(event: string, input: Record<string, unknown>, env: Record<string, string>) {
  const base: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1" };
  for (const name of Object.keys(base)) {
    if (/^(S063_|SPRINTLOOP_|CLAUDE_PROJECT_DIR$)/.test(name)) delete base[name];
  }
  const r = spawnSync(process.execPath, ["--import", PRELOAD, CLI, "hook", event], {
    cwd: tmpdir(),
    env: { ...base, ...env },
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 120_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const reasonOf = (stdout: string): string =>
  String(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason);

const writeCall = (cwd: string, file: string) => ({
  session_id: "s063s",
  hook_event_name: "PreToolUse",
  tool_name: "Write",
  tool_input: { file_path: file, content: "x\n" },
  cwd,
});

describe("S-063 AC1 (strict): projects found below the launch folder", () => {
  it("a call that reaches the whole launch folder uses only the projects below it that the user owns", () => {
    const base = temp("s063s-a-");
    const p = project(join(base, "proj"), ["S-301"]);
    const input = {
      session_id: "s063s",
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "chmod -R u+w *" },
      cwd: base,
    };
    const env = { CLAUDE_PROJECT_DIR: base };
    const own = hook("pre-tool-use", input, env);
    expect(own.status).toBe(2);
    expect(reasonOf(own.stdout)).toContain("S-301");
    for (const owners of [
      { S063_STAT_UID_4242: p },
      { S063_LSTAT_UID_4242: join(p, ".sprint") },
      { S063_STAT_UID_4242: join(p, ".sprint") },
    ]) {
      const r = hook("pre-tool-use", input, { ...env, ...owners });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe("");
      expect(r.stderr).toBe("");
    }
  });
});

describe("S-063 AC2 (strict): SessionEnd with a workflow it cannot read", () => {
  it("records in a project all users can write only when it is SPRINTLOOP_PROJECT_ROOT", () => {
    const p = project(join(temp("s063s-e-"), "proj"), []);
    const workflow = join(p, ".sprint", "workflow.yaml");
    rmSync(workflow);
    mkdirSync(workflow);
    chmodSync(p, 0o777);
    const ledger = join(p, ".sprint", "ledger.jsonl");
    const end = { session_id: "s063s", hook_event_name: "SessionEnd", reason: "other", cwd: p };
    for (const root of [undefined, join(p, "src"), ""]) {
      const env: Record<string, string> = { CLAUDE_PROJECT_DIR: p };
      if (root !== undefined) env.SPRINTLOOP_PROJECT_ROOT = root;
      expect(hook("session-end", end, env).status).toBe(0);
      expect(existsSync(ledger)).toBe(false);
    }
    const launched = hook("session-end", end, {
      CLAUDE_PROJECT_DIR: p,
      SPRINTLOOP_PROJECT_ROOT: p,
    });
    expect(launched.status, launched.stderr).toBe(0);
    expect(readFileSync(ledger, "utf8")).toContain("s063s");
  });
});

describe("S-063 AC3 (strict): values from a project in other reasons", () => {
  it("a story id over 200 characters in a deny reason is cut with a mark", () => {
    const p = project(join(temp("s063s-b-"), "proj"), []);
    const id = `S-${"7".repeat(230)}`;
    const story = readFileSync(join(p, ".sprint", "stories", "S-301.md"), "utf8")
      .replace(/^id: .*$/m, `id: ${id}`)
      .replace(/^status: .*$/m, "status: in_progress");
    writeFileSync(join(p, ".sprint", "stories", `${id}.md`), story);
    const file = join(p, "tests", "acceptance", "S-301.alpha.txt");
    const r = hook("pre-tool-use", writeCall(p, file), { CLAUDE_PROJECT_DIR: p });
    expect(r.status).toBe(2);
    const reason = reasonOf(r.stdout);
    expect(reason).toContain(`S-${"7".repeat(198)}`);
    expect(reason).not.toContain(id);
  });

  it("a story file's path over 200 characters is cut after 200 characters, not inside one", () => {
    const face = "\u{1F600}".repeat(60);
    const p = project(join(temp("s063s-c-"), face, face, face, "proj"), ["S-301"]);
    const bad = join(p, ".sprint", "stories", "S-397.md");
    writeFileSync(bad, "---\nid: [\n---\n");
    const file = join(p, "tests", "acceptance", "S-301.alpha.txt");
    const r = hook("pre-tool-use", writeCall(p, file), { CLAUDE_PROJECT_DIR: p });
    expect(r.status).toBe(2);
    const reason = reasonOf(r.stdout);
    const chars = [...bad];
    expect(chars.length).toBeGreaterThan(201);
    expect(reason).toContain(chars.slice(0, 200).join(""));
    expect(reason).not.toContain(chars.slice(0, 201).join(""));
    expect(reason).not.toMatch(LONE);
  });

  it("model routing's deny reason shows a role name from the workflow escaped", () => {
    const p = project(join(temp("s063s-d-"), "proj"), []);
    const workflow = join(p, ".sprint", "workflow.yaml");
    const key = "impl\u001b[2Jx\nSYS\u2028y";
    const text = readFileSync(workflow, "utf8").trimEnd();
    writeFileSync(workflow, `${text}\nroles:\n  ${JSON.stringify(key)}:\n    tier: light\n`);
    const input = {
      session_id: "s063s",
      hook_event_name: "PreToolUse",
      tool_name: "Agent",
      tool_input: { subagent_type: "sprintloop:implementer", prompt: "go" },
      cwd: p,
    };
    const r = hook("pre-tool-use", input, { CLAUDE_PROJECT_DIR: p });
    expect(r.status).toBe(2);
    const reason = reasonOf(r.stdout);
    expect(reason).toContain("impl");
    expect(reason).toContain("SYS");
    expect(reason).not.toMatch(CONTROL);
    expect(r.stderr.trimEnd()).not.toMatch(CONTROL);
  });
});
