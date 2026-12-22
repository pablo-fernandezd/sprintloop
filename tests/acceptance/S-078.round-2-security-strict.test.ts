// Stricter acceptance tests for S-078, written by the pull request's round 2 reviewer (ADR 8).
//
// They assert only what AC5 asks for, the decision of the file reached: for a write target that
// goes on after a wildcard, where the wildcard matches a link to a folder, and, from a folder that
// the command enters, for a path that goes back and for a wildcard in a linked folder.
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
  symlinkSync("../specs/accept", join(dir, "links/to-accept"));
  symlinkSync("../docs", join(dir, "links/free"));
});
afterAll(() => {
  if (dir !== "") rmSync(dir, { recursive: true, force: true });
});

function bash(command: string) {
  const r = spawnSync(process.execPath, [HOOK], {
    cwd: dir,
    input: JSON.stringify({
      session_id: "s",
      cwd: dir,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command },
    }),
    encoding: "utf8",
    env: { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), HOME: dir },
  });
  return { status: r.status, reason: r.stderr };
}

function expectDenied(commands: string[]) {
  for (const command of commands) {
    const r = bash(command);
    expect(r.status, command).toBe(2);
    expect(r.reason, command).toMatch(/S-471/);
    expect(r.reason, command).not.toMatch(/fail closed/);
  }
}
function expectAllowed(commands: string[]) {
  for (const command of commands) {
    const r = bash(command);
    expect(r.status, `${command}: ${r.reason}`).toBe(0);
  }
}

it("S-078 AC5 (strict): judges a write target that goes on after a wildcard", () => {
  expectDenied([
    "echo x > links/to-specs/accept/S-471.a.txt",
    "echo x > links/to-sp*/accept/S-471.a.txt",
    "echo x > links/to-spec?/accept/S-471.a.txt",
    "cp src/main.ts links/to-sp*/accept/S-473.b.txt",
    "echo x > links/to-sp*/accept/new.txt",
  ]);
  expectAllowed(["echo x > links/fr*/new.txt", "cp src/main.ts links/fr*/main.ts"]);
});

it("S-078 AC5 (strict): judges a path that goes back from a folder that the command enters", () => {
  expectDenied([
    "cd links && echo x > ../specs//accept/S-471.a.txt",
    "cd links && touch ../data/./golden/S-471/one.json",
    "cd links && mv ../specs /tmp/specs",
  ]);
  expectAllowed(["cd links && echo x > ../docs/new.txt", "cd links && touch ../src/main.ts"]);
});

it("S-078 AC5 (strict): judges a wildcard in a linked folder that stands in an entered folder", () => {
  expectDenied([
    "cd links && sed -i s/a/b/ to-accept/*",
    "cd links && touch to-accept/$name",
    "cd links && touch to-specs/*/new.txt",
  ]);
  expectAllowed(["cd links && sed -i s/a/b/ free/*"]);
});
