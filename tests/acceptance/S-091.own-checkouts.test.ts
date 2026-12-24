// Acceptance tests for S-091: the Stop hook runs a project's Definition of Done commands only in
// the session's own checkouts and in those that the person names.
// Locked oracle: do not edit while S-091 is in progress.
//
// Each test runs this repository's built CLI (`spl hook <event>`) with the hook's JSON on stdin.
// Projects are copies of S-014's fixture project; their Definition of Done is
// `node tools/step.mjs <label> <code>`, which writes run.log in the project it runs in, so the
// run.log files under the temporary folders tell where commands ran, and where none did.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const LOCKED = ["tests/acceptance/S-301.alpha.txt", "tests/fixtures/locked/S-301"];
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s091-")));
  dirs.push(dir);
  return dir;
}

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...GIT_ENV };
  for (const name of Object.keys(env)) {
    const git = /^GIT_(DIR|COMMON_DIR|WORK_TREE|INDEX_FILE)$/;
    if (/^(SPRINTLOOP_|SPL_|CLAUDE_PROJECT_DIR$)/.test(name) || git.test(name)) delete env[name];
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

const story = (dir: string, id = "S-301") => join(dir, ".sprint", "stories", `${id}.md`);

/** S-301 is in progress in the project at `dir`, whose Definition of Done exits with `code`. */
function busy(dir: string, code = 0): string {
  edit(
    join(dir, ".sprint", "workflow.yaml"),
    /- node tools\/step\.mjs .*$/m,
    `- node tools/step.mjs step ${code}`,
  );
  edit(story(dir), /^status: .*$/m, "status: in_progress");
  return dir;
}

/** The same as a branch does it: S-301's spec commit, then the story in progress, committed. */
function startStory(dir: string, code = 0): void {
  for (const path of LOCKED) cpSync(join(PROJECT, path), join(dir, path), { recursive: true });
  commit(dir, "test(S-301): lock acceptance tests");
  busy(dir, code);
  commit(dir, "chore(S-301): start");
}

/** A project at `dir` with no story in progress and without S-301's locked files. */
function project(dir: string): string {
  mkdirSync(dir, { recursive: true });
  cpSync(PROJECT, dir, { recursive: true });
  for (const path of LOCKED) rmSync(join(dir, path), { recursive: true });
  return dir;
}

/** A repository on `main`: a project at its top and one, tracked as well, in `packages/a`. */
function repository(dir = join(temp(), "repo"), ...init: string[]): string {
  project(dir);
  project(join(dir, "packages", "a"));
  git(dir, "init", "-q", "-b", "main", ...init);
  commit(dir, "chore: base");
  return dir;
}

let branches = 0;
/** A git worktree of the repository at `repo`, on a branch of its own. */
function worktree(repo: string, dir = join(temp(), "tree")): string {
  branches += 1;
  git(repo, "worktree", "add", "-q", "-b", `tree-${branches}`, dir);
  return dir;
}

function clone(repo: string, dir = join(temp(), "clone")): string {
  git(repo, "clone", "-q", "--no-hardlinks", repo, dir);
  return dir;
}

interface Session {
  /** `$CLAUDE_PROJECT_DIR`; undefined: not set. */
  start: string | undefined;
  cwd: string;
  env?: Record<string, string>;
  /** Where the hook's process runs; by default the start folder. */
  from?: string;
  args?: string[];
}

function hook(event: string, session: Session, input: Record<string, unknown> = {}) {
  const { start, cwd, env, from, args } = session;
  const r = spawnSync(process.execPath, [CLI, "hook", event, ...(args ?? [])], {
    cwd: from ?? start ?? cwd,
    env: { ...baseEnv(), ...(start !== undefined && { CLAUDE_PROJECT_DIR: start }), ...env },
    input: JSON.stringify({ session_id: "s091", hook_event_name: event, cwd, ...input }),
    encoding: "utf8",
    timeout: 50_000,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** A stop at `cwd` in a session that started at `start`; `--no-oracle`, as the stories of most
 * fixtures have no spec commit. */
const stop = (start: string | undefined, cwd: string, named?: string) =>
  hook("stop", {
    start,
    cwd,
    args: ["--no-oracle"],
    ...(named !== undefined && { env: { SPRINTLOOP_CHECKOUTS: named } }),
  });
type Result = ReturnType<typeof hook>;

/** The run.log files at and below `dir`; links are not followed. */
const logs = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return logs(join(dir, entry.name));
    return entry.name === "run.log" ? [join(dir, entry.name)] : [];
  });

/** The projects where a command ran since the last call. */
function ran(): string[] {
  const found = [...new Set(dirs.flatMap(logs))];
  for (const log of found) rmSync(log);
  return found.map((log) => dirname(log)).sort();
}

/** Whether `text` names the folder `dir` itself, not only one below or beside it. */
const names = (text: string, dir: string) =>
  text.split(dir).some((rest, i) => i > 0 && !/^[\w/-]/.test(rest));

/** The stop was judged by the Definition of Done of the projects in `where`, which passed. */
function expectJudged(r: Result, where: string[], what = "") {
  expect(r.stderr, what).not.toContain("SPRINTLOOP_CHECKOUTS");
  expect(r.code, `${what}\n${r.stdout}\n${r.stderr}`).toBe(0);
  expect(ran(), what).toEqual([...where].sort());
}

/** The stop is blocked, nothing ran, and one line names `folder` and the two ways out. */
function expectBlocked(r: Result, folder: string, back: string, what = "") {
  expect(r.code, `${what}\n${r.stdout}\n${r.stderr}`).toBe(2);
  expect(ran(), what).toEqual([]);
  expect(r.stdout, what).toBe("");
  const line = r.stderr.trimEnd();
  expect(line.split("\n"), what).toHaveLength(1);
  expect(names(line, folder), `${what}: ${line}`).toBe(true);
  expect(line, what).toMatch(/\bgo back to\b/i);
  expect(names(line, back), `${what}: ${line}`).toBe(true);
  expect(line, what).toContain("SPRINTLOOP_CHECKOUTS");
  expect(line, what).toMatch(/person/);
}

const UNTRACKED = /git does not track/;

describe("S-091 AC1: the projects of the session's checkouts are judged", () => {
  it("a worktree, the main checkout from a worktree, and one worktree from another", () => {
    const repo = repository();
    const [one, two] = [worktree(repo), worktree(repo)];
    startStory(one);
    const other = clone(repo);
    git(other, "checkout", "-q", "-b", "s-301");
    startStory(other);
    for (const start of [repo, two]) {
      expectJudged(hook("stop", { start, cwd: one }), [one], start);
      expectJudged(hook("stop", { start, cwd: join(one, "src") }), [one], start);
      expectBlocked(hook("stop", { start, cwd: other }), other, start);
    }
    const inside = busy(worktree(repo, join(repo, ".claude", "worktrees", "three")));
    for (const start of [repo, two]) expectJudged(stop(start, inside), [inside], start);
    git(repo, "checkout", "-q", "-b", "s-301");
    startStory(repo);
    expectJudged(hook("stop", { start: two, cwd: repo }), [repo]);
    startStory(two, 1);
    const failed = hook("stop", { start: repo, cwd: two });
    expect(failed.code, failed.stderr).toBe(2);
    expect(failed.stderr).toContain("step failed with 1");
    expect(ran()).toEqual([repo, two].sort());
  });

  it("the start folder is below the top: the top, another project and a worktree are judged", () => {
    const repo = repository();
    const tree = busy(worktree(repo));
    const nested = join(repo, "packages", "a");
    mkdirSync(join(repo, "docs", "deep"), { recursive: true });
    for (const start of [join(repo, "docs", "deep"), join(repo, "src")]) {
      expectJudged(stop(start, tree), [tree], start);
      busy(nested);
      expectJudged(stop(start, nested), [nested], start);
      edit(story(nested), /^status: .*$/m, "status: specified");
      busy(repo);
      expectJudged(stop(start, nested), [repo], start);
      edit(story(repo), /^status: .*$/m, "status: specified");
      const other = busy(clone(repo));
      expectBlocked(stop(start, other), other, start);
    }
    busy(repo);
    expectJudged(stop(nested, repo), [repo]);
    expectJudged(stop(nested, tree), [tree]);
  });

  it("the start folder's checkout keeps its git folder somewhere else", () => {
    const repo = repository(join(temp(), "repo"), "--separate-git-dir", join(temp(), "store"));
    const nested = busy(join(repo, "packages", "a"));
    const tree = busy(worktree(repo));
    expectJudged(stop(join(repo, "src"), nested), [nested]);
    expectJudged(stop(repo, tree), [tree]);
    const other = busy(clone(repo));
    expectBlocked(stop(repo, other), other, repo);
  });

  it("a worktree whose links are relative", () => {
    const repo = repository();
    const tree = busy(worktree(repo));
    const entry = join(repo, ".git", "worktrees", "tree");
    writeFileSync(join(tree, ".git"), `gitdir: ${relative(tree, entry)}\n`);
    writeFileSync(join(entry, "gitdir"), `${relative(entry, join(tree, ".git"))}\n`);
    expectJudged(stop(repo, tree), [tree]);
    busy(repo);
    expectJudged(stop(tree, repo), [repo, tree]);
    const other = busy(clone(repo));
    expectBlocked(stop(tree, other), other, tree);
  });

  it("below a top, a project that git tracks there, and not one that only lies there", () => {
    const repo = repository();
    const tree = worktree(repo);
    for (const [start, top] of [
      [repo, repo],
      [repo, tree],
      [tree, repo],
    ] as const) {
      const what = `${top} from ${start}`;
      const nested = busy(join(top, "packages", "a"));
      expectJudged(stop(start, nested), [nested], what);
      edit(story(nested), /^status: .*$/m, "status: specified");
      const loose = busy(project(join(top, "packages", "b")));
      const r = stop(start, join(loose, "src"));
      expectBlocked(r, loose, start, what);
      expect(r.stderr).toMatch(UNTRACKED);
      git(top, "add", "packages/b");
      expectJudged(stop(start, loose), [loose], what);
      git(top, "rm", "-rq", "--cached", "packages/b");
      rmSync(loose, { recursive: true });
    }
  });
});

describe("S-091 AC2: anywhere else no command runs, and the line says what to do", () => {
  it("a second clone, beside the session's checkout or inside it", () => {
    const repo = repository();
    const beside = clone(repo);
    const inside = clone(repo, join(repo, "work", "copy"));
    for (const other of [beside, inside]) {
      const nested = join(other, "packages", "a");
      busy(other);
      expectBlocked(stop(repo, other), other, repo);
      expectBlocked(stop(repo, join(other, "src")), other, repo);
      expectBlocked(stop(repo, nested), other, repo);
      edit(story(other), /^status: .*$/m, "status: specified");
      busy(nested);
      expectBlocked(stop(repo, nested), other, repo);
      busy(other);
    }
    // Nor does the start folder's: that one runs once the turn ends there.
    busy(repo);
    expectBlocked(stop(repo, beside), beside, repo);
    expectJudged(stop(repo, repo), [repo]);
  });

  it("a folder of the session's checkout that git does not track, whatever its name", () => {
    const repo = repository();
    writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
    commit(repo, "chore: ignore");
    for (const name of [
      "unpacked",
      "node_modules/dep",
      "-xdocs",
      "-x",
      "--exclude=a",
      "--format=x",
      "--",
      "packages/?",
      ":(top)packages",
    ]) {
      const loose = busy(project(join(repo, name)));
      const r = stop(repo, loose);
      expectBlocked(r, loose, repo, name);
      expect(r.stderr, name).toMatch(UNTRACKED);
    }
    const tracked = busy(join(repo, "packages", "a"));
    expectJudged(stop(repo, tracked), [tracked]);
  });

  it("a checkout whose .git names the session's repository, which does not list it", () => {
    const repo = repository();
    const tree = worktree(repo);
    const other = busy(clone(repo));
    const entry = join(repo, ".git", "worktrees", "tree");
    const at = join(other, ".git");
    const own = join(other, "store", "worktrees", "tree");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "gitdir"), `${at}\n`);
    writeFileSync(join(own, "commondir"), `${join(repo, ".git")}\n`);
    const forms: [string, () => void][] = [
      ["a worktree's entry", () => writeFileSync(at, `gitdir: ${entry}\n`)],
      ["the git folder", () => writeFileSync(at, `gitdir: ${join(repo, ".git")}\n`)],
      ["no entry", () => writeFileSync(at, `gitdir: ${join(repo, ".git", "worktrees", "no")}\n`)],
      ["an entry of its own", () => writeFileSync(at, `gitdir: ${own}\n`)],
      ["a link to the git folder", () => symlinkSync(join(repo, ".git"), at)],
      ["a link to a worktree's .git", () => symlinkSync(join(tree, ".git"), at)],
      ["a link to an entry", () => symlinkSync(entry, at)],
    ];
    for (const [what, make] of forms) {
      rmSync(at, { recursive: true, force: true });
      make();
      expectBlocked(stop(repo, other), other, repo, what);
      expectBlocked(stop(tree, other), other, tree, what);
    }
  });

  it("a submodule of the session's repository", () => {
    const repo = repository();
    const library = repository();
    git(repo, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library, "lib");
    commit(repo, "chore: add a submodule");
    const other = busy(join(repo, "lib"));
    expectBlocked(stop(repo, other), other, repo);
    expectBlocked(stop(repo, join(other, "src")), other, repo);
    expectJudged(stop(repo, other, other), [other]);
  });

  it("every other project when the session started in no checkout", () => {
    const above = temp();
    const [one, two] = [repository(join(above, "one")), repository(join(above, "two"))];
    busy(one);
    busy(two);
    expectBlocked(stop(above, one), one, above);
    expectBlocked(stop(above, two), two, above);
    // One that is in no checkout either: the project's own folder.
    const plain = busy(project(join(above, "plain")));
    expectBlocked(stop(above, join(plain, "src")), plain, above);
    expectJudged(stop(plain, plain), [plain]);
    expectJudged(stop(above, above), []);
  });

  it("with the variable unset or empty, the folder where the hook runs is the start folder", () => {
    const [repo, other] = [busy(repository()), busy(repository())];
    for (const env of [{}, { CLAUDE_PROJECT_DIR: "" }]) {
      const session = { start: undefined, env, from: repo, args: ["--no-oracle"] };
      expectJudged(hook("stop", { ...session, cwd: repo }), [repo]);
      expectBlocked(hook("stop", { ...session, cwd: other }), other, repo);
    }
  });

  it("with no story in progress there, nothing of it runs and nothing is said", () => {
    const [repo, other] = [repository(), clone(repository())];
    const r = stop(repo, other);
    expect([r.code, r.stdout, r.stderr]).toEqual([0, "", ""]);
    expect(ran()).toEqual([]);
    busy(repo);
    const judged = stop(repo, other);
    expect(judged.stderr).not.toContain(other);
    expectJudged(judged, [repo]);
    busy(other);
    expectBlocked(stop(repo, other), other, repo);
  });

  it("a story there that cannot be read, and a workflow that is no regular file", () => {
    const repo = busy(repository());
    const other = clone(repo);
    for (let i = 400; i < 480; i++) writeFileSync(story(other, `S-${i}`), "---\ntitle: [\n---\n");
    expectBlocked(stop(repo, other), other, repo, "unreadable stories");
    for (let i = 400; i < 480; i++) rmSync(story(other, `S-${i}`));
    const workflow = join(other, ".sprint", "workflow.yaml");
    rmSync(workflow);
    mkdirSync(workflow);
    expectBlocked(stop(repo, other), other, repo, "a folder");
    rmSync(workflow, { recursive: true });
    expect(spawnSync("mkfifo", [workflow]).status).toBe(0);
    expectBlocked(stop(repo, other), other, repo, "a named pipe");
  });

  it("the start folder is gone: the line names the nearest folder above it", () => {
    const repo = repository();
    const base = temp();
    const tree = worktree(repo, join(base, "trees", "one"));
    rmSync(join(base, "trees"), { recursive: true });
    busy(repo);
    const session = { start: tree, from: base, args: ["--no-oracle"] };
    expectBlocked(hook("stop", { ...session, cwd: repo }), repo, base);
    expectJudged(hook("stop", { ...session, cwd: base }), []);
  });

  it("the line names both folders however long their paths are", () => {
    const long = (dir: string) => join(dir, ...Array(5).fill("n".repeat(50)));
    const start = repository(join(long(temp()), "start"));
    const parent = temp();
    const other = busy(repository(join(long(parent), "other")));
    const r = stop(start, other);
    expect(r.code).toBe(2);
    expect(ran()).toEqual([]);
    expect(r.stderr.trimEnd().split("\n")).toHaveLength(1);
    expect(names(r.stderr, start), r.stderr).toBe(true);
    expect(r.stderr).toContain(`${parent}/n`);
    expect(r.stderr).toMatch(/n\/other\b/);
    expect(r.stderr).toContain("SPRINTLOOP_CHECKOUTS");
  });
});

