// Strict additions for S-047 AC6 (ADR 0008): `git restore` is allowed only from HEAD. A restore with
// no `--source` takes the index (which `git add` can fill with a changed locked file), and a second
// `--source` takes another ref; both are "another ref" in the sense of AC6 and must stay denied.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const PRE_HOOK = join(ROOT, "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const A = "specs/accept/S-471.a.txt";
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function pre(command: string) {
  const dir = mkdtempSync(join(tmpdir(), "s047-strict-"));
  dirs.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  const input = JSON.stringify({
    cwd: dir,
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
  });
  const env = { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), HOME: dir };
  return spawnSync(process.execPath, [PRE_HOOK], { input, encoding: "utf8", env });
}

describe("S-047 AC6 strict: a restore is allowed only from HEAD", () => {
  const denied = [
    `git restore --worktree -- ${A}`,
    `git restore -- ${A}`,
    `git restore --staged --worktree -- ${A}`,
    `git restore --source=HEAD --source main -- ${A}`,
    `git restore --source=HEAD --source=main -- ${A}`,
  ];
  for (const command of denied) {
    it(`denies: ${command}`, () => {
      const r = pre(command);
      expect(r.status).toBe(2);
      const out = JSON.parse(r.stdout) as { hookSpecificOutput?: { permissionDecision?: string } };
      expect(out.hookSpecificOutput?.permissionDecision).toBe("deny");
    });
  }
});
