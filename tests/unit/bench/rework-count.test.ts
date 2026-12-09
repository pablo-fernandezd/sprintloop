// Review rounds 1 to 3 of #150 (S-035): B1 (moves across files score 20 characters, `-C20`), N3 (paths
// git refuses in an index are refused, not dropped) and N4 (no temporary folder is left behind).
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { count } from "../../../src/bench/rework.js";
import type { Context } from "../../../src/bench/score.js";

const scratch = fs.mkdtempSync(join(tmpdir(), "s035-unit-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function env(): NodeJS.ProcessEnv {
  const keep = Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"));
  return {
    ...Object.fromEntries(keep),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "h",
    GIT_AUTHOR_EMAIL: "h@example.invalid",
    GIT_COMMITTER_NAME: "h",
    GIT_COMMITTER_EMAIL: "h@example.invalid",
  };
}

let n = 0;
/** A harness.git whose stories are commits on refs/bench/boundary/S-NNN, each a child of its start. */
function harness(stories: Record<string, string>[]) {
  const dir = join(scratch, `h${n++}`);
  const gitDir = join(dir, "harness.git");
  fs.mkdirSync(dir);
  const git = (args: string[], input?: string) => {
    const r = spawnSync("git", ["--git-dir", gitDir, ...args], {
      env: env(),
      encoding: "utf8",
      input,
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  spawnSync("git", ["init", "--bare", "-q", gitDir], { env: env() });
  /** A commit whose tree holds exactly `files`, each a path with no folder. */
  const commit = (files: Record<string, string>, parent?: string) => {
    const entries = Object.entries(files).map(
      ([path, text]) => `100644 blob ${git(["hash-object", "-w", "--stdin"], text)}\t${path}\n`,
    );
    const tree = git(["mktree"], entries.join(""));
    return git(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", "c"]);
  };
  let previous: Record<string, string> = { "base.js": "export const base = 1;\n" };
  const start = commit(previous);
  let head = start;
  stories.forEach((files, i) => {
    const s = commit(previous, head); // a start commit holds the previous boundary's files
    previous = files;
    const b = commit(files, s);
    git(["update-ref", `refs/bench/boundary/S-00${i + 1}`, b]);
    head = b;
  });
  const ctx = {
    dir,
    gitDir,
    bench: {
      stories: stories.map((_, i) => ({ id: `S-00${i + 1}`, visible: [], holdout: [] })),
      visible_folder: "given",
      holdout_folder: "hidden",
      pinned: { tests: ["test/**"], config: [] },
    },
    prepared: { start_commit: start, hashes: { deps: {} } },
  } as unknown as Context;
  return { ctx, commit, git, start };
}

describe("count", () => {
  it("keeps a line of 20 to 39 alphanumeric characters that moves to another file (B1)", () => {
    // `import { parse } from "./parser.js";` has 23 alphanumeric characters.
    const moved = 'import { parse } from "./parser.js";\n';
    const { ctx } = harness([
      {
        "base.js": "export const base = 1;\n",
        "a.js": `${moved}export const keep = "a line kept in a";\n`,
      },
      {
        "base.js": "export const base = 1;\n",
        "a.js": 'export const keep = "a line kept in a";\n',
        "b.js": moved,
      },
    ]);
    // S-001 added both lines of a.js; S-002 moved the import (unchanged) and added nothing.
    expect(count(ctx)).toEqual([
      { added: 2, reworked: 0 },
      { added: 0, reworked: 0 },
    ]);
  });

  it("counts files with accented and CJK names (round 2, B1)", () => {
    for (const name of ["café.js", "日本.js"]) {
      const one = "export const firstLine = 'the first line of this file';\n";
      const two = "export const secondLine = 'the second line of this file';\n";
      const { ctx } = harness([
        { "base.js": "export const base = 1;\n", [name]: one + two },
        { "base.js": "export const base = 1;\n", [name]: one },
      ]);
      // S-001 added two lines; S-002 deleted one of them and added nothing.
      expect(count(ctx), name).toEqual([
        { added: 2, reworked: 1 },
        { added: 0, reworked: 0 },
      ]);
    }
  });

  it("refuses a tree path that git will not put in an index (N3)", () => {
    const { ctx, git, start } = harness([]);
    const blob = git(["hash-object", "-w", "--stdin"], "export const planted = 1;\n");
    const inner = git(["mktree"], `100644 blob ${blob}\tconfig\n`);
    const tree = git(["mktree"], `040000 tree ${inner}\t.git\n`);
    const bad = git(["commit-tree", tree, "-p", start, "-m", "c"]);
    const ok = git(["commit-tree", tree, "-p", bad, "-m", "c"]);
    git(["update-ref", "refs/bench/boundary/S-001", ok]);
    const withStory = {
      ...ctx,
      bench: { ...ctx.bench, stories: [{ id: "S-001", visible: [], holdout: [] }] },
    } as Context;
    expect(() => count(withStory)).toThrow(/refuses the path \.git\/config/);
  });

  it("names a refused non-ASCII path correctly in its message (round 3, N2)", () => {
    const { ctx, git, start } = harness([]);
    const blob = git(["hash-object", "-w", "--stdin"], "export const planted = 1;\n");
    const inner = git(["mktree"], `100644 blob ${blob}\tconfig\n`);
    const dotGit = git(["mktree"], `040000 tree ${inner}\t.git\n`);
    const tree = git(["mktree"], `040000 tree ${dotGit}\tdossiér\n`);
    const bad = git(["commit-tree", tree, "-p", start, "-m", "c"]);
    git([
      "update-ref",
      "refs/bench/boundary/S-001",
      git(["commit-tree", tree, "-p", bad, "-m", "c"]),
    ]);
    const withStory = {
      ...ctx,
      bench: { ...ctx.bench, stories: [{ id: "S-001", visible: [], holdout: [] }] },
    } as Context;
    expect(() => count(withStory)).toThrow(/refuses the path dossiér\/\.git\/config$/);
  });

  it("leaves no temporary folder when git fails at the start (N4)", () => {
    const { ctx } = harness([]);
    const tmp = fs.mkdtempSync(join(scratch, "tmp-"));
    const before = process.env.TMPDIR;
    process.env.TMPDIR = tmp;
    try {
      fs.rmSync(ctx.gitDir, { recursive: true });
      fs.mkdirSync(ctx.gitDir);
      expect(() => count(ctx)).toThrow(/git cannot/);
      expect(fs.readdirSync(tmp)).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
    }
  });
});
