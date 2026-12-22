// S-087: what merging a pull request changes on the base branch. Git makes the merge without a work
// tree, in a temporary bare repository that only reads the clone's objects: nothing is written to
// the clone, and no setting or attribute of the clone, the user or the pull request applies (a
// `merge` attribute, a merge driver, `merge.renames`), so the merge is the one of git's defaults.
import { mkdtempSync, realpathSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Git, GitError } from "../dod/oracle.js";
import { rawEntries } from "./locked.js";

export interface MergeResult {
  /** The base branch's current commit, and the tree of the merge. */
  tip: string;
  tree: string;
  /** Each path that differs from `tip`, with its "mode blob" after the merge (undefined: deleted). */
  changed: { path: string; after: string | undefined }[];
  /** The environment in which git also finds the merge's objects. */
  vars: NodeJS.ProcessEnv;
}

/** A list of object folders as git reads it: each one quoted, since a name can hold a `:`. */
const folders = (...paths: string[]) =>
  [
    ...paths.map((p) => `"${p.replace(/["\\]/g, "\\$&").replaceAll("\n", "\\n")}"`),
    process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES,
  ]
    .filter(Boolean)
    .join(delimiter);

/** The first line of `merge-tree`, for a merge and for a conflict: the id of a tree. */
const TREE = /^([0-9a-f]{40}|[0-9a-f]{64})\n/;

/** The tree of the merge of `head` into `tip`, made in the empty folder `dir`. Throws the reason. */
function mergeTree(git: Git, dir: string, tip: string, head: string): string {
  const [format = "", ...rest] = git
    .run(["rev-parse", "--show-object-format", "--path-format=absolute", "--git-path", "objects"])
    .split("\n");
  const own = new Git(dir, undefined, {
    ...{ GIT_DIR: dir, GIT_COMMON_DIR: undefined, GIT_WORK_TREE: undefined },
    GIT_OBJECT_DIRECTORY: undefined,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: folders(rest.slice(0, -1).join("\n")),
    ...{ GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_PARAMETERS: undefined },
    ...{ GIT_ATTR_NOSYSTEM: "1", GIT_ATTR_SOURCE: undefined },
    // In place of any that the user's environment holds.
    ...{ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.attributesFile" },
    GIT_CONFIG_VALUE_0: devNull,
  });
  own.run(["init", "--quiet", "--bare", "--template=", `--object-format=${format}`]);
  try {
    const out = own.run(["merge-tree", "--write-tree", "--no-messages", tip, head]);
    const tree = TREE.exec(out)?.[1];
    if (tree !== undefined) return tree;
  } catch (err) {
    // Git exits with 1 also for a commit that it cannot find, and then prints no tree. For a commit
    // whose own tree is missing it can print one, as for a conflict.
    if (!(err instanceof GitError && err.status === 1 && TREE.test(err.stdout))) throw err;
    const why = "git finds a conflict or cannot read an object";
    throw new Error(`${why}; merge the base branch into this one first`);
  }
  throw new Error("unexpected git merge-tree output");
}

/**
 * The merge of `head` into the base branch's current commit `tip`. `made` takes the temporary
 * folder, to be removed after the last read of the result. Throws the reason when there is none.
 */
export function mergeResult(git: Git, tip: string, head: string, made: string[]): MergeResult {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-merge-")));
  made.push(dir);
  const tree = mergeTree(git, dir, tip, head);
  const vars = { GIT_ALTERNATE_OBJECT_DIRECTORIES: folders(join(dir, "objects")) };
  const args = ["diff", "--raw", "-z", "--no-abbrev", "--no-renames", "--ignore-submodules=none"];
  const raw = new Git(git.top, undefined, vars).lines(...args, tip, tree, "--");
  return { tip, tree, vars, changed: rawEntries(raw) };
}
