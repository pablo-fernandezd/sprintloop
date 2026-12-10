// Reviewer-written acceptance tests for S-047 (ADR 0008), round 7 clean-context review (B1). Fails
// at head be085df; passes with the round 7 fix. Locked oracle: do not edit while S-047 is in progress.
//
// AC6: inside double quotes bash keeps an escaped backslash before a newline (`\\`+newline gives
// `\`+newline), and `python3 -c` and `node -e` then join the two lines inside a string literal, so the
// program writes the protected file the command names across the join. Round 6 joined every
// `\`+newline, also an escaped one, which bash does not do, and so read `.\sprint` or `S\-471.golden`
// where the program writes `.sprint` or `S-471.golden` (main denies these forms). The hook's own
// restore command stays allowed.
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

const JJ = "\\\\\n"; // an escaped backslash and a newline: bash keeps both; python3 and node join them

describe("S-047 AC6 (strict): a name split by an escaped backslash and a newline", () => {
  it("denies python3 -c and node -e writing a protected file named that way", () => {
    const dir = project(["*.golden"], [["S-471.golden", "original\n"]]);
    const names = [
      `S${JJ}-471.golden`,
      `S-471.gol${JJ}den`,
      `s${JJ}pecs/accept/S-471.a.txt`,
      `specs/accept/S-471${JJ}.a.txt`,
    ];
    for (const name of names) {
      for (const command of [
        `python3 -c "open('${name}','w')"`,
        `node -e "require('fs').writeFileSync('${name}','x')"`,
      ]) {
        expect(pre(dir, command), JSON.stringify(command)).toBe("deny");
      }
    }
    for (const file of ["S-471.golden", "specs/accept/S-471.a.txt"]) {
      const restore = `git restore --source=HEAD --staged --worktree -- ${file}`;
      expect(pre(dir, restore)).toBe("allow");
    }
  });
});
