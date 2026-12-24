// Acceptance tests for S-085: the Stop hook also judges the project at the top of the git checkout
// that holds the input's `cwd`.
// Locked oracle: do not edit while S-085 is in progress.
//
// Each test runs this repository's built CLI (`spl hook <event>`) with the hook's JSON on stdin.
// Projects are copies of S-014's fixture project; their Definition of Done is
// `node tools/step.mjs <label> <code>`, which appends <label> to run.log in the project it runs
// in, so run.log tells which projects were judged and how often. Every folder is a new temporary
// one. tests/fixtures/locked/S-085/preload.mjs reports another owner for chosen paths and moves the
// clock.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const PRELOAD = pathToFileURL(resolve("tests/fixtures/locked/S-085/preload.mjs")).href;
const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const LOCKED = ["tests/acceptance/S-301.alpha.txt", "tests/fixtures/locked/S-301"];
const OTHERS = "tests/acceptance/S-302.beta.txt";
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

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s085-")));
  dirs.push(dir);
  return dir;
}

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...GIT_ENV };
  for (const name of Object.keys(env)) {
    if (
      /^(S085_|SPRINTLOOP_|SPL_|CLAUDE_PROJECT_DIR$|GIT_(DIR|WORK_TREE|INDEX_FILE)$)/.test(name)
    ) {
      delete env[name];
    }
  }
  return env;
}

function git(dir: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: baseEnv() });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function commit(dir: string, message: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
}

function edit(file: string, from: RegExp, to: string): void {
  const before = readFileSync(file, "utf8");
  expect(before, file).toMatch(from);
  writeFileSync(file, before.replace(from, to));
}

const start = (dir: string, id = "S-301") =>
  edit(join(dir, ".sprint", "stories", `${id}.md`), /^status: .*$/m, "status: in_progress");

const setStep = (dir: string, step: string) =>
  edit(
    join(dir, ".sprint", "workflow.yaml"),
    /- node tools\/step\.mjs .*$/m,
    `- node tools/step.mjs ${step}`,
  );

/** A project at `dir`; with a `step` ("<label> <code>"), S-301 is in progress there. */
function project(dir: string, step?: string): string {
  mkdirSync(dir, { recursive: true });
  cpSync(PROJECT, dir, { recursive: true });
  if (step !== undefined) {
    setStep(dir, step);
    start(dir);
  }
  return dir;
}

/** On a new branch: S-301's spec commit, then S-301 in progress with the DoD step `step`. */
function startStory(dir: string, step: string): void {
  for (const path of LOCKED) cpSync(join(PROJECT, path), join(dir, path), { recursive: true });
  commit(dir, "test(S-301): lock acceptance tests");
  setStep(dir, step);
  start(dir);
  commit(dir, "chore(S-301): start");
}

