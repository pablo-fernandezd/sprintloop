import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Refuses a file that is not a regular file inside the project's real `.sprint/` directory:
 * a symlinked file, a symlinked `.sprint/` or a symlinked folder under it.
 */
export function checkProjectFile(file: string, root: string): void {
  const sprint = join(realpathSync(root), ".sprint");
  const ok =
    lstatSync(file, { throwIfNoEntry: false })?.isFile() &&
    realpathSync(join(root, ".sprint")) === sprint &&
    realpathSync(file).startsWith(`${sprint}${sep}`);
  if (!ok) throw new Error(`refusing ${file}: not a regular file in ${sprint} (no symlinks)`);
}

/**
 * Refuses a file under `root` when it, or any folder between `root` and it, is a link, when it
 * is not a regular file, or when it has more than one hard link. `root` itself may be a link.
 */
export function checkNoLinks(file: string, root: string): void {
  const path = relative(root, file);
  const parts = path.split(sep);
  if (path === "" || isAbsolute(path) || parts[0] === "..") {
    throw new Error(`refusing ${file}: not inside ${root}`);
  }
  let current = root;
  for (const [i, part] of parts.entries()) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    const last = i === parts.length - 1;
    if (!stat || stat.isSymbolicLink() || (last ? !stat.isFile() : !stat.isDirectory())) {
      const what = last ? "a regular file" : "a folder";
      throw new Error(`refusing ${file}: ${current} is not ${what} (links are refused)`);
    }
    if (last && stat.nlink > 1) {
      throw new Error(`refusing ${file}: it has ${stat.nlink} hard links (links are refused)`);
    }
  }
}

/** A folder this process has open, so that it is the same folder whatever its path leads to. */
interface HeldFolder {
  path: string;
  dev: bigint;
  ino: bigint;
  /** Not set where the folder cannot be opened: no read permission, or Windows. */
  fd: number | undefined;
}

function holdFolder(path: string): HeldFolder {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
  } catch {
    // The working folder may be searchable and not readable; its path still leads to it.
  }
  const { dev, ino } =
    fd === undefined ? statSync(path, { bigint: true }) : fstatSync(fd, { bigint: true });
  return { path: resolve(path), dev, ino, fd };
}

function leadsTo(path: string, folder: HeldFolder): boolean {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat?.dev === folder.dev && stat.ino === folder.ino;
}

const notThatFolder = (path: string) => `${path} is no longer the folder that was checked`;

/**
 * Makes `folder` the working folder, through its descriptor where the system has
 * `/proc/self/fd`, else by its path, and throws if that leads to another folder.
 */
function enterFolder(folder: HeldFolder): void {
  const held = `/proc/self/fd/${folder.fd}`;
  const pinned = folder.fd !== undefined && leadsTo(held, folder);
  process.chdir(pinned ? held : folder.path);
  if (!leadsTo(".", folder)) throw new Error(notThatFolder(folder.path));
}

/**
 * Runs `step`, then `after` whether `step` failed or not. When both fail, the error thrown tells
 * the one of `step` first and the one of `after` on the next line.
 */
function runThen(step: () => void, after: () => void): void {
  try {
    step();
  } catch (err) {
    try {
      after();
    } catch (later) {
      throw new Error(`${(err as Error).message}\n${(later as Error).message}`, { cause: err });
    }
    throw err;
  }
  after();
}

/** Flushes a folder whose file was just replaced; some file systems cannot, and that is fine. */
function flushFolder(folder: HeldFolder, file: string): void {
  if (folder.fd === undefined) return;
  try {
    fsyncSync(folder.fd);
  } catch (err) {
    const { code, message } = err as NodeJS.ErrnoException;
    if (code === "EINVAL" || code === "ENOTSUP") return;
    throw new Error(`${file} was replaced, but its folder was not flushed to disk: ${message}`);
  }
}

/**
 * Replaces `file` with `content` through a new file that this call creates exclusively under a
 * random name in the same folder, flushes to disk and renames over `file`; then it flushes the
 * folder. `check` runs before the new file is created and again just before the rename, in the
 * caller's working folder. The new file keeps the permission bits of `file`'s mode (not setuid,
 * setgid or sticky), and it is removed if any step up to the rename fails. No other name in the
 * folder is opened.
 *
 * The process works inside the folder that was checked while it creates, renames and removes the
 * file, by bare names, so a folder that is replaced meanwhile does not send them elsewhere. The
 * working folder belongs to the whole process: nothing else may run during the call, and it is
 * the caller's again when the call returns.
 */
export function replaceFile(
  file: string,
  content: string,
  check: () => void,
  suffix: string,
): void {
  const path = dirname(file);
  const name = basename(file);
  const temporary = `${name}.${randomUUID()}.${suffix}`;
  const held: HeldFolder[] = [];
  const hold = (folder: string) => {
    held.push(holdFolder(folder));
    return held.at(-1) as HeldFolder;
  };
  let home: HeldFolder | undefined;
  try {
    home = hold(".");
  } catch {
    // A working folder that cannot be searched: only absolute paths work, from any folder.
  }
  const goHome = () => {
    if (home) enterFolder(home);
  };
  try {
    const folder = hold(path);
    const checkFolder = () => {
      check();
      if (!leadsTo(path, folder)) throw new Error(`refusing ${file}: ${notThatFolder(path)}`);
    };
    checkFolder();
    let created = false;
    const replace = () => {
      enterFolder(folder);
      const mode = lstatSync(name).mode & 0o777;
      const fd = openSync(temporary, "wx", 0o600);
      created = true;
      runThen(
        () => {
          fchmodSync(fd, mode);
          writeFileSync(fd, content);
          fsyncSync(fd);
        },
        () => closeSync(fd),
      );
      goHome();
      checkFolder();
      enterFolder(folder);
      renameSync(temporary, name);
      created = false;
    };
    const removeNew = () => {
      if (!created) return;
      try {
        enterFolder(folder);
        rmSync(temporary, { force: true });
      } catch (err) {
        throw new Error(`could not remove ${join(path, temporary)}: ${(err as Error).message}`);
      }
    };
    runThen(() => runThen(replace, removeNew), goHome);
    flushFolder(folder, file);
  } finally {
    for (const { fd } of held) if (fd !== undefined) closeSync(fd);
  }
}
