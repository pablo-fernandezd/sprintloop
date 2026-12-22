// S-087, S-090: what merging a pull request changes on the base branch: by git's default merge and,
// for each merge base, by the merge from that base alone in which git looks for no renames. Git
// makes them without a work tree, in a temporary bare repository that only reads the clone's
// objects: nothing is written to the clone, and no setting or attribute of the clone, the user or
// the pull request applies (a `merge` attribute, a merge driver, `merge.renames`).
import { mkdtempSync, realpathSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Git, GitError } from "../dod/oracle.js";
import { rawEntries } from "./locked.js";

/** A path that a merge changes, with its "mode blob" after it (undefined: deleted). */
export type MergeChange = { path: string; after: string | undefined };

export interface Merges {
  /** The trees of the merges, equal ones once, each with what differs there from the base branch. */
  results: { tree: string; changed: MergeChange[] }[];
  /** For each merge at which git failed for another reason than a conflict: which one, and why. */
  failed: string[];
  /** The environment in which git also finds the merges' objects. */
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

const CONFLICT =
  "git finds a conflict or cannot read an object; merge the base branch into this one first";

/** The tree of the merge of `head` into `tip`; undefined for a conflict. Throws any other reason. */
function mergeTree(git: Git, options: string[], tip: string, head: string): string | undefined {
  try {
    const args = ["merge-tree", "--write-tree", "--no-messages", ...options, tip, head];
    const tree = TREE.exec(git.run(args))?.[1];
    if (tree !== undefined) return tree;
  } catch (err) {
    // Git exits with 1 also for a commit that it cannot find, and then prints no tree. For a commit
    // whose own tree it cannot read it can print one, as for a conflict, next to an error.
    const conflict = err instanceof GitError && err.status === 1 && TREE.test(err.stdout);
    if (conflict && !/ failed: (?:error|fatal): /.test(err.message)) return undefined;
    throw err;
  }
  throw new Error("unexpected git merge-tree output");
}

/**
 * The merges of `head` into the base branch's current commit `tip`; `bases` are the merge bases of
 * the two. `made` takes the temporary folder, to be removed after the last read of the results.
 * Without any result it throws the reason why git's default merge has none.
 */
export function mergeResults(
  git: Git,
  tip: string,
  head: string,
  bases: string[],
  made: string[],
): Merges {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-merge-")));
  made.push(dir);
  const [format = "", ...rest] = git
    .run(["rev-parse", "--show-object-format", "--path-format=absolute", "--git-path", "objects"])
    .split("\n");
  const own = (renames: boolean) =>
    new Git(dir, undefined, {
      ...{ GIT_DIR: dir, GIT_COMMON_DIR: undefined, GIT_WORK_TREE: undefined },
      GIT_OBJECT_DIRECTORY: undefined,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: folders(rest.slice(0, -1).join("\n")),
      ...{ GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_PARAMETERS: undefined },
      ...{ GIT_ATTR_NOSYSTEM: "1", GIT_ATTR_SOURCE: undefined },
      // Git reads this many of the settings below, in place of any in the user's environment.
      GIT_CONFIG_COUNT: renames ? "1" : "3",
      ...{ GIT_CONFIG_KEY_0: "core.attributesFile", GIT_CONFIG_VALUE_0: devNull },
      ...{ GIT_CONFIG_KEY_1: "merge.directoryRenames", GIT_CONFIG_VALUE_1: "false" },
      // `merge-tree` reads this one from git 2.50 on. An older git still follows renamed files.
      ...{ GIT_CONFIG_KEY_2: "merge.renames", GIT_CONFIG_VALUE_2: "false" },
    });
  const [byDefault, plain] = [own(true), own(false)];
  byDefault.run(["init", "--quiet", "--bare", "--template=", `--object-format=${format}`]);
  const vars = { GIT_ALTERNATE_OBJECT_DIRECTORIES: folders(join(dir, "objects")) };
  const reader = new Git(git.top, undefined, vars);
  const diff = ["diff", "--raw", "-z", "--no-abbrev", "--no-renames", "--ignore-submodules=none"];
  const results = new Map<string, MergeChange[]>();
  const failed: string[] = [];
  let why: string | undefined;
  for (const base of [undefined, ...bases]) {
    const which = base === undefined ? "git's default merge" : `the merge from ${base.slice(0, 7)}`;
    try {
      const from = base === undefined ? [] : [`--merge-base=${base}`];
      const tree = mergeTree(base === undefined ? byDefault : plain, from, tip, head);
      if (tree === undefined) why ??= CONFLICT;
      else if (!results.has(tree)) {
        results.set(tree, rawEntries(reader.lines(...diff, tip, tree, "--")));
      }
    } catch (err) {
      const { message } = err as Error;
      why ??= message;
      failed.push(`${which} was not made, and no gate judges it: ${message}`);
    }
  }
  if (results.size === 0) throw new Error(why);
  return { results: [...results].map(([tree, changed]) => ({ tree, changed })), failed, vars };
}
