// Which projects the Stop and SessionEnd hooks judge (S-053), after the review of PR #210.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { foreignProject } from "../../../src/cli/hook.js";

const CLI = resolve("dist/cli.js");
const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A copy of S-014's fixture project, with `inProgress` in progress and one DoD command. */
function project(inProgress: string[], command = "node tools/step.mjs amber 0"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-roots-")));
  dirs.push(dir);
  cpSync(PROJECT, dir, { recursive: true });
  for (const id of inProgress) {
    const file = join(dir, ".sprint", "stories", `${id}.md`);
    writeFileSync(file, readFileSync(file, "utf8").replace(/^status: .*$/m, "status: in_progress"));
  }
  const workflow = join(dir, ".sprint", "workflow.yaml");
  const text = readFileSync(workflow, "utf8").replace(
    /- node tools\/step\.mjs amber 0/,
    `- "${command}"`,
  );
  writeFileSync(workflow, text);
  return dir;
}

/** A folder with a `.sprint/` and no story in progress at `dir`. */
function planted(dir: string): string {
  mkdirSync(join(dir, ".sprint", "stories"), { recursive: true });
  cpSync(join(PROJECT, ".sprint", "workflow.yaml"), join(dir, ".sprint", "workflow.yaml"));
  return dir;
}

function hook(event: string, anchor: string, cwd: string) {
  const input = JSON.stringify({ session_id: "unit", cwd, hook_event_name: event });
  return spawnSync(process.execPath, [CLI, "hook", event], {
    cwd: anchor,
    env: { ...process.env, CLAUDE_PROJECT_DIR: anchor },
    input,
    encoding: "utf8",
  });
}

const ledger = (dir: string) => join(dir, ".sprint", "ledger.jsonl");

describe("a cwd inside a checkout's own locked fixture project", () => {
  it("judges the checkout, not the fixture, and SessionEnd writes to the checkout", () => {
    const anchor = project([]);
    const tree = project(["S-301"], "node tools/step.mjs cedar 1");
    const fixture = planted(join(tree, "tests", "fixtures", "locked", "S-301", "proj"));
    const stop = hook("stop", anchor, fixture);
    expect(stop.status, stop.stderr).toBe(2);
    expect(stop.stderr).toContain("S-301");
    expect(hook("session-end", anchor, fixture).status).toBe(0);
    expect(existsSync(ledger(fixture))).toBe(false);
    expect(JSON.parse(readFileSync(ledger(tree), "utf8")).story).toBe("S-301");
  });
});

describe("SessionEnd with a .sprint/ planted inside the anchor's project", () => {
  it("writes to the anchor's project, with its story, when the inner one has none in progress", () => {
    const anchor = project(["S-302"]);
    const inner = planted(join(anchor, "src"));
    expect(hook("session-end", anchor, inner).status).toBe(0);
    expect(existsSync(ledger(inner))).toBe(false);
    expect(JSON.parse(readFileSync(ledger(anchor), "utf8")).story).toBe("S-302");
  });
});

describe("foreignProject", () => {
  it("names a project that is not the given user's, and passes the owner's", () => {
    const dir = project([]);
    const owner = statSync(dir).uid;
    expect(foreignProject(dir, owner)).toBeUndefined();
    expect(foreignProject(dir, owner + 1)).toContain(dir);
    expect(foreignProject(dir, undefined)).toBeUndefined();
  });
});
