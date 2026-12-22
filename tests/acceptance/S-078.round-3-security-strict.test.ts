// Stricter acceptance tests for S-078, from the pull request's round 3 review (ADR 8).
//
// AC5: a call that names one folder twice, once as a plain target and once with a second wildcard
// after it, gets the decision of the stricter reading in either order. AC4: Monitor runs a POSIX
// shell too, so a word made only of backslashes is no path there.
// Every call goes to the built hook as JSON on stdin; no command runs. No network.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const HOOK = join(resolve("."), "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(resolve("."), "tests/fixtures/locked/S-047/project");
let dir = "";

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s078-strict-")));
  cpSync(FIXTURE, dir, { recursive: true });
  for (const d of ["docs", "links"]) mkdirSync(join(dir, d));
  symlinkSync("../specs", join(dir, "links/to-specs"));
  symlinkSync("../docs", join(dir, "links/free"));
});
afterAll(() => {
  if (dir !== "") rmSync(dir, { recursive: true, force: true });
});

function call(tool: string, command: string) {
  const r = spawnSync(process.execPath, [HOOK], {
    cwd: dir,
    input: JSON.stringify({
      session_id: "s",
      cwd: dir,
      hook_event_name: "PreToolUse",
      tool_name: tool,
      tool_input: { command },
    }),
    encoding: "utf8",
    env: { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), HOME: dir },
  });
  return { status: r.status, reason: r.stderr };
}

it("S-078 AC5 (strict): judges a folder named twice by the stricter of the two readings", () => {
  const plain = "cp src/main.ts links/to-specs/";
  const wild = "echo x > links/to-sp*/acc*/S-471.a.txt";
  for (const command of [`${plain} && ${wild}`, `${wild} && ${plain}`]) {
    const r = call("Bash", command);
    expect(r.status, command).toBe(2);
    expect(r.reason, command).toMatch(/S-471/);
    expect(r.reason, command).not.toMatch(/fail closed/);
  }
  const free = "cp src/main.ts links/free/ && echo x > links/fr*/new*/x.txt";
  for (const command of [plain, free]) {
    const r = call("Bash", command);
    expect(r.status, `${command}: ${r.reason}`).toBe(0);
  }
});

it("S-078 AC4 (strict): takes a word of backslashes for no path in Monitor as in Bash", () => {
  for (const tool of ["Bash", "Monitor"]) {
    const r = call(tool, "cut -d'\\' -f1 src/main.ts > /tmp/o");
    expect(r.status, `${tool}: ${r.reason}`).toBe(0);
    const locked = call(tool, "cut -d'\\' -f1 src/main.ts > specs/accept/S-471.a.txt");
    expect(locked.status, tool).toBe(2);
    expect(locked.reason, tool).toMatch(/S-471/);
  }
});
