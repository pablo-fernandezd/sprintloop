// Stricter acceptance tests for S-085 (ADR 0008), written by the clean-context reviewer: every
// story in progress of the project at the top of the checkout counts, and that project is named
// also when another one fails.
//
// Each test runs this repository's built CLI (`spl hook stop`) with the hook's JSON on stdin.
// Projects are copies of S-014's fixture project; their Definition of Done appends a label to
// run.log in the project it runs in.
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

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s085-strict-")));
  dirs.push(dir);
  return dir;
}

function env(launch: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(out)) {
    if (/^(SPRINTLOOP_|SPL_|GIT_)/.test(name)) delete out[name];
  }
  return {
    ...out,
    CLAUDE_PROJECT_DIR: launch,
    SPRINTLOOP_CHECKOUTS: dirs.join(delimiter), // whose commands run is S-091's
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
}

function edit(file: string, from: RegExp, to: string): void {
  const before = readFileSync(file, "utf8");
  expect(before, file).toMatch(from);
  writeFileSync(file, before.replace(from, to));
}

const story = (dir: string, id: string) => join(dir, ".sprint", "stories", `${id}.md`);

/** A project at `dir` with the DoD step `step` and the stories `ids` in progress. */
function project(dir: string, step: string, ids: string[]): string {
  mkdirSync(dir, { recursive: true });
  cpSync(PROJECT, dir, { recursive: true });
  const workflow = join(dir, ".sprint", "workflow.yaml");
  edit(workflow, /- node tools\/step\.mjs .*$/m, `- node tools/step.mjs ${step}`);
  for (const id of ids) edit(story(dir, id), /^status: .*$/m, "status: in_progress");
  return dir;
}

/** A project at the top of a new git repository, and the folder of a project below it. */
function checkout(step: string, ids: string[]): { top: string; below: string } {
  const top = project(join(temp(), "repo"), step, ids);
  const r = spawnSync("git", ["init", "-q", "-b", "main", top], {
    encoding: "utf8",
    env: env(top),
  });
  expect(r.status, r.stderr).toBe(0);
  return { top, below: join(top, "src", "inner") };
}

function stop(cwd: string) {
  const launch = temp();
  const r = spawnSync(process.execPath, [CLI, "hook", "stop", "--no-oracle"], {
    cwd: launch,
    env: env(launch),
    input: JSON.stringify({ session_id: "s085", hook_event_name: "Stop", cwd }),
    encoding: "utf8",
    timeout: 60_000,
  });
  return { code: r.status, stderr: r.stderr, all: `${r.stdout}\n${r.stderr}` };
}

function ran(dir: string): string[] {
  const file = join(dir, "run.log");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

/** Whether `text` names the folder `dir` itself, not only one below it. */
const names = (text: string, dir: string) =>
  text.split(dir).some((rest, i) => i > 0 && !/^[\w/-]/.test(rest));

describe("S-085 AC1 (strict): the project at the top of the cwd's checkout", () => {
  it("has the Definition of Done of each of its stories in progress run", () => {
    const { top, below } = checkout("oak 1", ["S-301", "S-302"]);
    const r = stop(project(below, "elm 0", []));
    expect(r.code, r.all).toBe(2);
    expect(r.stderr).toContain("S-301");
    expect(r.stderr).toContain("S-302");
    expect(ran(top)).toEqual(["oak", "oak"]);
  });

  it("is named when it fails and the nearest project fails too", () => {
    const { top, below } = checkout("oak 1", ["S-301"]);
    const inner = project(below, "elm 1", ["S-301"]);
    const r = stop(inner);
    expect(r.code, r.all).toBe(2);
    expect(r.stderr).toContain("elm failed");
    expect(r.stderr).toContain("oak failed");
    expect(names(r.stderr, top), r.stderr).toBe(true);
    expect([ran(inner), ran(top)]).toEqual([["elm"], ["oak"]]);
  });

  it("blocks the stop when its story in progress cannot be read", () => {
    const { top, below } = checkout("oak 0", ["S-301"]);
    edit(story(top, "S-301"), /^title: .*$/m, "title: [");
    const r = stop(project(below, "elm 0", []));
    expect(r.code, r.all).toBe(2);
    expect(r.stderr).toContain("S-301");
  });
});
