// S-077, round 1, security: what the oracle hook accepts reaches no unprotected file (AC3).
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const HOOK = join(ROOT, "dist/hooks/protect-oracle/main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const RESTORE = "git restore --source=HEAD -- ";
const CLEAN = "git clean -f -- ";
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

describe("S-077 AC3: an accepted :(glob) operand names locked files only", () => {
  it("denies a wildcard that also reaches a name the protected pattern leaves out", () => {
    const dir = project(["[!_]*.test.ts", "a[?]b.txt"]);
    for (const start of [RESTORE, CLEAN]) {
      // `*s.test.ts` also names `_helpers.test.ts`, and `a?b.txt` also names `axb.txt`.
      expect(pre(dir, `${start}':(glob)*s.test.ts'`)).toBe("deny");
      expect(pre(dir, `${start}':(glob)a?b.txt'`)).toBe("deny");
      expect(pre(dir, `${start}':(glob)a[?]b.txt'`)).toBe("allow");
    }
  }, 30_000);

  it("denies any other magic when git has an option or a path before the subcommand", () => {
    const dir = project(["*.golden"]);
    for (const git of ["git --no-pager", "command git", "/usr/bin/git"]) {
      for (const rest of ["restore --source=HEAD~1 --", "clean -f --"]) {
        expect(pre(dir, `${git} ${rest} ':/b.golden'`), `${git} ${rest}`).toBe("deny");
      }
    }
  }, 30_000);
});