describe("S-091 AC3: the checkouts that SPRINTLOOP_CHECKOUTS names", () => {
  it("a named folder and all below it, in a list or alone", () => {
    const base = temp();
    const repo = busy(repository(join(base, "repo")));
    const longer = busy(repository(join(base, "repo-2")));
    const nested = join(repo, "packages", "a");
    const start = temp();
    expectBlocked(stop(start, repo), repo, start);
    expectBlocked(stop(start, longer, repo), longer, start);
    expectBlocked(stop(start, repo, nested), repo, start);
    for (const named of [repo, `${repo}/`, base, [temp(), repo].join(delimiter)]) {
      expectJudged(stop(start, repo, named), [repo], named);
      expectJudged(stop(start, nested, named), [repo], named);
    }
    busy(repo, 1);
    const failed = stop(start, repo, repo);
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain("step failed with 1");
    expect(ran()).toEqual([repo]);
  });

  it("a named link counts for the folder that it leads to", () => {
    const [base, links, start] = [temp(), temp(), temp()];
    const repo = busy(repository(join(base, "repo")));
    const loose = busy(project(join(repo, "unpacked")));
    symlinkSync(base, join(links, "base"));
    symlinkSync(join(repo, "unpacked"), join(links, "unpacked"));
    expectJudged(stop(start, repo, join(links, "base")), [repo]);
    expectBlocked(stop(start, repo, join(links, "unpacked")), repo, start);
    edit(story(repo), /^status: .*$/m, "status: specified");
    expectJudged(stop(repo, loose, join(links, "unpacked")), [loose]);
  });

  it("another checkout of a named checkout's repository, and what git tracks in it", () => {
    const repo = repository();
    const tree = worktree(repo);
    const start = temp();
    const nested = busy(join(tree, "packages", "a"));
    expectBlocked(stop(start, nested), tree, start);
    expectJudged(stop(start, nested, repo), [nested]);
    const loose = busy(project(join(tree, "unpacked")));
    expectBlocked(stop(start, loose, repo), loose, start);
    busy(repo);
    expectJudged(stop(start, repo, tree), [repo]);
    const other = busy(clone(repo));
    expectBlocked(stop(start, other, repo), other, start);
  });

  it("a relative, an empty and a ~ entry name nothing", () => {
    const home = temp();
    const repo = busy(repository(join(home, "repo")));
    const start = temp();
    const session = { start, cwd: repo, from: repo, args: ["--no-oracle"] };
    for (const named of ["", delimiter, ".", "../repo", "..", "~", "~/repo", `.${delimiter}`]) {
      const env = { SPRINTLOOP_CHECKOUTS: named, HOME: home };
      expectBlocked(hook("stop", { ...session, env }), repo, start, JSON.stringify(named));
    }
    expectJudged(stop(start, repo, `${delimiter}.${delimiter}${repo}`), [repo]);
  });

  it("a named checkout that every user can write is still refused", () => {
    const repo = busy(repository());
    const start = temp();
    chmodSync(repo, 0o777);
    const r = stop(start, repo, repo);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("writable by other users");
    expect(ran()).toEqual([]);
    chmodSync(repo, 0o755);
    expectJudged(stop(start, repo, repo), [repo]);
    expectBlocked(stop(start, repo), repo, start);
  });
});