/** A repository on `main` at `dir` that holds the project without S-301's locked files. */
function repository(dir: string): string {
  project(dir);
  for (const path of LOCKED) rmSync(join(dir, path), { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base");
  return dir;
}

/** A clone or a worktree of a new repository, with S-301 in progress and the DoD step `step`. */
function checkout(step: string, kind: "clone" | "worktree" = "clone"): string {
  const source = repository(join(temp(), "source"));
  const dir = join(temp(), "copy");
  if (kind === "worktree") git(source, "worktree", "add", "-q", "-b", "s-301", dir, "main");
  else {
    git(source, "clone", "-q", "--no-hardlinks", source, dir);
    git(dir, "checkout", "-q", "-b", "s-301");
  }
  startStory(dir, step);
  return dir;
}

interface Options {
  launch?: string;
  env?: Record<string, string>;
  args?: string[];
  from?: string;
}

/** `spl hook <event>` for a session at `cwd`; the launch folder is an empty one by default. */
function hook(event: "stop" | "session-end", cwd: string, options: Options = {}) {
  const input = { session_id: "s085", hook_event_name: event, reason: "other", cwd };
  const args = ["--import", PRELOAD, CLI, "hook", event, ...(options.args ?? [])];
  const r = spawnSync(process.execPath, args, {
    cwd: options.from ?? temp(),
    env: {
      ...baseEnv(),
      CLAUDE_PROJECT_DIR: options.launch ?? temp(),
      SPRINTLOOP_CHECKOUTS: dirs.join(delimiter), // whose commands run is S-091's
      ...options.env,
    },
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 120_000,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, all: `${r.stdout}\n${r.stderr}` };
}

/** The labels of the DoD steps that ran in the project at `dir`. */
function ran(dir: string): string[] {
  const file = join(dir, "run.log");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

/** Whether `text` names the folder `dir` itself, not only one below it. */
const names = (text: string, dir: string) =>
  text.split(dir).some((rest, i) => i > 0 && !/^[\w/-]/.test(rest));

const ledger = (dir: string) => {
  const file = join(dir, ".sprint", "ledger.jsonl");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  return lines.map((l) => (JSON.parse(l) as { story: string | null }).story);
};

describe("S-085 AC1: the project at the top of the cwd's checkout is judged", () => {
  it.each([
    ["clone", "cedar", "src/inner"],
    ["worktree", "maple", "packages/a/b"],
  ] as const)("a %s, with the cwd in a project below its top", (kind, label, below) => {
    const top = checkout(`${label} 1`, kind);
    const inner = project(join(top, below));
    const r = hook("stop", join(inner, "src"));
    expect(r.code, r.all).toBe(2);
    expect(r.stderr).toContain(`${label} failed`);
    expect(r.stderr).toContain("S-301");
    expect(names(r.stderr, top), r.stderr).toBe(true);
    expect(ran(top)).toEqual([label]);
    expect(ran(inner)).toEqual([]);
  });

  it("the stop goes through when its story passes, and its Definition of Done ran once", () => {
    const top = checkout("birch 0");
    const r = hook("stop", project(join(top, "src", "inner")));
    expect(r.code, r.all).toBe(0);
    expect(ran(top)).toEqual(["birch"]);
  });

  it("a top project with no story in progress runs nothing and blocks nothing", () => {
    const top = repository(join(temp(), "repo"));
    const r = hook("stop", project(join(top, "src", "inner")));
    expect(r.code, r.all).toBe(0);
    expect(ran(top)).toEqual([]);
  });

  it("the nearest, the launch and the top project are judged once each, whichever fails", () => {
    for (const failing of ["elm", "fir", "oak"]) {
      const step = (label: string) => `${label} ${label === failing ? 1 : 0}`;
      const top = checkout(step("oak"));
      const inner = project(join(top, "src", "inner"), step("elm"));
      const launch = project(join(temp(), "launch"), step("fir"));
      const r = hook("stop", inner, { launch, args: ["--no-oracle"] });
      expect(r.code, r.all).toBe(2);
      expect(r.stderr).toContain(`${failing} failed`);
      expect([ran(inner), ran(launch), ran(top)]).toEqual([["elm"], ["fir"], ["oak"]]);
    }
  });

  it("projects between the nearest and the top one are not judged", () => {
    const top = checkout("oak 0");
    const middle = project(join(top, "packages"), "ash 1");
    const inner = project(join(middle, "a", "inner"));
    const r = hook("stop", inner);
    expect(r.code, r.all).toBe(0);
    expect(ran(top)).toEqual(["oak"]);
    expect(ran(middle)).toEqual([]);
  });

  it("a checkout inside another project: its own top is judged, not the project around it", () => {
    const outer = project(join(temp(), "outer"), "ash 1");
    const top = join(outer, "work", "copy");
    cpSync(checkout("oak 0"), top, { recursive: true });
    const r = hook("stop", project(join(top, "src", "inner")));
    expect(r.code, r.all).toBe(0);
    expect([ran(top), ran(outer)]).toEqual([["oak"], []]);
  });

  it("a checkout under another project's protected paths is judged as well as that project", () => {
    const outer = project(join(temp(), "outer"), "ash 0");
    const top = join(outer, "tests", "fixtures", "locked", "S-301", "copy");
    cpSync(checkout("oak 1"), top, { recursive: true });
    const r = hook("stop", join(top, "src"), { args: ["--no-oracle"] });
    expect(r.code, r.all).toBe(2);
    expect(r.stderr).toContain("oak failed");
    expect([ran(top), ran(outer)]).toEqual([["oak"], ["ash"]]);
  });

  it("a locked file of another story changed on the top project's branch blocks and is named", () => {
    const top = checkout("oak 0");
    writeFileSync(join(top, OTHERS), "changed\n");
    commit(top, "feat(S-301): work");
    const r = hook("stop", project(join(top, "src", "inner")));
    expect(r.code, r.all).toBe(2);
    expect(r.stderr).toContain(OTHERS);
    expect(names(r.stderr, top), r.stderr).toBe(true);
  });

  it("with other protected paths in the top workflow, a cwd in a project under tests/fixtures/", () => {
    const top = checkout("larch 1");
    edit(join(top, ".sprint", "workflow.yaml"), /^( +- )"tests\/fixtures\/.*$/m, '$1"spec/**"');
    commit(top, "chore: other protected paths");
    const inner = project(join(top, "tests", "fixtures", "locked", "S-301", "proj"));
    const r = hook("stop", inner);
    expect(r.code, r.all).toBe(2);
    expect(r.stderr).toContain("larch failed");
    expect(ran(top)).toEqual(["larch"]);
  });

  it("a cwd in a project under the top workflow's own protected paths: the top one, once", () => {
    const top = checkout("larch 1");
    const inner = project(join(top, "tests", "fixtures", "locked", "S-301", "proj"), "ash 1");
    const r = hook("stop", inner);
    expect(r.code, r.all).toBe(2);
    expect(ran(top)).toEqual(["larch"]);
    expect(ran(inner)).toEqual([]);
  });

  it("an empty .sprint/ of another user above the checkout changes nothing", () => {
    for (const below of ["src/inner", "tests/fixtures/locked/S-301/proj"]) {
      const top = checkout("rowan 1");
      const above = dirname(top);
      mkdirSync(join(above, ".sprint"));
      const inner = project(join(top, below));
      const others = [above, join(above, ".sprint")].join("\n");
      const env = { S085_STAT_UID_4242: others, S085_LSTAT_UID_4242: others };
      const r = hook("stop", inner, { env });
      expect(r.code, r.all).toBe(2);
      expect(r.stderr).toContain("rowan failed");
      expect(ran(top)).toEqual(["rowan"]);
    }
  });

  it("the cwd as a link into the checkout, and as a relative path", () => {
    const top = checkout("hazel 1");
    const inner = project(join(top, "src", "inner"));
    const link = join(temp(), "here");
    symlinkSync(join(inner, "src"), link);
    expect(hook("stop", link).code).toBe(2);
    expect(ran(top)).toEqual(["hazel"]);
    const from = temp();
    expect(hook("stop", relative(from, inner), { from }).code).toBe(2);
    expect(ran(top)).toEqual(["hazel", "hazel"]);
  });

  it("the top is the folder that holds .git, whatever the repository's configuration says", () => {
    const top = checkout("alder 1");
    const inner = project(join(top, "src", "inner"));
    git(top, "config", "core.worktree", inner);
    const r = hook("stop", inner);
    expect(r.code, r.all).toBe(2);
    expect(ran(top)).toEqual(["alder"]);
  });

  it("a top project that another user owns is not used", () => {
    const top = checkout("aspen 1");
    const inner = project(join(top, "src", "inner"));
    const sprint = join(top, ".sprint");
    for (const env of [
      { S085_STAT_UID_4242: top },
      { S085_STAT_UID_4242: sprint },
      { S085_LSTAT_UID_4242: sprint },
    ]) {
      const r = hook("stop", inner, { env });
      expect(r.code, r.all).toBe(0);
      expect(r.stderr).toBe("");
      expect(ran(top)).toEqual([]);
    }
  });

  it("a folder with a .git that another user owns is passed over for the checkout above it", () => {
    const top = checkout("willow 1");
    const middle = join(top, "vendor");
    const inner = project(join(middle, "inner"));
    git(middle, "init", "-q", "-b", "main");
    expect(hook("stop", inner).code).toBe(0);
    expect(ran(top)).toEqual([]);
    const r = hook("stop", inner, { env: { S085_STAT_UID_4242: middle } });
    expect(r.code, r.all).toBe(2);
    expect(ran(top)).toEqual(["willow"]);
  });

  it("a top project that all users can write blocks and runs nothing, never exempt", () => {
    const top = checkout("poplar 0");
    const inner = project(join(top, "src", "inner"));
    chmodSync(top, 0o777);
    for (const env of [{}, { SPRINTLOOP_PROJECT_ROOT: top }]) {
      const r = hook("stop", inner, { env });
      expect(r.code, r.all).toBe(2);
      expect(r.stderr).toContain("writable");
      expect(names(r.stderr, top), r.stderr).toBe(true);
      expect(ran(top)).toEqual([]);
    }
  });

  it("one deadline covers every project judged", () => {
    // Each Definition of Done takes `seconds` on the hook's clock; the hook has 1,700 s in all.
    const judge = (seconds: number) => {
      const top = checkout("oak 0");
      const inner = project(join(top, "src", "inner"), "elm 0");
      const env = {
        S085_CLOCK_FILES: [join(inner, "run.log"), join(top, "run.log")].join("\n"),
        S085_CLOCK_STEP_MS: String(seconds * 1000),
      };
      return { r: hook("stop", inner, { env, args: ["--no-oracle"] }), top, inner };
    };
    const fits = judge(700);
    expect(fits.r.code, fits.r.all).toBe(0);
    expect([ran(fits.inner), ran(fits.top)]).toEqual([["elm"], ["oak"]]);
    const late = judge(1701);
    expect(late.r.code, late.r.all).toBe(2);
    expect(late.r.stderr).toContain("ran out of time");
    expect([...ran(late.inner), ...ran(late.top)]).toHaveLength(1);
  });
});

describe("S-085 AC2: in the other cases the hooks do what they did", () => {
  it("outside any git checkout only the nearest project is judged", () => {
    const outer = project(join(temp(), "outer"), "cedar 1");
    const r = hook("stop", project(join(outer, "src", "inner")));
    expect(r.code, r.all).toBe(0);
    expect(ran(outer)).toEqual([]);
  });

  it("a checkout whose top holds no .sprint/ adds no project, not even one above it", () => {
    const outer = checkout("cedar 1");
    const repo = join(outer, "vendor", "lib");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    const r = hook("stop", project(join(repo, "inner")));
    expect(r.code, r.all).toBe(0);
    expect(ran(outer)).toEqual([]);
    // With no project between the cwd and that top, the nearest one is the project above.
    const near = hook("stop", repo);
    expect(near.code, near.all).toBe(2);
    expect(ran(outer)).toEqual(["cedar"]);
  });

  it("a top project that is the nearest or the launch one is judged once, with the same message", () => {
    const top = checkout("cedar 1");
    const nearest = hook("stop", join(top, "src"));
    expect(nearest.code, nearest.all).toBe(2);
    expect(ran(top)).toEqual(["cedar"]);
    const inner = project(join(top, "src", "inner"));
    const launch = hook("stop", inner, { launch: join(top, "src") });
    expect(launch.code, launch.all).toBe(2);
    expect(ran(top)).toEqual(["cedar", "cedar"]);
    for (const r of [nearest, launch]) expect(names(r.stderr, top), r.stderr).toBe(false);
  });

  it("SessionEnd writes its line to the nearest project, not to the top one", () => {
    const top = checkout("cedar 0");
    const inner = project(join(top, "src", "inner"));
    const launch = project(join(temp(), "launch"), "fir 0");
    const r = hook("session-end", inner, { launch });
    expect(r.code, r.all).toBe(0);
    expect([ledger(inner), ledger(top), ledger(launch)]).toEqual([[null], [], []]);
  });

  it("SessionEnd writes no line when the nearest project is one all users can write", () => {
    const top = checkout("cedar 0");
    const inner = project(join(top, "src", "inner"));
    chmodSync(inner, 0o777);
    expect(hook("session-end", inner).code).toBe(0);
    expect([ledger(inner), ledger(top)]).toEqual([[], []]);
  });
});

describe("S-085 AC3: the docs name the third project", () => {
  const flat = (path: string) => readFileSync(resolve(path), "utf8").replace(/\s+/g, " ");
  const THIRD = /Stop hook\b.*top of the (`cwd`'s )?git checkout/;

  it("plugin/README.md, under Which checkout", () => {
    const text = flat("plugin/README.md");
    const item = /\*\*Which checkout\.\*\*(.*?) - \*\*/.exec(text)?.[1] ?? "";
    expect(item).toMatch(THIRD);
    expect(item).toMatch(/SessionEnd/);
  });

  it.each(["docs/limitations.md", "docs/security/threat-model.md"])("%s", (path) => {
    const sentences = flat(path).split(/(?<=\.) (?=[A-Z*`-])/);
    expect(sentences.some((s) => THIRD.test(s) && s.includes("$CLAUDE_PROJECT_DIR"))).toBe(true);
  });
});
