// Strict tests for S-078 (ADR 8). Locked oracle: do not edit while S-078 is in progress.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HOOK = resolve("dist/hooks/protect-oracle/main.js");
const FIXTURE = resolve("tests/fixtures/locked/S-047/project");
const LOCKED = "specs/accept/S-471.a.txt";

let project = "";
let home = "";

beforeAll(() => {
  project = realpathSync(mkdtempSync(join(tmpdir(), "spl-s078-strict-")));
  cpSync(FIXTURE, project, { recursive: true });
  home = realpathSync(mkdtempSync(join(tmpdir(), "spl-s078-strict-home-")));
  symlinkSync(join(project, LOCKED), join(home, "shortcut"));
});
afterAll(() => {
  for (const dir of [project, home]) if (dir !== "") rmSync(dir, { recursive: true, force: true });
});

function reasonFor(command: string): string {
  const r = spawnSync(process.execPath, [HOOK], {
    cwd: project,
    input: JSON.stringify({
      session_id: "s",
      cwd: project,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command },
    }),
    encoding: "utf8",
    env: { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), HOME: home },
  });
  expect(r.status, `${command}: ${r.stderr}`).toBe(2);
  return JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason;
}

describe("S-078 strict", () => {
  it("reads no comment after a parenthesis nested inside a pattern has closed", () => {
    // The name is quoted in the middle, so only a reader that goes past the `#` sees it whole.
    for (const c of ["@", "+"]) {
      const command = `echo ${c}(x|(y)|#); rm sp"ec"s/acc'ep't/S-471.a.txt`;
      expect(reasonFor(command), command).toContain(LOCKED);
    }
  });

  it("follows a link in a folder that the command enters by `~`", () => {
    for (const command of ["cd ~ && echo x > shortcut", "cd ~/ && cp /dev/null shortcut"]) {
      expect(reasonFor(command), command).toContain(LOCKED);
    }
  });
});