describe("S-091 AC4: a benchmark replica", () => {
  /** A workspace with S-301 in progress, a worktree, a clone, and what the runner recorded. */
  function replica() {
    const workspace = repository();
    git(workspace, "checkout", "-q", "-b", "s-301");
    startStory(workspace);
    const files = readdirSync(join(workspace, ".sprint"), { recursive: true, encoding: "utf8" });
    const sums = files
      .filter((file) => /\.(md|yaml)$/.test(file))
      .map((file) => {
        const bytes = readFileSync(join(workspace, ".sprint", file));
        return [file, createHash("sha256").update(bytes).digest("hex")];
      });
    const expected = join(temp(), "expect.json");
    writeFileSync(expected, JSON.stringify(Object.fromEntries(sums)));
    const at = (cwd: string) =>
      hook("stop", { start: workspace, cwd, env: { SPL_BENCH_EXPECT: expected } });
    return { workspace, tree: worktree(workspace), copy: clone(workspace), at };
  }

  it("the workspace and its worktree are judged, and a clone's commands do not run", () => {
    const { workspace, tree, copy, at } = replica();
    expectJudged(at(workspace), [workspace]);
    expectJudged(at(tree), [workspace, tree]);
    expectBlocked(at(copy), copy, workspace);
    edit(story(workspace), /^status: .*$/m, "status: done");
    for (const cwd of [workspace, tree, copy]) expect(at(cwd).code, cwd).toBe(2);
    expect(ran()).toEqual([]);
  });

  it("without the workspace's .sprint/ every stop is refused, wherever it is", () => {
    const { workspace, tree, copy, at } = replica();
    renameSync(join(workspace, ".sprint"), join(temp(), "away"));
    for (const cwd of [workspace, tree, copy, temp()]) {
      const r = at(cwd);
      expect(r.code, `${cwd}: ${r.stderr}`).toBe(2);
      expect(ran(), cwd).toEqual([]);
    }
  });
});

