import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Git } from "../../../../src/gates/dod/oracle.js";
import { checkPullRequest } from "../../../../src/gates/pr/check.js";
import { mergeResult } from "../../../../src/gates/pr/merge.js";

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-mrg-")));
  dirs.push(dir);
  return dir;
};

const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "U",
  GIT_AUTHOR_EMAIL: "u@example.invalid",
  GIT_COMMITTER_NAME: "U",
  GIT_COMMITTER_EMAIL: "u@example.invalid",
};
const git = (dir: string, ...args: string[]) => {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (dir: string, files: Record<string, string | null>) => {
  for (const [path, text] of Object.entries(files)) {
    rmSync(join(dir, path), { force: true });
    if (text === null) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "files");
};
const lines = (edits: Record<number, string> = {}) =>
  Array.from({ length: 20 }, (_, i) => `${edits[i] ?? `line ${i}`}\n`).join("");

/** `main` and `topic`, checked out, with `theirs` and `mine` on top of the same commit. */
function repo(
  before: Record<string, string>,
  mine: Record<string, string | null>,
  theirs: Record<string, string | null>,
  { dir = temp(), format = "sha1" } = {},
): string {
  git(dir, "init", "-q", "-b", "main", `--object-format=${format}`);
  commit(dir, before);
  git(dir, "checkout", "-q", "-b", "topic");
  commit(dir, mine);
  git(dir, "checkout", "-q", "main");
  commit(dir, theirs);
  git(dir, "checkout", "-q", "topic");
  return dir;
}
/** The merge of `topic` into `main`; its folder is removed after the test. */
const merged = (dir: string) => {
  const [tip, head] = [git(dir, "rev-parse", "main"), git(dir, "rev-parse", "topic")];
  return mergeResult(new Git(dir), tip, head, dirs);
};
/** The tree that `git merge` itself makes, in the work tree of `dir`. */
const byGit = (dir: string) => {
  git(dir, "checkout", "-q", "--detach", "main");
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge", "topic");
  return git(dir, "rev-parse", "HEAD^{tree}");
};
const both = [
  { a: lines(), b: lines({ 0: "b" }), gone: "gone\n" },
  {
    a: lines({ 15: "topic" }),
    b: lines({ 0: "b", 15: "topic" }),
    "new\n\u00e9": "x\n",
    gone: null,
  },
  { a: lines({ 2: "main" }), b: null, c: lines({ 0: "b" }), other: "other\n" },
] as const;

describe("mergeResult", () => {
  it.each(["sha1", "sha256"])("is the tree of git's own merge, in a %s repository", (format) => {
    const dir = repo(...both, { format });
    const result = merged(dir);
    const after = new Map(result.changed.map((e) => [e.path, e.after]));
    expect([...after.keys()].sort()).toEqual(["a", "c", "gone", "new\n\u00e9"]);
    expect(after.get("gone")).toBeUndefined();
    const reader = new Git(dir, undefined, result.vars);
    expect(reader.run(["show", `${result.tree}:a`])).toBe(lines({ 2: "main", 15: "topic" }));
    const id = reader.run(["rev-parse", `${result.tree}:c`]).trim();
    expect(after.get("c")).toBe(`100644 ${id}`);
    expect(result.tree).toBe(byGit(dir));
  });

  it("writes nothing to the clone, whose folder can have any name", () => {
    const parent = temp();
    const names = ["a:b", '"q', "back\\slash", "two words", "\u00e9"];
    for (const name of names) {
      const dir = join(parent, name);
      mkdirSync(dir);
      repo(...both, { dir });
      const files = () => (readdirSync(join(dir, ".git"), { recursive: true }) as string[]).sort();
      const before = files();
      expect(merged(dir).changed, name).toHaveLength(4);
      expect(files()).toEqual(before);
    }
  });

  it("reads the objects of a clone that borrows them from another one", () => {
    const dir = repo(...both);
    const parent = temp();
    git(parent, "clone", "-q", "--shared", dir, "shared");
    const shared = join(parent, "shared");
    git(shared, "branch", "-q", "main", "origin/main");
    expect(merged(shared).tree).toBe(byGit(dir));
  });

  it("uses no setting or attribute of the user", () => {
    const dir = repo(...both);
    const home = temp();
    mkdirSync(join(home, "git"));
    writeFileSync(join(home, "git/attributes"), "* merge=binary\n");
    writeFileSync(join(home, "config"), "[merge]\n\trenames = false\n");
    vi.stubEnv("XDG_CONFIG_HOME", home);
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(home, "config"));
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "merge.renames");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "false");
    expect(merged(dir).changed.map((e) => e.path)).toContain("c");
  });

  it("tells a conflict from an error", () => {
    const conflict = /^git finds a conflict/;
    expect(() => merged(repo({ a: "1\n" }, { a: "2\n" }, { a: "3\n" }))).toThrow(conflict);
    // Git's default for a file added to a folder that the other side renamed.
    const folder = { "old/a": lines(), "old/b": lines({ 0: "b" }) };
    const renamed = { "old/a": null, "old/b": null, "new/a": lines(), "new/b": lines({ 0: "b" }) };
    expect(() => merged(repo(folder, { "old/c": "c\n" }, renamed))).toThrow(conflict);

    const dir = repo(...both);
    const blob = git(dir, "rev-parse", "main:a");
    const file = join(dir, ".git/objects", blob.slice(0, 2), blob.slice(2));
    renameSync(file, `${file}.away`);
    expect(() => merged(dir)).toThrow(/^git merge-tree failed: /);
    renameSync(`${file}.away`, file);
    vi.stubEnv("TMPDIR", join(dir, "none"));
    expect(() => merged(dir)).toThrow(/ENOENT/);
  });
});

