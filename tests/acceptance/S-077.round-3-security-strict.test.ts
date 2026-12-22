// S-077 AC3, strengthened in review round 3 (ADR 0008): other pathspec magic is denied for the git
// that runs, also when an earlier word of the command is `git` too. No network.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const HOOK = join(ROOT, "dist/hooks/protect-oracle/main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The fixture's project, with a story in progress and `patterns` protected too. */
function project(patterns: string[]): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s077-strict-")));
  dirs.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  const workflow = join(dir, ".sprint/workflow.yaml");
  const own = '    - "data/golden/**"\n';
  const text = readFileSync(workflow, "utf8");
  expect(text).toContain(own);
  const more = patterns.map((p) => `    - ${JSON.stringify(p)}\n`).join("");
  writeFileSync(workflow, text.replace(own, `${own}${more}`));
  return dir;
}

function pre(cwd: string, command: string): "allow" | "deny" {
  const r = spawnSync(process.execPath, [HOOK], {
    cwd,
    input: JSON.stringify({
      session_id: "s",
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command },
    }),
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: cwd },
  });
  expect([0, 2], r.stderr).toContain(r.status);
  return r.status === 2 ? "deny" : "allow";
}

describe("S-077 AC3: other pathspec magic, when git is not the first word", () => {
  it("is denied when another word before git's own is git too", () => {
    const dir = project(["*.golden"]);
    for (const start of ["sudo -u git git", "env -C git git"]) {
      for (const rest of ["restore --source=HEAD --", "clean -f --"]) {
        expect(pre(dir, `${start} ${rest} ':/b.golden'`), `${start} ${rest}`).toBe("deny");
        // the hook is at work: the same command on an unprotected plain name is allowed
        expect(pre(dir, `${start} ${rest} src/a.ts`), `${start} ${rest}`).toBe("allow");
      }
    }
  }, 30_000);
});
