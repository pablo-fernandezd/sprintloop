import { spawnSync } from "node:child_process";
import {
  cpSync,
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
import { afterEach, describe, expect, it } from "vitest";
import { ownedProject } from "../../../src/hooks/owner.js";
import { decide } from "../../../src/hooks/protect-oracle/policy.js";
import { postToolUse } from "../../../src/hooks/protect-oracle/state.js";

const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const CLI = resolve("dist/cli.js");
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(dir: string, inProgress: string[]): string {
  mkdirSync(dir, { recursive: true });
  cpSync(PROJECT, dir, { recursive: true });
  for (const id of inProgress) {
    const file = join(dir, ".sprint", "stories", `${id}.md`);
    writeFileSync(file, readFileSync(file, "utf8").replace(/^status: .*$/m, "status: in_progress"));
  }
  return dir;
}

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-walks-")));
  dirs.push(dir);
  return dir;
}

const write = (cwd: string, file: string) => ({
  tool_name: "Write",
  tool_input: { file_path: file, content: "x\n" },
  cwd,
});

describe("a .sprint that cannot be followed", () => {
  it("is skipped like a refused one: the owned project above still decides", () => {
    const outer = project(join(temp(), "outer"), ["S-301"]);
    const inner = join(outer, "src", "inner");
    mkdirSync(inner, { recursive: true });
    symlinkSync(join(inner, ".sprint"), join(inner, ".sprint")); // a link to itself
    expect(ownedProject(inner)).toBe(false);
    const env = { CLAUDE_PROJECT_DIR: inner, HOME: tmpdir() };
    expect(decide(write(inner, join(inner, "f.txt")), env)).toEqual({ decision: "allow" });
    const locked = join(outer, "tests", "acceptance", "S-301.alpha.txt");
    const denied = decide(write(inner, locked), env);
    expect(denied.decision).toBe("deny");
    expect(JSON.stringify(denied)).toContain("S-301");
  });
});

describe("fail-closed messages escape the folder's name", () => {
  it("PostToolUse: a project outside git, in a folder named with a control character", () => {
    const p = project(join(temp(), "pro\u001b[1mj"), ["S-301"]);
    const input = JSON.stringify({ tool_name: "Bash", tool_input: {}, cwd: p });
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir(), CLAUDE_PROJECT_DIR: p };
    const { code, message } = postToolUse(input, env);
    expect(code).toBe(2);
    expect(message).toContain("failed closed");
    expect(message).toContain("pro?[1mj");
    expect(message).not.toMatch(CONTROL);
  });

  it("Stop: a workflow.yaml that is not a regular file, in a folder named with a control character", () => {
    const p = project(join(temp(), "st\u0007op"), ["S-301"]);
    const workflow = join(p, ".sprint", "workflow.yaml");
    rmSync(workflow);
    mkdirSync(workflow);
    const r = spawnSync(process.execPath, [CLI, "hook", "stop"], {
      cwd: p,
      env: { ...process.env, CLAUDE_PROJECT_DIR: p, SPRINTLOOP_PROJECT_ROOT: p },
      input: JSON.stringify({ session_id: "u", cwd: p }),
      encoding: "utf8",
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("failed closed");
    expect(r.stderr).toContain("st?op");
    expect(r.stderr.trimEnd()).not.toMatch(CONTROL);
  });
});
