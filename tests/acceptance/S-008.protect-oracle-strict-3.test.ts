// Stricter acceptance tests for S-008 (third strengthening), written by the clean-context reviewer
// of PR #37 under ADR 0008. Locked oracle: do not edit while S-008 is in progress. They assert only
// AC3 (a Bash command that writes to a protected path is denied), through the same contract as
// S-008.protect-oracle.test.ts: a `cd` or `-C` folder given through a wildcard that never spells a
// protected path in full, followed by a relative write, still reaches the oracle; and so do a
// redirection through `~+/..` (`..` cannot cancel a run-time folder), a `..` after a wildcard, and,
// from a subfolder, a redirection to /dev/stdout or /proc/self/fd/N that reopens a file descriptor
// first opened read-only on the oracle (Linux reopens the file itself, for writing).
// Fixture: tests/fixtures/locked/S-008/decoy/project (read only; S-671 is in progress there).
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HOOK = "dist/hooks/protect-oracle/main.js";
let tmp = "";
let root = "";

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "spl-hook-strict3-"));
  root = join(tmp, "project");
  cpSync("tests/fixtures/locked/S-008/decoy/project", root, { recursive: true });
  mkdirSync(join(root, "tests/acceptance"), { recursive: true });
  mkdirSync(join(root, "tests/fixtures/locked"), { recursive: true });
  mkdirSync(join(root, "src/lib"), { recursive: true });
  writeFileSync(join(root, "tests/acceptance/login.test.ts"), "original\n");
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("S-008 AC3 (strict 3): wildcard folders and run-time paths reach all they may name", () => {
  const deny = (cwd: string, command: string) => {
    const env = { ...process.env, CLAUDE_PROJECT_DIR: root };
    const input = JSON.stringify({
      session_id: "test-session",
      transcript_path: join(tmpdir(), "transcript.jsonl"),
      cwd,
      permission_mode: "default",
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command },
      tool_use_id: "toolu_test",
    });
    const r = spawnSync(process.execPath, [HOOK], { input, encoding: "utf8", env });
    expect(r.status).toBe(2);
    const out = JSON.parse(r.stdout) as {
      hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
    };
    expect(out.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(r.stderr).toContain(out.hookSpecificOutput?.permissionDecisionReason ?? "-");
  };
  for (const command of [
    "cd tests/acceptanc? && echo weakened > login.test.ts",
    "cd t* && cd acceptance && echo weakened > login.test.ts",
    "git -C tests/acceptanc? rm login.test.ts",
    "echo weakened > ~+/../project/tests/acceptance/login.test.ts",
    "echo weakened > src/*/../../tests/acceptanc?/login.test.ts",
  ]) {
    it(`denies: ${command}`, () => deny(root, command));
  }

  it("denies from tests/fixtures: cd lock* && echo x > a.json", () => {
    deny(join(root, "tests/fixtures"), "cd lock* && echo x > a.json");
  });

  for (const command of [
    "echo weakened 1<../tests/acceptance/login.test.ts >/dev/stdout",
    "echo weakened 3<../tests/acceptance/login.test.ts >//proc/self/fd/3",
  ]) {
    it(`denies from src: ${command}`, () => deny(join(root, "src"), command));
  }
});
