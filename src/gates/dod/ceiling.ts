// Where git may look for the repository of a project (S-070): from the project's folder up to the
// first folder that neither the current user nor root owns, and not in that folder.
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";

/** Git's message when it finds no repository. */
export const NO_REPOSITORY = "fatal: not a git repository (or any of the parent directories): .git";

/** Whether `path` leads to neither a file nor a folder; false when it cannot be looked at. */
const isSpecial = (path: string): boolean => {
  try {
    const at = statSync(path);
    return !at.isFile() && !at.isDirectory();
  } catch {
    return false;
  }
};

/** Whether git takes the file at `path` for a repository's HEAD: a ref's name or an object id. */
const isHead = (path: string): boolean => {
  if (lstatSync(path).isSymbolicLink()) return readlinkSync(path).startsWith("refs/");
  const fd = openSync(path, "r");
  try {
    const start = Buffer.alloc(255);
    readSync(fd, start);
    return /^(?:ref:[ \t\r\n]*refs\/|[0-9a-f]{40})/i.test(start.toString("latin1"));
  } finally {
    closeSync(fd);
  }
};

/**
 * Whether git finds a repository at `dir`: a `.git` file, or a folder with what one holds. Throws
 * when git would open a special file there (a FIFO, say), since it could wait for ever.
 */
const holdsRepository = (dir: string): boolean => {
  const git = join(dir, ".git");
  if (statSync(git, { throwIfNoEntry: false })?.isDirectory() !== true) return existsSync(git);
  for (const file of ["HEAD", "packed-refs"].map((name) => join(git, name))) {
    if (isSpecial(file)) throw new Error(`${file} is not a regular file`);
  }
  try {
    return ["objects", "refs"].every((d) => existsSync(join(git, d))) && isHead(join(git, "HEAD"));
  } catch {
    return false; // missing, or not readable for git either
  }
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
  const own = uid !== undefined && ownerOf(at) === uid;
  let found = holdsRepository(at);
  for (let up = dirname(at); up !== at; up = dirname(at)) {
    at = up;
    if (!own) {
      if (found) return undefined;
      found = holdsRepository(at);
      continue;
    }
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
