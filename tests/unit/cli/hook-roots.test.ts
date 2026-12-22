// Which projects the Stop and SessionEnd hooks judge (S-053), after the review of PR #210.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  chownSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { sprintHashes } from "../../../src/bench/expect.js";
import { foreignProject, projectRoots, stopProjects } from "../../../src/cli/hook.js";

const CLI = resolve("dist/cli.js");
/** Reports another owner for the paths that S085_STAT_UID_4242 and S085_LSTAT_UID_4242 list. */
const OWNERS = pathToFileURL(resolve("tests/fixtures/locked/S-085/preload.mjs")).href;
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

function hook(event: string, anchor: string, cwd: string, extra = {}, nodeArgs: string[] = []) {
  const input = JSON.stringify({ session_id: "unit", cwd, hook_event_name: event });
  return spawnSync(process.execPath, [...nodeArgs, CLI, "hook", event], {
    cwd: anchor,
    env: { ...process.env, CLAUDE_PROJECT_DIR: anchor, SPRINTLOOP_PROJECT_ROOT: anchor, ...extra },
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
    const stop = hook("stop", anchor, fixture, { SPRINTLOOP_CHECKOUTS: tree });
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

/** Runs `fn` with $CLAUDE_PROJECT_DIR and the launcher's root `anchor`, and `named` as the
 * person's own checkout. */
function withAnchor<T>(anchor: string, fn: () => T, named = ""): T {
  const vars = {
    CLAUDE_PROJECT_DIR: anchor,
    SPRINTLOOP_PROJECT_ROOT: anchor,
    SPRINTLOOP_CHECKOUTS: named,
  };
  const before = Object.keys(vars).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

describe("the anchor's project is chosen as before S-053", () => {
  it("a launch folder under another project's protected paths is still judged", () => {
    const outer = project([]);
    const inner = join(outer, "tests", "fixtures", "locked", "S-900", "proj");
    mkdirSync(inner, { recursive: true });
    cpSync(project(["S-301"], "node tools/step.mjs cedar 1"), inner, { recursive: true });
    const stop = hook("stop", inner, inner);
    expect(stop.status, stop.stderr).toBe(2);
    expect(stop.stderr).toContain("S-301");
  });

  it("a .sprint/ above the project that is not the user's is neither read nor taken", () => {
    const shared = realpathSync(mkdtempSync(join(tmpdir(), "spl-shared-")));
    dirs.push(shared);
    mkdirSync(join(shared, ".sprint"));
    writeFileSync(join(shared, ".sprint", "workflow.yaml"), "oracle: [\n");
    const anchor = join(shared, "proj");
    cpSync(project(["S-301"]), anchor, { recursive: true });
    const other = statSync(anchor).uid + 1;
    const found = withAnchor(anchor, () => projectRoots({ cwd: anchor }, other));
    expect(found).toEqual({ roots: [anchor], anchor });
  });

  it("a workflow.yaml that is not a regular file blocks, naming it", () => {
    const anchor = project([]);
    const file = join(anchor, ".sprint", "workflow.yaml");
    rmSync(file);
    mkdirSync(file);
    expect(() => withAnchor(anchor, () => projectRoots({ cwd: anchor }))).toThrow(file);
  });
});

describe("stopProjects: the ownership check", () => {
  it("blocks on a cwd project that is not the user's, and exempts the anchor's", () => {
    const anchor = project([]);
    const other = project(["S-301"]);
    const uid = statSync(other).uid + 1;
    expect(() => withAnchor(anchor, () => stopProjects({ cwd: other }, uid))).toThrow(other);
    const own = withAnchor(anchor, () => stopProjects({ cwd: anchor }, uid));
    expect(own.roots).toEqual([anchor]);
    const mine = withAnchor(anchor, () => stopProjects({ cwd: other }, uid - 1));
    expect(mine.work).toEqual([
      [other, ["S-301"]],
      [anchor, []],
    ]);
  });
});

describe("after the review's third round", () => {
  it("a launch folder reached through a link out of its project is still judged", () => {
    const proj = project(["S-301"], "node tools/step.mjs cedar 1");
    const away = realpathSync(mkdtempSync(join(tmpdir(), "spl-away-")));
    dirs.push(away);
    symlinkSync(away, join(proj, "docs"));
    const launch = join(proj, "docs");
    const stop = hook("stop", launch, launch);
    expect(stop.status, stop.stderr).toBe(2);
    expect(stop.stderr).toContain("S-301");
  });

  it("a workflow.yaml that links to a regular file is read", () => {
    const anchor = project([]);
    const file = join(anchor, ".sprint", "workflow.yaml");
    const real = join(anchor, "workflow.real.yaml");
    cpSync(file, real);
    rmSync(file);
    symlinkSync(real, file);
    expect(withAnchor(anchor, () => projectRoots({ cwd: anchor }))).toEqual({
      roots: [anchor],
      anchor,
    });
  });

  it("names a .sprint that links to a folder all users can write, and a root they can write", () => {
    const linked = project([]);
    const target = realpathSync(mkdtempSync(join(tmpdir(), "spl-target-")));
    dirs.push(target);
    cpSync(join(linked, ".sprint"), target, { recursive: true });
    rmSync(join(linked, ".sprint"), { recursive: true });
    symlinkSync(target, join(linked, ".sprint"));
    const uid = statSync(linked).uid;
    expect(foreignProject(linked, uid)).toBeUndefined();
    chmodSync(target, 0o777);
    expect(foreignProject(linked, uid)).toContain("writable");
    const open = project([]);
    chmodSync(open, 0o777);
    expect(foreignProject(open, uid)).toContain(open);
  });

  it("SessionEnd: a cwd project that fails the check sends the line to the anchor, or nowhere", () => {
    const anchor = project(["S-302"]);
    const other = project(["S-301"]);
    chmodSync(other, 0o777);
    expect(hook("session-end", anchor, other).status).toBe(0);
    expect(existsSync(ledger(other))).toBe(false);
    expect(JSON.parse(readFileSync(ledger(anchor), "utf8")).story).toBe("S-302");
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "spl-none-")));
    dirs.push(outside);
    expect(hook("session-end", outside, other).status).toBe(0);
    expect(existsSync(ledger(other))).toBe(false);
  });
});

describe("after the review's fourth round", () => {
  it("a launch folder that links into a project with none on its path as given gives no anchor", () => {
    const proj = project(["S-301"]);
    mkdirSync(join(proj, "sub"));
    const away = realpathSync(mkdtempSync(join(tmpdir(), "spl-launch-")));
    dirs.push(away);
    const link = join(away, "link");
    symlinkSync(join(proj, "sub"), link);
    const other = statSync(proj).uid + 1;
    const found = withAnchor(link, () => projectRoots({ cwd: link }, other));
    expect(found.anchor).toBeUndefined();
    expect(() => withAnchor(link, () => stopProjects({ cwd: link }, other))).toThrow(proj);
  });

  it("names a .sprint that links to a folder another user owns", () => {
    const linked = project([]);
    const uid = statSync(linked).uid;
    let target = "/usr";
    if (uid === 0) {
      target = realpathSync(mkdtempSync(join(tmpdir(), "spl-owned-")));
      dirs.push(target);
      chownSync(target, 4242, 4242);
    }
    expect(statSync(target).uid).not.toBe(uid);
    rmSync(join(linked, ".sprint"), { recursive: true });
    symlinkSync(target, join(linked, ".sprint"));
    expect(foreignProject(linked, uid)).toContain("does not belong");
  });

  it("SessionEnd still writes a line when the cwd's workflow.yaml is not a regular file", () => {
    const anchor = project(["S-302"]);
    const file = join(anchor, ".sprint", "workflow.yaml");
    rmSync(file);
    mkdirSync(file);
    expect(hook("session-end", anchor, anchor).status).toBe(0);
    expect(existsSync(ledger(anchor))).toBe(true);
  });
});

describe("the project at the top of the cwd's checkout (S-085)", () => {
  /** A project with S-301 in progress and a `.git` folder, and a project below its `src/`. */
  function nested(): { top: string; inner: string } {
    const top = project(["S-301"], "node tools/step.mjs cedar 1");
    mkdirSync(join(top, ".git"));
    return { top, inner: planted(join(top, "src", "inner")) };
  }
  const judged = (cwd: string, launch: string, named = "") =>
    withAnchor(launch, () => stopProjects({ cwd }), named);

  it("comes last, and only once, and is no part of what SessionEnd reads", () => {
    const { top, inner } = nested();
    const launch = project([]);
    expect(judged(inner, launch, top)).toEqual({
      roots: [inner, launch, top],
      work: [
        [inner, []],
        [launch, []],
        [top, ["S-301"]],
      ],
      top,
    });
    expect(withAnchor(launch, () => projectRoots({ cwd: inner })).roots).toEqual([inner, launch]);
    expect(judged(top, launch).roots).toEqual([top, launch]);
    expect(judged(inner, top).roots).toEqual([inner, top]);
  });

  it("a .git that is a link counts where it leads, and a dangling one does not", () => {
    const { top, inner } = nested();
    const launch = project([]);
    symlinkSync(join(top, "nowhere"), join(inner, ".git"));
    expect(judged(inner, launch).top).toBe(top);
    rmSync(join(inner, ".git"));
    symlinkSync(join(top, ".git"), join(inner, ".git"));
    expect(judged(inner, launch).top).toBeUndefined();
  });

  it("says where the project is when its commands may not run", () => {
    const { top, inner } = nested();
    chmodSync(top, 0o777);
    expect(() => judged(inner, project([]))).toThrow(
      `not running the checks of the project at the top of the cwd's git checkout: ${top} is writable`,
    );
  });

  it("names its folder when a story file there cannot be read", () => {
    const { top, inner } = nested();
    writeFileSync(join(top, ".sprint", "stories", "S-301.md"), "---\ntitle: [\n---\n");
    const message = `unreadable story files: S-301 (in the project at the top of the cwd's git checkout: ${top})`;
    expect(() => judged(inner, project([]), top)).toThrow(message);
    expect(() => judged(top, project([]), top)).toThrow(/^unreadable story files: S-301$/);
  });

  it("is checked against the runner's files as well, and named", () => {
    const { top, inner } = nested();
    const expected = join(top, "expected.json");
    writeFileSync(expected, JSON.stringify(sprintHashes(inner)));
    const r = hook("stop", inner, inner, { SPL_BENCH_EXPECT: expected });
    expect(r.status, r.stderr).toBe(2);
    expect(r.stderr).toContain("the runner's files changed");
    expect(r.stderr).toContain(`the top of the cwd's git checkout: ${top})`);
  });

  /** The Stop hook's exit code at `cwd`, where `top` fails its Definition of Done when judged. */
  const stopCode = (cwd: string, env: Record<string, string> = {}) =>
    hook("stop", cwd, cwd, env, ["--import", OWNERS]).status;

  it("passes over a .git, a link or where it leads, that another user owns", () => {
    const { top, inner } = nested();
    const git = join(inner, ".git");
    mkdirSync(git);
    expect(stopCode(inner)).toBe(0);
    expect(stopCode(inner, { S085_STAT_UID_4242: git })).toBe(2);
    rmSync(git, { recursive: true });
    symlinkSync(join(top, "src"), git);
    expect(stopCode(inner)).toBe(0);
    expect(stopCode(inner, { S085_LSTAT_UID_4242: git })).toBe(2);
    expect(stopCode(inner, { S085_STAT_UID_4242: git })).toBe(2);
  });

  it("passes over a .git that is neither a file nor a folder", () => {
    const { inner } = nested();
    const git = join(inner, ".git");
    writeFileSync(git, "gitdir: elsewhere\n");
    expect(stopCode(inner)).toBe(0);
    rmSync(git);
    expect(spawnSync("mkfifo", [git]).status).toBe(0);
    expect(stopCode(inner)).toBe(2);
  });
});

describe("a project whose commands may not run (S-091)", () => {
  const stop = (start: string, cwd: string, extra = {}) =>
    hook("stop", start, cwd, { SPRINTLOOP_CHECKOUTS: "", ...extra });
  const ran = (dir: string) => existsSync(join(dir, "run.log"));

  it("a story in progress there blocks with one line that says where and both ways out", () => {
    const start = project(["S-302"], "node tools/step.mjs amber 0");
    const other = project(["S-301"], "node tools/step.mjs cedar 0");
    const r = stop(start, join(other, "src"));
    expect(r.status, r.stderr).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr.trimEnd().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain(`in progress in "${other}", where the Stop hook runs no command.`);
    expect(r.stderr).toContain(`Go back to "${start}" `);
    expect(r.stderr).toContain("SPRINTLOOP_CHECKOUTS");
    expect([ran(start), ran(other)]).toEqual([false, false]);
    // The fixtures are no repositories, so their oracle check fails: run.log says what ran.
    stop(start, start);
    expect([ran(start), ran(other)]).toEqual([true, false]);
    stop(start, other, { SPRINTLOOP_CHECKOUTS: other });
    expect(ran(other)).toBe(true);
  });

  it("no story in progress there: nothing runs and nothing is said about it", () => {
    const [start, other] = [project([]), project([])];
    const r = stop(start, other);
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
  });

  it("a story there that cannot be read blocks, with the reason and the ways out", () => {
    const [start, other] = [project([]), project([])];
    writeFileSync(join(other, ".sprint", "stories", "S-301.md"), "---\ntitle: [\n---\n");
    const way = `; that is in "${other}", where the Stop hook runs no command. Go back to "${start}" `;
    const r = stop(start, other);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(`failed closed: unreadable story files: S-301${way}`);
    // From below it, where it is the project at the top of the checkout as well.
    mkdirSync(join(other, ".git"));
    const below = stop(start, planted(join(other, "src", "inner")));
    expect(below.stderr).toContain(`failed closed: unreadable story files: S-301${way}`);
    expect(below.stderr).not.toContain("at the top of the cwd's");
    // However many there are, the ways out are said.
    for (let i = 400; i < 500; i++) {
      writeFileSync(join(other, ".sprint", "stories", `S-${i}.md`), "---\ntitle: [\n---\n");
    }
    expect(stop(start, other).stderr).toMatch(/: S-301, .*….*, S-499; that is in .* Go back to /);
  });

  it("a workflow there that is no file blocks with the ways out", () => {
    const [start, other] = [project([]), project([])];
    const file = join(other, ".sprint", "workflow.yaml");
    rmSync(file);
    mkdirSync(file);
    const r = stop(start, other);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(
      `failed closed: ${file} is not a regular file; that is in "${other}",`,
    );
    expect(r.stderr).toContain(`Go back to "${start}" `);
    expect(stop(other, other).stderr).toBe(
      `Sprintloop Stop hook failed closed: ${file} is not a regular file\n`,
    );
    // The same for one that is read for the projects below it.
    rmSync(file, { recursive: true });
    writeFileSync(file, "oracle: none\n");
    const below = stop(start, planted(join(other, "src", "inner")));
    expect(below.stderr).toContain("failed closed: ");
    expect(below.stderr).toContain(`Go back to "${start}" `);
  });

  it("both folders of the line can be read when their paths are long", () => {
    const deep = (dir: string) => join(dir, ...Array(6).fill("n".repeat(50)), "end");
    const [start, other] = [project([]), project([])];
    mkdirSync(deep(start), { recursive: true });
    const inner = project(["S-301"]);
    cpSync(inner, deep(other), { recursive: true });
    const { stderr } = stop(deep(start), deep(other));
    expect(stderr).toContain(`Go back to "${deep(start)}" before`);
    expect(stderr).toMatch(new RegExp(`in progress in "${other}/n+/.*….*n/end", where`));
  });

  it("a folder's name cannot end the quotes that it stands in", () => {
    const start = project([]);
    const name = 'docs", which is the start folder';
    const other = join(start, name);
    cpSync(project(["S-301"]), other, { recursive: true });
    const { stderr } = stop(start, other);
    expect(stderr).toContain(`in progress in "${start}/docs', which is the start folder", where`);
    expect(stderr.match(/"/g)).toHaveLength(4);
  });

  it("a start folder that is gone: the way back is the nearest one that exists", () => {
    const start = project([]);
    const other = project(["S-301"]);
    const r = stop(start, other, { CLAUDE_PROJECT_DIR: join(start, "gone", "too") });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(
      `Go back to "${start}" (the folder where this session started is gone)`,
    );
  });

  it("a benchmark's workspace is judged, and a clone of it is refused without its .sprint/ too", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-bench-")));
    dirs.push(base);
    const workspace = project(["S-301"], "node tools/step.mjs amber 0");
    const clone = join(base, "clone");
    cpSync(workspace, clone, { recursive: true });
    const expected = join(base, "expect.json");
    writeFileSync(expected, JSON.stringify(sprintHashes(workspace)));
    const env = { SPL_BENCH_EXPECT: expected, SPRINTLOOP_PROJECT_ROOT: "" };
    stop(workspace, workspace, env);
    expect(ran(workspace)).toBe(true);
    expect(stop(workspace, clone, env).status).toBe(2);
    renameSync(join(workspace, ".sprint"), join(base, "away"));
    const r = stop(workspace, clone, env);
    expect(r.status, r.stderr).toBe(2);
    expect(ran(clone)).toBe(false);
    // Where no project is found, the workspace's own files still count.
    const nowhere = stop(workspace, base, env);
    expect(nowhere.stderr).toContain("cannot check the runner's files");
    expect(stop(workspace, base, { ...env, SPL_BENCH_EXPECT: "" }).status).toBe(0);
  });
});
