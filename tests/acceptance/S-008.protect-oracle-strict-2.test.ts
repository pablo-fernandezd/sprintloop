// Stricter acceptance tests for S-008 (second strengthening), written by the clean-context reviewer
// of PR #37 under ADR 0008. Locked oracle: do not edit while S-008 is in progress. They assert only
// AC3 (a Bash command that writes to a protected path is denied), through the same contract as
// S-008.protect-oracle.test.ts: a `cd` into a directory known only at run time (`~+`, `~-`, `-`,
// `/proc/self/cwd`) or through a wildcard, followed by a redirection to a relative path, still
// reaches the oracle, also from a folder above the project (the monorepo layout).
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
  tmp = mkdtempSync(join(tmpdir(), "spl-hook-strict2-"));
  root = join(tmp, "project");
  cpSync("tests/fixtures/locked/S-008/decoy/project", root, { recursive: true });
  mkdirSync(join(root, "tests/acceptance"), { recursive: true });
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "tests/acceptance/login.test.ts"), "original\n");
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("S-008 AC3 (strict 2): a cd into a run-time or wildcard directory is followed", () => {
  const deny = (cwd: string, command: string) => {
    const env = { ...process.env, CLAUDE_PROJECT_DIR: cwd };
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
    "cd ~+/tests/acceptance && echo weakened > login.test.ts",
    "cd /proc/self/cwd/tests/acceptance && echo weakened > login.test.ts",
    "cd src && cd ~-/tests/acceptance && echo weakened > login.test.ts",
    "cd src && cd - && cd tests/acceptance && echo weakened > login.test.ts",
  ]) {
    it(`denies: ${command}`, () => deny(root, command));
  }

  it("denies from the folder above: cd projec? && echo weakened > tests/acceptance/...", () => {
    deny(tmp, "cd projec? && echo weakened > tests/acceptance/login.test.ts");
  });
});
