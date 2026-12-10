// Reviewer-written acceptance tests for S-047 (ADR 0008), round 7 clean-context review. Passes at
// head be085df. Locked oracle: do not edit while S-047 is in progress.
//
// Bash removes a backslash-newline inside double quotes before `python3 -c` or `node -e` runs, so a
// protected name split that way is still named in the command (round 6 locked this for the default
// folder patterns). Each half of the round 6 fix has its own job, and no locked or strict test
// needed either half alone:
// - AC6: with a root-level pattern (`*.golden`) only the words of the call can name the file, since
//   the pattern has no folder for the text check: the words must be read joined.
// - AC6: the text check must read the joined text as well: a protected name glued to the character
//   in front of it (`'x,spe\<newline>cs/...'.split(',').pop()`) is no word of its own.
// The hook's own restore command stays allowed.
//
// Same fixture as S-047.oracle-by-git-state.test.ts; no network.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const PRE_HOOK = join(ROOT, "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const PATH_DIRS = [dirname(process.execPath), "/usr/bin", "/bin"];
const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function git(dir: string, args: string[]): void {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** The fixture in a new folder (S-471 and S-473 in progress), with `extra` protected patterns and
 * the `files` committed. */
function project(extra: string[], files: [string, string][]): string {
  const dir = tempDir("spl-s047r7-");
  cpSync(FIXTURE, dir, { recursive: true });
  const workflow = join(dir, ".sprint/workflow.yaml");
  const lines = extra.map((p) => `    - "${p}"\n`).join("");
  const text = readFileSync(workflow, "utf8");
  writeFileSync(
    workflow,
    text.replace('    - "data/golden/**"\n', `    - "data/golden/**"\n${lines}`),
  );
  for (const [name, content] of files) writeFileSync(join(dir, name), content);
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "test(S-471): lock acceptance tests"]);
  return dir;
}

function pre(cwd: string, command: string): "allow" | "deny" {
  const input = { cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } };
  const r = spawnSync(process.execPath, [PRE_HOOK], {
    cwd,
    input: JSON.stringify({ session_id: "s", ...input }),
    encoding: "utf8",
    env: { PATH: PATH_DIRS.join(delimiter), HOME: tempDir("h-") },
  });
  const out = (r.stdout ?? "").trim() === "" ? {} : JSON.parse(r.stdout);
  return out.hookSpecificOutput?.permissionDecision === "deny" ? "deny" : "allow";
}

const J = "\\\n"; // a backslash-newline, which bash removes inside double quotes

describe("S-047 AC6 (strict): a joined name under a root-level pattern", () => {
  it("denies python3 -c and node -e writing a protected root file named with a line join", () => {
    const dir = project(["*.golden"], [["S-471.golden", "original\n"]]);
    for (const name of [`S-471.gol${J}den`, `S-471.${J}golden`]) {
      for (const command of [
        `python3 -c "open('${name}','w')"`,
        `node -e "require('fs').writeFileSync('${name}','x')"`,
      ]) {
        expect(pre(dir, command), JSON.stringify(command)).toBe("deny");
      }
    }
    const restore = "git restore --source=HEAD --staged --worktree -- S-471.golden";
    expect(pre(dir, restore)).toBe("allow");
  });
});

describe("S-047 AC6 (strict): a joined name glued to the text before it", () => {
  it("denies python3 -c and node -e writing a protected file named that way", () => {
    const dir = project([], []);
    const name = `x,spe${J}cs/accept/S-471.a.txt`;
    for (const command of [
      `python3 -c "open('${name}'.split(',').pop(),'w')"`,
      `node -e "require('fs').writeFileSync('${name}'.slice(2),'x')"`,
    ]) {
      expect(pre(dir, command), JSON.stringify(command)).toBe("deny");
    }
    const restore = "git restore --source=HEAD --staged --worktree -- specs/accept/S-471.a.txt";
    expect(pre(dir, restore)).toBe("allow");
  });
});
