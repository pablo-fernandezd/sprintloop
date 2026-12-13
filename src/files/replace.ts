import { randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  lstatSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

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

/**
 * Replaces `file` with `content` through a new file that this call creates exclusively under a
 * random name in the same folder, then renames it over `file`. `check` runs before the new
 * file is created and again just before the rename. The new file keeps the permission bits of
 * `file`'s mode (not setuid, setgid or sticky), and it
 * is removed if any step fails. No other name in the folder is opened.
 */
export function replaceFile(
  file: string,
  content: string,
  check: () => void,
  suffix: string,
): void {
  check();
  const mode = lstatSync(file).mode & 0o777;
  const temporary = `${file}.${randomUUID()}.${suffix}`;
  let created = false;
  try {
    const fd = openSync(temporary, "wx", 0o600);
    created = true;
    try {
      fchmodSync(fd, mode);
      writeFileSync(fd, content);
    } finally {
      closeSync(fd);
    }
    check();
    renameSync(temporary, file);
  } catch (err) {
    if (created) rmSync(temporary, { force: true });
    throw err;
  }
}
