// Where git may look for the repository of a project (S-070): from the project's folder up to the
// first folder that neither the current user nor root owns, and not in that folder.
import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/** Git's message when it finds no repository. */
export const NO_REPOSITORY = "fatal: not a git repository (or any of the parent directories): .git";

/** Whether git finds a repository at `dir`: a `.git` file, or a folder with what one holds. */
const holdsRepository = (dir: string): boolean => {
  const git = join(dir, ".git");
  if (statSync(git, { throwIfNoEntry: false })?.isDirectory() !== true) return existsSync(git);
  return ["HEAD", "objects", "refs"].every((name) => existsSync(join(git, name)));
};

const ownerOf = (dir: string): number | undefined => {
  try {
    return statSync(dir).uid;
  } catch {
    return undefined; // a folder that cannot be read counts as another user's
  }
};

/**
 * The nearest folder above `dir` that neither the current user nor root owns, for
 * `GIT_CEILING_DIRECTORIES`; undefined without one, or when `dir` itself is not the user's. That
 * variable cannot hold a path with a `:`: below such a folder, this throws unless a folder that
 * git may look in holds a repository.
 */
export function gitCeiling(dir: string, uid = process.getuid?.()): string | undefined {
  let at = realpathSync(dir);
  if (uid === undefined || ownerOf(at) !== uid) return undefined;
  let found = holdsRepository(at);
  for (let up = dirname(at); up !== at; up = dirname(at)) {
    at = up;
    const owner = ownerOf(at);
    if (owner !== uid && owner !== 0) {
      if (at.includes(":") && !found) {
        throw new Error(NO_REPOSITORY);
      }
      return at;
    }
    found ||= holdsRepository(at);
  }
  return undefined;
}
