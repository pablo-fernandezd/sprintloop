import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { locateFrontMatter } from "../../model/frontmatter.js";

/**
 * Returns `text` with `issue: <number>` added as the last line of its front matter. Every other
 * byte is kept; the result is parsed again and must differ from the input in `issue` alone.
 */
export function addIssueNumber(text: string, issue: number): string {
  const range = locateFrontMatter(text);
  if (!range) throw new Error("missing YAML front matter");
  const block = text.slice(range.start, range.end);
  const before = parse(block) as unknown;
  if (typeof before !== "object" || before === null || Array.isArray(before)) {
    throw new Error("front matter is not a mapping");
  }
  if ("issue" in before) throw new Error("front matter already has an issue field");
  const eol = /\r\n/.test(text.slice(0, range.end)) ? "\r\n" : "\n";
  const updated = `${block}${eol}issue: ${issue}`;
  let after: unknown;
  try {
    after = parse(updated);
  } catch {
    after = undefined;
  }
  if (!isDeepStrictEqual(after, { ...before, issue })) {
    throw new Error("cannot add the issue number safely; add it by hand");
  }
  return text.slice(0, range.start) + updated + text.slice(range.end);
}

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

/** Writes the issue number into `file`, through a new temporary file and a rename. */
export function writeIssueNumber(file: string, root: string, issue: number): void {
  checkProjectFile(file, root);
  const updated = addIssueNumber(readFileSync(file, "utf8"), issue);
  const temporary = `${file}.${randomUUID()}.spl-sync`;
  try {
    writeFileSync(temporary, updated, { flag: "wx" });
    checkProjectFile(file, root);
    renameSync(temporary, file);
  } catch (err) {
    rmSync(temporary, { force: true });
    throw err;
  }
}
