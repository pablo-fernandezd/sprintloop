// Strict tests for S-085 (ADR 0008): the ownership rules of the `cwd`'s project apply to the
// project at the top of its git checkout, a project that root owns included.
// Locked oracle: do not edit while S-085 is in progress.
//
// Each test runs the built CLI. A preload makes the current user 4242, who owns every path except
// the ones in OWNED_BY_ROOT, so that the tests need no second user.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const PRELOAD = `data:text/javascript,${encodeURIComponent(`
import { createRequire, syncBuiltinESMExports } from "node:module";
const fs = createRequire(process.execPath)("node:fs");
const rooted = new Set((process.env.OWNED_BY_ROOT ?? "").split("\\n"));
for (const fn of ["statSync", "lstatSync"]) {
  const real = fs[fn];
  fs[fn] = function owned(path, ...rest) {
    const st = real.call(this, path, ...rest);
    if (st !== undefined) st.uid = rooted.has(String(path)) ? 0 : 4242;
    return st;
  };
}
process.getuid = () => 4242;
syncBuiltinESMExports();
`)}`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s085-strict-")));
  dirs.push(dir);
  return dir;
}

/** A project at `dir`; with a `label`, S-301 is in progress and its Definition of Done passes. */
function project(dir: string, label?: string): string {
  mkdirSync(dir, { recursive: true });
  cpSync(PROJECT, dir, { recursive: true });
  if (label === undefined) return dir;
  const edit = (file: string, from: RegExp, to: string) => {
    const before = readFileSync(file, "utf8");
    expect(before, file).toMatch(from);
    writeFileSync(file, before.replace(from, to));
  };
  const step = `- node tools/step.mjs ${label} 0`;
  edit(join(dir, ".sprint", "workflow.yaml"), /- node tools\/step\.mjs .*$/m, step);
  edit(join(dir, ".sprint", "stories", "S-301.md"), /^status: .*$/m, "status: in_progress");
  return dir;
}

/** The top project of a checkout, and a project below it. */
function checkout(): { top: string; inner: string } {
  const top = project(join(temp(), "copy"), "oak");
  mkdirSync(join(top, ".git"));
  writeFileSync(join(top, ".git", "HEAD"), "ref: refs/heads/main\n");
  return { top, inner: project(join(top, "src", "inner")) };
}

function stop(cwd: string, rooted: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(SPRINTLOOP_|SPL_|GIT_)/.test(name)) delete env[name];
  }
  const args = ["--import", PRELOAD, CLI, "hook", "stop", "--no-oracle"];
  const r = spawnSync(process.execPath, args, {
    cwd: temp(),
    env: {
      ...env,
      CLAUDE_PROJECT_DIR: temp(),
      SPRINTLOOP_CHECKOUTS: dirs.join(delimiter), // whose commands run is S-091's
      OWNED_BY_ROOT: rooted.join("\n"),
    },
    input: JSON.stringify({ session_id: "s085", hook_event_name: "Stop", cwd }),
    encoding: "utf8",
    timeout: 60_000,
  });
  return { code: r.status, stderr: r.stderr };
}

const ran = (dir: string) => existsSync(join(dir, "run.log"));

describe("S-085 AC1: the ownership rules of the cwd's project apply to the top one", () => {
  it("the user's own top project is judged", () => {
    const { top, inner } = checkout();
    const r = stop(inner, []);
    expect(r.code, r.stderr).toBe(0);
    expect(ran(top)).toBe(true);
  });

  it.each([
    ["the nearest project", false],
    ["the top project", true],
  ])("%s, owned by root: the stop is blocked and nothing runs", (_name, below) => {
    const { top, inner } = checkout();
    const r = stop(below ? inner : top, [top]);
    expect(r.code, r.stderr).toBe(2);
    expect(r.stderr).toContain("does not belong to the current user");
    expect(ran(top)).toBe(false);
  });
});
