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
import { lockedChanges } from "../../../../src/gates/pr/locked.js";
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
/** To git's default a conflict: a file added to a folder that the other branch renamed. */
const FOLDER = [
  { "old/a": lines(), "old/b": lines({ 0: "b" }) },
  { "old/c": "c\n" },
  { "old/a": null, "old/b": null, "new/a": lines(), "new/b": lines({ 0: "b" }) },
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

  describe("with the user's own environment", () => {
    /** A folder with a `config` and an `attributes` file. */
    const home = () => {
      const dir = temp();
      mkdirSync(join(dir, "git"));
      writeFileSync(join(dir, "git/attributes"), "* merge=binary\n");
      writeFileSync(join(dir, "config"), "[merge]\n\tdirectoryRenames = true\n");
      return dir;
    };
    type Env = Record<string, string | undefined>;
    const stub = (env: Env) => {
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    };

    it.each<[string, (dir: string) => Env]>([
      ["global file", (dir) => ({ GIT_CONFIG_GLOBAL: join(dir, "config") })],
      [
        "system file",
        (dir) => ({ GIT_CONFIG_NOSYSTEM: undefined, GIT_CONFIG_SYSTEM: join(dir, "config") }),
      ],
      ["parameters", () => ({ GIT_CONFIG_PARAMETERS: "'merge.directoryRenames'='true'" })],
      [
        "counted variables",
        () => ({
          GIT_CONFIG_COUNT: "2",
          GIT_CONFIG_KEY_0: "spl.first",
          GIT_CONFIG_VALUE_0: "1",
          GIT_CONFIG_KEY_1: "merge.directoryRenames",
          GIT_CONFIG_VALUE_1: "true",
        }),
      ],
    ])("uses no setting of the %s", (_, env) => {
      const dir = repo(...FOLDER);
      // Git 2.43 reads it for `merge-tree`, and then finds no conflict.
      stub(env(home()));
      expect(() => merged(dir)).toThrow(/^git finds a conflict/);
    });

    it("uses no attribute of a file or a commit that the user names", () => {
      const dir = repo(...both);
      git(dir, "checkout", "-q", "--orphan", "attributes");
      commit(dir, { ".gitattributes": "* merge=binary\n" });
      git(dir, "checkout", "-q", "topic");
      for (const user of [
        { XDG_CONFIG_HOME: home() },
        { GIT_ATTR_SOURCE: git(dir, "rev-parse", "attributes") },
      ]) {
        // With either one, git finds a conflict in `a`.
        stub({ ...user, GIT_CONFIG_GLOBAL: undefined });
        expect(merged(dir).changed.map((e) => e.path)).toContain("c");
        vi.unstubAllEnvs();
      }
    });

    it("writes its objects to no folder that the user names", () => {
      const dir = repo(...both);
      const objects = join(dir, ".git/objects");
      const files = () => (readdirSync(objects, { recursive: true }) as string[]).sort();
      const before = files();
      stub({ GIT_OBJECT_DIRECTORY: objects });
      expect(merged(dir).changed).toHaveLength(4);
      expect(files()).toEqual(before);
    });
  });

  it("tells a conflict from an error", () => {
    const conflict = /^git finds a conflict/;
    expect(() => merged(repo({ a: "1\n" }, { a: "2\n" }, { a: "3\n" }))).toThrow(conflict);
    expect(() => merged(repo(...FOLDER))).toThrow(conflict);

    const dir = repo(...both);
    // For a commit that it cannot find, git exits with 1, as for a conflict.
    const [none, head] = ["1".repeat(40), git(dir, "rev-parse", "HEAD")];
    for (const [ours, theirs] of [
      [none, head],
      [head, none],
    ] as const) {
      const run = () => mergeResult(new Git(dir), ours, theirs, dirs);
      expect(run).toThrow(/^git merge-tree failed: .*1{40}/);
    }
    const blob = git(dir, "rev-parse", "main:a");
    const file = join(dir, ".git/objects", blob.slice(0, 2), blob.slice(2));
    renameSync(file, `${file}.away`);
    expect(() => merged(dir)).toThrow(/^git merge-tree failed: /);
    renameSync(`${file}.away`, file);
    // For a commit without its tree git can answer as for a conflict, so that line names both.
    const top = git(dir, "rev-parse", "main^{tree}");
    rmSync(join(dir, ".git/objects", top.slice(0, 2), top.slice(2)));
    expect(() => merged(dir)).toThrow(
      /^git (finds a conflict or cannot read an object|\S+ failed: )/,
    );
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
  const check = (dir: string, baseSha = git(dir, "rev-parse", "main")) => {
    git(dir, "update-ref", "refs/remotes/origin/main", "main");
    const pr = { number: 1, title: "S-001 x", body: "", labels: [], baseRef: "main", baseSha };
    return checkPullRequest(dir, { ...pr, headSha: git(dir, "rev-parse", "HEAD") });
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

  it("says the same whatever the files of the work tree are called", () => {
    const dir = project({ "src/a.ts": lines({ 15: "b" }) }, { "src/a.ts": lines({ 2: "a" }) });
    const [tip, start] = [git(dir, "rev-parse", "main"), git(dir, "merge-base", "main", "topic")];
    const story = "tests/acceptance/S-001.a.test.ts";
    commit(dir, { [story]: "1\n", "package.json": "{}\n", "package-lock.json": "{}\n" });
    commit(dir, { [story]: "2\n", "vitest.config.ts": "export default {};\n" });
    const more = git(dir, "rev-parse", "HEAD");
    const approvals = [{ id: "X-001", commit: more, files: ["tests/acceptance/help.ts"] }];
    const tree = mergeResult(new Git(dir), tip, more, dirs).tree;
    /** The gates of the pull request, and the locked files as the Stop hook reads them. */
    const all = () => [
      check(dir, start),
      check(dir),
      lockedChanges(new Git(dir), dir, "", ["tests/acceptance/**"], start, { approvals }),
    ];
    const before = all();
    const listed = (before[0] as ReturnType<typeof check>).map((g) => [g.name, g.ok]);
    expect(listed).toEqual([
      ["oracle", false],
      ["size", true],
      ["story", true],
      ["workflow", true],
      ["trusted", false],
    ]);
    const revs = ["HEAD", more, tip, start, tree];
    const files = [
      ".sprint/workflow.yaml",
      "vitest.config.ts",
      "package.json",
      "package-lock.json",
    ];
    const names = revs.flatMap((rev) => [rev, ...files.map((f) => `${rev}:${f}`)]);
    for (const name of [...names, `${start}..HEAD`, `${tip}..HEAD`]) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), "x\n");
    }
    expect(all()).toEqual(before);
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
