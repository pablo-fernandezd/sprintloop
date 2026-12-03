import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-hook-unit-"));
  dirs.push(dir);
  cpSync(PROJECT, dir, { recursive: true });
  return dir;
}

function hook(event: string, dir: string, input: string) {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir };
  return spawnSync(process.execPath, [CLI, "hook", event], {
    cwd: dir,
    env,
    input,
    encoding: "utf8",
  });
}

describe("spl hook stop", () => {
  it("fails closed (2) on input that is not a JSON object", () => {
    const dir = project();
    for (const input of ["", "[]", "nope"]) expect(hook("stop", dir, input).status).toBe(2);
  });

  it("fails closed (2) when a story file cannot be read, since it may be in progress", () => {
    const dir = project();
    writeFileSync(join(dir, ".sprint", "stories", "S-303.md"), "---\nid: S-303\nstatus: [\n---\n");
    const r = hook("stop", dir, "{}");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("S-303");
  });

  it("lets the agent stop (0) when no story is in progress", () => {
    expect(hook("stop", project(), "{}").status).toBe(0);
  });
});

describe("spl hook session-end", () => {
  it("writes nothing and exits 1 without a session id", () => {
    const dir = project();
    const r = hook("session-end", dir, JSON.stringify({ cwd: dir }));
    expect(r.status).toBe(1);
    expect(() => readFileSync(join(dir, ".sprint", "ledger.jsonl"))).toThrow();
  });

  it("records the session with a null story when a story file is broken", () => {
    const dir = project();
    writeFileSync(join(dir, ".sprint", "stories", "S-303.md"), "---\nid: S-303\nstatus: [\n---\n");
    const r = hook("session-end", dir, JSON.stringify({ session_id: "s", cwd: dir }));
    expect(r.status).toBe(0);
    const line = JSON.parse(readFileSync(join(dir, ".sprint", "ledger.jsonl"), "utf8"));
    expect(line.story).toBeNull();
    expect(line.session_id).toBe("s");
  });
});