describe("checkPullRequest, with a base branch that has moved", () => {
  const WORKFLOW =
    'version: 1\noracle:\n  protected_paths: ["tests/acceptance/**"]\nlimits:\n  max_pr_changed_lines: 600\n';
  const project = (mine: Record<string, string>, theirs: Record<string, string>) =>
    repo(
      {
        ".sprint/workflow.yaml": WORKFLOW,
        ".sprint/stories/S-001.md": "---\nid: S-001\n---\n",
        "src/a.ts": lines(),
      },
      mine,
      theirs,
    );
  const check = (dir: string) => {
    const [base, head] = [git(dir, "rev-parse", "main"), git(dir, "rev-parse", "HEAD")];
    const pr = { number: 1, title: "S-001 x", body: "", labels: [], baseSha: base, headSha: head };
    return checkPullRequest(dir, pr);
  };

  it("leaves no temporary folder, with a merge or without", () => {
    const scratch = temp();
    vi.stubEnv("TMPDIR", scratch);
    for (const [line, names] of [
      [15, ["oracle", "size", "story", "workflow"]],
      [2, ["oracle", "size", "story", "workflow", "merge"]],
    ] as const) {
      const dir = project(
        { "src/a.ts": lines({ [line]: "b" }) },
        { "src/a.ts": lines({ 2: "a" }) },
      );
      const index = statSync(join(dir, ".git/index")).mtimeMs;
      const gates = check(dir);
      expect(gates.map((g) => g.name)).toEqual(names);
      expect(gates.every((g) => g.ok)).toBe(true);
      expect(gates.at(-1)?.notice === true).toBe(line === 2);
      expect(readdirSync(scratch).filter((name) => name.startsWith("spl-merge-"))).toEqual([]);
      expect(statSync(join(dir, ".git/index")).mtimeMs).toBe(index);
    }
  });

  it("names what the merge changes when a name holds a line break or is not UTF-8", () => {
    const dir = project({}, { "docs/a.md": "a\n" });
    const folder = join(dir, ".sprint/exceptions");
    mkdirSync(folder);
    for (const name of [
      "X\n1.md",
      Buffer.from("X\xff.md", "latin1"),
      Buffer.from("X\xfe.md", "latin1"),
    ])
      writeFileSync(Buffer.concat([Buffer.from(`${folder}/`), Buffer.from(name)]), "x\n");
    commit(dir, {});
    const exceptions = check(dir).at(-1);
    expect(exceptions?.name).toBe("exceptions");
    expect(exceptions?.ok).toBe(false);
    expect(exceptions?.details.slice(1)).toEqual([
      '  ".sprint/exceptions/X\\n1.md"',
      '  ".sprint/exceptions/X\\376.md"',
      '  ".sprint/exceptions/X\\377.md"',
    ]);
  });

  it("judges HEAD, and says why, when there is no folder for the merge", () => {
    const dir = project({ "src/a.ts": lines({ 15: "b" }) }, { "src/b.ts": "b\n" });
    vi.stubEnv("TMPDIR", join(dir, "none"));
    const gates = check(dir);
    expect(gates.every((g) => g.ok)).toBe(true);
    expect(gates.at(-1)?.details).toHaveLength(1);
    expect(gates.at(-1)?.details[0]).toMatch(/^the merge's result was not used.*ENOENT/);
    expect(readFileSync(join(dir, "src/a.ts"), "utf8")).toContain("b\n");
  });
});