describe("S-091 AC5: the reason of a denied call", () => {
  function reasonOf(dir: string, patterns: string[], file = "locked/a"): string {
    edit(
      join(dir, ".sprint", "workflow.yaml"),
      /protected_paths:[\s\S]*$/,
      `protected_paths: ${JSON.stringify(patterns)}\n`,
    );
    const call = { tool_name: "Write", tool_input: { file_path: join(dir, file), content: "x" } };
    const r = hook("pre-tool-use", { start: temp(), cwd: temp() }, call);
    const out = JSON.parse(r.stdout).hookSpecificOutput;
    expect(out.permissionDecision).toBe("deny");
    edit(join(dir, ".sprint", "workflow.yaml"), /protected_paths:[\s\S]*$/, "protected_paths:\n");
    return out.permissionDecisionReason;
  }
  const PATTERNS = ["locked/**", "locked/*", "*/a", "**/a", "locked/a", "locked/?"];

  it("names the folder of the project, and quotes three patterns and how many more there are", () => {
    const dir = busy(project(join(temp(), "proj")));
    for (const [count, more] of [
      [1, undefined],
      [3, undefined],
      [4, "1 more"],
      [6, "3 more"],
    ] as const) {
      const reason = reasonOf(dir, [...PATTERNS.slice(0, count), "elsewhere/**"]);
      expect(names(reason.replaceAll(join(dir, "locked"), ""), dir), reason).toBe(true);
      const quoted = PATTERNS.filter((p) => reason.includes(`"${p}"`));
      expect(quoted, reason).toEqual(PATTERNS.slice(0, Math.min(count, 3)));
      if (more === undefined) expect(reason).not.toMatch(/\d more/);
      else expect(reason).toContain(more);
      expect(reason).not.toContain("elsewhere");
    }
  });

  it("a quote in a pattern does not end the quoted text", () => {
    const dir = busy(project(join(temp(), "proj")));
    const reason = reasonOf(dir, ['locked/[a"]*']);
    expect(reason.match(/"/g), reason).toHaveLength(2);
    expect(reason).toContain("locked/[a");
    expect(names(reason.replaceAll(join(dir, "locked"), ""), dir), reason).toBe(true);
  });
});

describe("S-091 AC6: the docs", () => {
  const text = (file: string) => readFileSync(resolve(file), "utf8").replace(/\s+/g, " ");

  it("say in which checkouts commands run, and name the variable", () => {
    for (const file of [
      "plugin/README.md",
      "docs/limitations.md",
      "docs/security/threat-model.md",
    ]) {
      const at = text(file);
      expect(at, file).toContain("SPRINTLOOP_CHECKOUTS");
      expect(at, file).toMatch(/where the session started/);
      expect(at, file).toMatch(/worktree/);
    }
  });

  it("the README says where to set it, and for whom", () => {
    const readme = text("plugin/README.md");
    const from = readme.indexOf("**Whose commands.**");
    expect(from).toBeGreaterThan(0);
    const part = readme.slice(from, readme.indexOf("ownership check. When", from));
    for (const word of [
      "$CLAUDE_PROJECT_DIR",
      "same repository",
      "a second clone",
      "~/.claude/settings.json",
      "cloud session",
      "above several repositories",
      "SPRINTLOOP_CHECKOUTS",
    ]) {
      expect(part, word).toContain(word);
    }
  });

  it("a review keeps to its own checkout", () => {
    const reviewer = text("plugin/agents/reviewer.md");
    expect(reviewer).toMatch(/go back to the folder where your session started/);
    expect(reviewer).toMatch(/[Nn]ever set `SPRINTLOOP_CHECKOUTS`/);
    const contributing = text("CONTRIBUTING.md");
    expect(contributing).toMatch(/start the session in your own checkout, not in that clone/);
    expect(contributing).toMatch(/do not name the clone in `SPRINTLOOP_CHECKOUTS`/);
  });

  it("no hook checks a project of another user", () => {
    expect(text("docs/limitations.md")).toMatch(
      /belongs to another user than you or root is not read at all.{0,200}no hook of the plugin checks anything there/,
    );
  });
});

describe("S-091 AC7: what else runs in a second clone is as before", () => {
  it("SessionEnd, PreToolUse and PostToolUse see it, and spl check dod and spl move run there", () => {
    const repo = repository();
    const other = clone(repo);
    git(other, "checkout", "-q", "-b", "s-301");
    startStory(other);
    expectBlocked(hook("stop", { start: repo, cwd: other }), other, repo);
    expect(hook("session-end", { start: repo, cwd: other }, { reason: "other" }).code).toBe(0);
    const ledger = (dir: string) => join(dir, ".sprint", "ledger.jsonl");
    expect(readFileSync(ledger(other), "utf8")).toContain('"story":"S-301"');
    expect(existsSync(ledger(repo))).toBe(false);
    const file = join(other, "tests", "acceptance", "S-301.alpha.txt");
    const call = (tool: string, input: object) => ({ tool_name: tool, tool_input: input });
    const write = call("Write", { file_path: file, content: "x" });
    const denied = hook("pre-tool-use", { start: repo, cwd: other }, write);
    expect(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    const checked = () =>
      hook("post-tool-use", { start: repo, cwd: other }, call("Bash", { command: "true" }));
    expect(checked().code).toBe(0);
    const locked = readFileSync(file);
    writeFileSync(file, "changed\n");
    const changed = checked();
    expect(changed.code).toBe(2);
    expect(changed.stderr).toContain("S-301.alpha.txt");
    writeFileSync(file, locked);
    for (const args of [
      ["check", "dod", "S-301"],
      ["move", "S-301", "verified"],
    ]) {
      const r = spawnSync(process.execPath, [CLI, ...args], {
        cwd: other,
        env: { ...baseEnv(), CLAUDE_PROJECT_DIR: repo },
        encoding: "utf8",
      });
      expect(r.status, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
      expect(ran()).toEqual([other]);
    }
    expect(readFileSync(story(other), "utf8")).toMatch(/^status: verified$/m);
  });
});
