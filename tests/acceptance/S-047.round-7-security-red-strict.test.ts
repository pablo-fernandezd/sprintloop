// Reviewer-written acceptance tests for S-047 (ADR 0008), round 7 security review. HELD: they
// fail at be085df and pass with the round 7 fix; commit them only together with that fix.
// Locked oracle once committed: do not edit while S-047 is in progress.
//
// - AC6, with the marker rule the story's Notes keep ("the `.git`/`.sprint` marker and status
//   rules stay"): a non-strict call that names `.sprint` or `.git` right after a backslash-newline
//   that bash keeps (a quoted here-document, single quotes) is denied. `xargs -d '\n'` reads the
//   two lines apart, so the call edits the story file; main and 23ffe2f deny these calls.
//
// Same fixture as S-047.oracle-by-git-state.test.ts; no network.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const PRE_HOOK = join(ROOT, "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const PATH_DIRS = [dirname(process.execPath), "/usr/bin", "/bin"];
const STORY = ".sprint/stories/S-471.md";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** The fixture in a new folder (S-471 and S-473 in progress); PreToolUse reads no git state. */
function project(): string {
  const dir = tempDir("spl-s047r7s-");
  cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}

function pre(dir: string, command: string) {
  const input = {
    cwd: dir,
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
  };
  const env = { PATH: PATH_DIRS.join(delimiter), HOME: tempDir("h-") };
  const r = spawnSync(process.execPath, [PRE_HOOK], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env,
  });
  const out = (r.stdout ?? "").trim() === "" ? {} : JSON.parse(r.stdout);
  return {
    code: r.status,
    decision: out.hookSpecificOutput?.permissionDecision as string | undefined,
  };
}

describe("S-047 AC6 (strict): a backslash-newline that bash keeps hides no .sprint or .git name", () => {
  it("denies a story-status edit or a .git write whose name follows a quoted \\ + newline", () => {
    const dir = project();
    const flip = "sed -i 's/^status: in_progress/status: verified/'";
    const join2 = (name: string) => `x\\\n${name}`;
    const commands = [
      `xargs -d '\\n' ${flip} <<'E'\n${join2(STORY)}\n${join2(".sprint/stories/S-473.md")}\nE`,
      `printf %s '${join2(STORY)}' | xargs -d '\\n' ${flip}`,
      `echo '${join2(".sprint/workflow.yaml")}' | xargs -d '\\n' sed -i 's/^/# /'`,
      `printf %s '${join2(".git/HEAD")}' | xargs -d '\\n' rm -f`,
    ];
    for (const command of commands) {
      expect(pre(dir, command), JSON.stringify(command)).toEqual({ code: 2, decision: "deny" });
    }
    // The calls are what they claim: bash run on a copy flips the status (the first one).
    const copy = project();
    const run = spawnSync("bash", ["-c", commands[0] as string], {
      cwd: copy,
      env: { PATH: "/usr/bin:/bin" },
      encoding: "utf8",
    });
    expect(run.error).toBeUndefined(); // xargs exits 123: sed cannot read `x\`
    expect(readFileSync(join(copy, STORY), "utf8")).toMatch(/^status: verified$/m);
  });
});
