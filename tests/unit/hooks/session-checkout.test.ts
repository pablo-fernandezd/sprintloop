// Whose commands the Stop hook runs (S-091): `elsewhere` names the folder of a project whose
// commands it must not run, and says nothing for one whose commands it may.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { elsewhere, wayBack } from "../../../src/hooks/session-checkout.js";

const GIT_ENV = {
  PATH: process.env.PATH ?? "",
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-own-")));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** A folder with a `.sprint/workflow.yaml`. */
function project(dir: string): string {
  mkdirSync(join(dir, ".sprint"), { recursive: true });
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), "version: 1\n");
  return dir;
}

/** A repository at `dir` with a project at its top and one, tracked too, in `packages/a`. */
function repository(dir = join(temp(), "repo")): string {
  project(dir);
  project(join(dir, "packages", "a"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: base");
  return dir;
}

function worktree(repo: string, ...options: string[]): string {
  const dir = join(temp(), "tree");
  git(repo, ...options, "worktree", "add", "-q", "--detach", dir);
  return dir;
}

function clone(repo: string): string {
  const dir = join(temp(), "copy");
  git(repo, "clone", "-q", "--no-hardlinks", repo, dir);
  return dir;
}

const answer = (root: string, start: string | undefined, named?: string) =>
  elsewhere(root, undefined, {
    ...(start !== undefined && { CLAUDE_PROJECT_DIR: start }),
    ...(named !== undefined && { SPRINTLOOP_CHECKOUTS: named }),
  });
const from = (...args: Parameters<typeof answer>) => answer(...args)?.folder;

describe("the checkout where the session started", () => {
  it("its projects: at or above the start, at its top, and a tracked one", () => {
    const repo = repository();
    const inner = join(repo, "packages", "a");
    mkdirSync(join(repo, "src"));
    for (const start of [repo, join(repo, "src"), inner, `${repo}/`]) {
      expect(from(repo, start), start).toBeUndefined();
      expect(from(inner, start), start).toBeUndefined();
    }
  });

  it("a folder that only lies in it is not part of it", () => {
    const repo = repository();
    const loose = project(join(repo, "tmp", "unpacked"));
    const dependency = project(join(repo, "node_modules", "dep"));
    expect(from(loose, repo)).toBe(loose);
    expect(from(dependency, repo)).toBe(dependency);
    expect(from(loose, loose)).toBeUndefined();
    expect(answer(loose, repo)?.reason).toMatch(/^git does not track its \.sprint\/workflow\.yaml/);
    git(repo, "add", "tmp");
    expect(from(loose, repo)).toBeUndefined();
  });

  it("a folder's name is only a name to git", () => {
    const repo = repository();
    for (const name of ["-x", "-xdocs", "--exclude=a", "--format=x", "--", ":(top)", "pack*"]) {
      const loose = project(join(repo, name));
      expect(from(loose, repo), name).toBe(loose);
      git(repo, "--literal-pathspecs", "add", "--", name);
      expect(from(loose, repo), name).toBeUndefined();
    }
  });

  it("the variables that point git at another repository or index change nothing", () => {
    const [repo, other] = [repository(), repository()];
    const loose = project(join(repo, "tmp"));
    project(join(other, "tmp"));
    git(other, "add", "tmp");
    const at = join(other, ".git");
    const vars = { GIT_DIR: at, GIT_INDEX_FILE: join(at, "index"), GIT_WORK_TREE: other };
    const before = Object.keys(vars).map((name) => [name, process.env[name]] as const);
    Object.assign(process.env, vars);
    try {
      expect(from(loose, repo)).toBe(loose);
      expect(from(join(repo, "packages", "a"), repo)).toBeUndefined();
    } finally {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it("a git that cannot answer is the reason", () => {
    const repo = repository();
    writeFileSync(join(repo, ".git", "index"), "no index");
    const found = answer(join(repo, "packages", "a"), repo);
    expect(found?.folder).toBe(join(repo, "packages", "a"));
    expect(found?.reason).toMatch(/^git ls-files failed: /);
    expect(from(repo, repo)).toBeUndefined();
  });

  it("a repository inside it is another checkout, whatever kind of .git it has", () => {
    const repo = repository();
    const inner = join(repo, "vendor", "copy");
    cpSync(clone(repo), inner, { recursive: true });
    expect(from(inner, repo)).toBe(inner);
    expect(from(join(inner, "packages", "a"), repo)).toBe(inner);
    // Even with its .git broken: a link that leads nowhere, an empty file, a named pipe.
    rmSync(join(inner, ".git"), { recursive: true });
    symlinkSync(join(inner, "nowhere"), join(inner, ".git"));
    expect(from(inner, repo)).toBe(inner);
    rmSync(join(inner, ".git"));
    writeFileSync(join(inner, ".git"), "");
    expect(from(inner, repo)).toBe(inner);
    rmSync(join(inner, ".git"));
    expect(spawnSync("mkfifo", [join(inner, ".git")]).status).toBe(0);
    expect(from(inner, repo)).toBe(inner);
  });

  it("nor is one that git tracks here once it has a .git, whatever that is", () => {
    const repo = repository();
    const inner = join(repo, "packages", "a");
    expect(from(inner, repo)).toBeUndefined();
    symlinkSync(join(inner, "nowhere"), join(inner, ".git"));
    expect(from(inner, repo)).toBe(inner);
    rmSync(join(inner, ".git"));
    // One that cannot be looked at counts as well; root can look at every one.
    chmodSync(inner, 0o600);
    try {
      expect(from(inner, repo)).toBe(process.getuid?.() === 0 ? undefined : inner);
    } finally {
      chmodSync(inner, 0o755);
    }
  });

  it("a start that is a link: the folder that it leads to, and the project on its path", () => {
    const repo = repository();
    const away = repository();
    symlinkSync(join(away, "packages"), join(repo, "docs"));
    expect(from(away, join(repo, "docs"))).toBeUndefined();
    expect(from(repo, join(repo, "docs"))).toBeUndefined();
  });

  it("a start folder outside every checkout makes none the session's", () => {
    const repo = repository();
    expect(from(repo, temp())).toBe(repo);
    // Above several repositories, the session started in none of them.
    expect(from(repo, dirname(repo))).toBe(repo);
  });

  it("without $CLAUDE_PROJECT_DIR it is the working directory, as for the launcher", () => {
    const repo = repository();
    for (const start of [undefined, ""]) {
      expect(from(repo, start)).toBe(repo);
      expect(from(process.cwd(), start)).toBeUndefined();
    }
    expect(from(repo, relative(process.cwd(), repo))).toBeUndefined();
  });
});

describe("the other checkouts of the session's repository", () => {
  it("a worktree from the main checkout, the main one from a worktree, and between two", () => {
    const repo = repository();
    const [one, two] = [worktree(repo), worktree(repo)];
    for (const [root, start] of [
      [one, repo],
      [repo, one],
      [two, one],
      [join(two, "packages", "a"), one],
    ] as const) {
      expect(from(root, start), `${root} from ${start}`).toBeUndefined();
    }
    const loose = project(join(two, "tmp"));
    expect(from(loose, one)).toBe(loose);
  });

  it("a worktree whose links are relative, and one of a bare repository", () => {
    const repo = repository();
    const tree = worktree(repo);
    const id = join(repo, ".git", "worktrees", "tree");
    writeFileSync(join(tree, ".git"), `gitdir: ${relative(tree, id)}\n`);
    writeFileSync(join(id, "gitdir"), `${relative(id, join(tree, ".git"))}\n`);
    expect(from(tree, repo)).toBeUndefined();
    expect(from(repo, tree)).toBeUndefined();
    const bare = join(temp(), "bare.git");
    git(repo, "clone", "-q", "--bare", repo, bare);
    expect(from(worktree(bare), worktree(bare))).toBeUndefined();
  });

  it("a clone is another repository, one that shares the objects too", () => {
    const repo = repository();
    const copy = clone(repo);
    expect(from(copy, repo)).toBe(copy);
    expect(from(repo, copy)).toBe(repo);
    const shared = join(temp(), "shared");
    git(repo, "clone", "-q", "--shared", repo, shared);
    expect(from(shared, repo)).toBe(shared);
    const tree = worktree(copy);
    expect(from(tree, repo)).toBe(tree);
  });

  it("a checkout cannot make itself one of the session's repository", () => {
    const repo = repository();
    const tree = worktree(repo);
    const copy = clone(repo);
    const id = join(repo, ".git", "worktrees", "tree");
    const git = join(copy, ".git");
    const claims = (what: string, make: () => void) => {
      rmSync(git, { recursive: true, force: true });
      make();
      expect(from(copy, repo), what).toBe(copy);
      expect(from(copy, tree), what).toBe(copy);
    };
    claims("an entry that names another folder", () => writeFileSync(git, `gitdir: ${id}\n`));
    claims("the git folder itself", () => writeFileSync(git, `gitdir: ${join(repo, ".git")}\n`));
    claims("an entry that is not there", () =>
      writeFileSync(git, `gitdir: ${join(repo, ".git", "worktrees", "other")}\n`),
    );
    claims("a link to the git folder", () => symlinkSync(join(repo, ".git"), git));
    claims("a link to the worktree's .git", () => symlinkSync(join(tree, ".git"), git));
    claims("a link to the entry", () => symlinkSync(id, git));
    // An entry of its own, outside the repository's `worktrees/`, that says all the right things.
    const own = join(copy, "store", "worktrees", "tree");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "gitdir"), `${git}\n`);
    writeFileSync(join(own, "commondir"), `${join(repo, ".git")}\n`);
    claims("an entry of its own", () => writeFileSync(git, `gitdir: ${own}\n`));
    const way = `${join(repo, ".git", "worktrees")}/${relative(join(repo, ".git", "worktrees"), own)}`;
    claims("the same through ..", () => writeFileSync(git, `gitdir: ${way}\n`));
  });

  it("the folder of a worktree that is gone is not one when a clone takes its place", () => {
    const repo = repository();
    const tree = worktree(repo);
    rmSync(tree, { recursive: true });
    renameSync(clone(repo), tree);
    expect(from(tree, repo)).toBe(tree);
  });
});

describe("SPRINTLOOP_CHECKOUTS", () => {
  it("a named folder and all below it, and no sibling with a longer name", () => {
    const base = temp();
    const repo = repository(join(base, "repo"));
    const sibling = repository(join(base, "repo-2"));
    const start = temp();
    expect(from(repo, start, repo)).toBeUndefined();
    expect(from(join(repo, "packages", "a"), start, repo)).toBeUndefined();
    expect(from(repo, start, base)).toBeUndefined();
    expect(from(sibling, start, repo)).toBe(sibling);
    expect(from(repo, start, join(repo, "packages"))).toBe(repo);
    expect(from(sibling, start, [temp(), sibling].join(delimiter))).toBeUndefined();
  });

  it("a named link, and a worktree of a named checkout", () => {
    const repo = repository();
    const link = join(temp(), "link");
    symlinkSync(repo, link);
    expect(from(repo, temp(), link)).toBeUndefined();
    expect(from(worktree(repo), temp(), link)).toBeUndefined();
    const copy = clone(repo);
    expect(from(copy, temp(), link)).toBe(copy);
    // Also one to a folder that is no checkout: above one, or below its top.
    const above = join(temp(), "above");
    symlinkSync(dirname(repo), above);
    expect(from(repo, temp(), above)).toBeUndefined();
    const loose = project(join(repo, "tmp"));
    symlinkSync(loose, join(temp(), "loose"));
    expect(from(loose, repo, join(dirs.at(-1) ?? "", "loose"))).toBeUndefined();
  });

  it("ignores relative and empty entries, and ~", () => {
    const repo = repository();
    for (const named of ["", delimiter, ".", relative(process.cwd(), repo), "~", " /", "*"]) {
      expect(from(repo, temp(), named), JSON.stringify(named)).toBe(repo);
    }
  });
});

it("reads no more of a git file than a path needs", () => {
  const repo = repository();
  const tree = worktree(repo);
  const text = readFileSync(join(tree, ".git"), "utf8");
  writeFileSync(join(tree, ".git"), text + "\n".repeat(4_200 - text.length));
  expect(from(tree, repo)).toBeUndefined();
  writeFileSync(join(tree, ".git"), text + "\n".repeat(4_201 - text.length));
  expect(from(tree, repo)).toBe(tree);
});

it("stops at the deadline", () => {
  const [repo, start] = [repository(), repository()];
  const env = { CLAUDE_PROJECT_DIR: start };
  expect(() => elsewhere(repo, Date.now() - 1, env)).toThrow("ran out of time");
  expect(elsewhere(repo, Date.now() + 60_000, env)?.folder).toBe(repo);
});

it("the way back is the start folder, or the nearest one above it once it is gone", () => {
  const base = temp();
  const start = join(base, "a", "b");
  mkdirSync(start, { recursive: true });
  expect(wayBack({ CLAUDE_PROJECT_DIR: start })).toBe(start);
  rmSync(join(base, "a"), { recursive: true });
  expect(wayBack({ CLAUDE_PROJECT_DIR: start })).toBe(base);
});
