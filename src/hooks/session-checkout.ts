// Whose Definition of Done commands the Stop hook runs (S-091): those of a project at or above the
// folder where the session started, in the same checkout or another one of its repository, or in a
// checkout that the person names in `SPRINTLOOP_CHECKOUTS`. Who owns a checkout says nothing about
// who wrote its commands, and what its own files say about it is never enough.
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Git, GitError } from "../gates/dod/oracle.js";
import { canonical, sprintRoots } from "./protect-oracle/policy.js";

/** Whether `inner` is `outer` or below it. */
const holds = (outer: string, inner: string) => !/^\.\.(\/|$)/.test(relative(outer, inner));

/** The first folder at or above `dir` with a `.git` of any kind; one that cannot be read counts. */
function checkoutOf(dir: string): string | undefined {
  try {
    if (lstatSync(join(dir, ".git"), { throwIfNoEntry: false }) !== undefined) return dir;
  } catch {
    return dir;
  }
  return dirname(dir) === dir ? undefined : checkoutOf(dirname(dir));
}

/** The longest git file that is read: the longest path, and git's word before it. */
const GIT_FILE_MAX = 4_200;

/** The text of a git file, without its line end; undefined when there is none to read. */
function textOf(file: string): string | undefined {
  try {
    const at = statSync(file);
    if (!at.isFile() || at.size > GIT_FILE_MAX) return undefined;
    return readFileSync(file, "utf8").replace(/[\r\n]+$/, "") || undefined;
  } catch {
    return undefined;
  }
}

/** The git folder that `<top>/.git` is, or that the file there names. */
function gitFolder(top: string): string | undefined {
  const git = join(top, ".git");
  const text = textOf(git);
  const named = text === undefined ? git : /^gitdir: (.+)$/s.exec(text)?.[1];
  return named === undefined ? undefined : canonical(resolve(top, named));
}

/**
 * Whether the checkout at `top` is of the repository of the one at `own`, by the word of `own`'s
 * git folder: `top` holds the repository itself, or an entry of its `worktrees/` names `top`. The
 * `.git` file at `top` only says which `entry` to read.
 */
function sameRepository(own: string, top: string, entry: string): boolean {
  const folder = gitFolder(own);
  if (folder === undefined) return false;
  const shared = textOf(join(folder, "commondir"));
  const common = shared === undefined ? folder : canonical(resolve(folder, shared));
  const git = join(top, ".git");
  if (entry === common) return git === common;
  if (dirname(entry) !== join(common, "worktrees")) return false;
  const back = textOf(join(entry, "gitdir"));
  return back !== undefined && canonical(resolve(entry, back)) === git;
}

/** The variables that would make git read another repository or index than the folder's own. */
const NO_OTHER_REPOSITORY = {
  GIT_DIR: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
};

/** Why the project at `root` is not of the checkout at `top`: git does not track its workflow. */
function untracked(top: string, root: string, deadlineMs?: number): string | undefined {
  const file = join(relative(top, root), ".sprint", "workflow.yaml");
  try {
    const git = new Git(top, deadlineMs, NO_OTHER_REPOSITORY);
    git.run(["--literal-pathspecs", "ls-files", "--error-unmatch", "--", file]);
    return undefined;
  } catch (err) {
    if (!(err instanceof GitError && err.status === 1)) return (err as Error).message;
    return "git does not track its .sprint/workflow.yaml in the checkout that it lies in";
  }
}

/** The folders of `SPRINTLOOP_CHECKOUTS`, separated as in PATH; only absolute ones count. */
const namedFolders = (env: NodeJS.ProcessEnv) =>
  (env.SPRINTLOOP_CHECKOUTS ?? "")
    .split(delimiter)
    .filter((dir) => isAbsolute(dir))
    .map((dir) => canonical(dir));

/**
 * Where the session started: `$CLAUDE_PROJECT_DIR`. When it is not set, or empty, the working
 * directory stands for it, and a relative one is read from there, as in the launcher.
 */
export const startFolder = (env: NodeJS.ProcessEnv = process.env) =>
  resolve(env.CLAUDE_PROJECT_DIR || process.cwd());

/** The start folder, and its project's when that folder's path is a link, links followed. */
const startFolders = (env: NodeJS.ProcessEnv) => {
  const start = startFolder(env);
  return [start, ...sprintRoots(start).slice(0, 1)].map((dir) => canonical(dir));
};

/** The start folder, or the nearest one above it when it is gone: no stop there is refused here. */
export function wayBack(env: NodeJS.ProcessEnv = process.env): string {
  let dir = startFolder(env);
  while (!existsSync(dir)) dir = dirname(dir);
  return dir;
}

/** A folder where the Stop hook runs no command: the top of a checkout, or a project's own. */
export interface Elsewhere {
  folder: string;
  reason: string;
}

const NOT_OURS =
  "it is not known as the checkout where this session started, nor as another one of its repository";

/**
 * Where the project at `root` (a canonical path) is when the Stop hook must not run its commands;
 * undefined when it may. A project below the top of a checkout must be tracked there: a folder that
 * only lies in it, such as an unpacked archive or a dependency, is not of its repository. Throws
 * when `deadlineMs` passes.
 */
export function elsewhere(
  root: string,
  deadlineMs?: number,
  env: NodeJS.ProcessEnv = process.env,
): Elsewhere | undefined {
  const [named, started] = [namedFolders(env), startFolders(env)];
  if (named.some((dir) => holds(dir, root)) || started.some((dir) => holds(root, dir))) {
    return undefined;
  }
  const top = checkoutOf(root);
  if (top === undefined) return { folder: root, reason: NOT_OURS };
  const entry = gitFolder(top);
  const own = [...started.map(checkoutOf), ...named].filter((dir) => dir !== undefined);
  const ours = own.some((dir) => {
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
      throw new Error("the Stop hook ran out of time");
    }
    return dir === top || (entry !== undefined && sameRepository(dir, top, entry));
  });
  if (!ours) return { folder: top, reason: NOT_OURS };
  const reason = top === root ? undefined : untracked(top, root, deadlineMs);
  return reason === undefined ? undefined : { folder: root, reason };
}
