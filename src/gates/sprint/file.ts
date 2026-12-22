// S-044: finds and reads the sprint file that `spl check sprint` judges.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
} from "node:fs";
import { join } from "node:path";
import { CheckError } from "../../security/common.js";

const SPRINT_ARG = /^sprint-(\d+)$/;
const SPRINT_FILE = /^sprint-(\d+)\.md$/;
export const MAX_BYTES = 1024 * 1024;

export interface SprintFile {
  name: string;
  number: number;
}

/** The sprint files of a `.sprint/sprints/` folder, by number. */
export function sprintFiles(folder: string): SprintFile[] {
  return readdirSync(folder)
    .map((name) => ({ name, number: Number(SPRINT_FILE.exec(name)?.[1] ?? Number.NaN) }))
    .filter((f) => !Number.isNaN(f.number))
    .sort((a, b) => a.number - b.number || (a.name < b.name ? -1 : 1));
}

/** Reads one regular file with no other hard link, never through a link. */
function readRegular(path: string, name: string): string {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw new CheckError(`Cannot open ${name} (a link is refused).`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new CheckError(`${name} is not a regular file.`);
    if (st.nlink !== 1) throw new CheckError(`${name} has another hard link.`);
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let size = 0;
    for (let n = 1; n > 0 && size < buffer.length; size += n)
      n = readSync(fd, buffer, size, buffer.length - size, null);
    if (size > MAX_BYTES) throw new CheckError(`${name} is over 1 MB.`);
    return buffer.subarray(0, size).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** Reads the file of `sprint-N` (zero padding is ignored) under real, not linked, folders. */
export function readSprintFile(root: string, arg: string): SprintFile & { source: string } {
  const match = SPRINT_ARG.exec(arg);
  if (!match) throw new CheckError(`The sprint must look like sprint-7, not ${arg}.`);
  let folder = root;
  for (const part of [".sprint", "sprints"]) {
    folder = join(folder, part);
    if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory())
      throw new CheckError(`${folder} is not a real folder.`);
  }
  const [file, second] = sprintFiles(folder).filter((f) => f.number === Number(match[1]));
  if (!file) throw new CheckError(`There is no sprint file for ${arg} in .sprint/sprints/.`);
  if (second) throw new CheckError(`${file.name} and ${second.name} are both for ${arg}.`);
  return { ...file, source: readRegular(join(folder, file.name), file.name) };
}
