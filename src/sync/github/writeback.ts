import { readFileSync, renameSync, writeFileSync } from "node:fs";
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
  const eol = /\r\n/.test(text) ? "\r\n" : "\n";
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

/** Writes the issue number into `file`, through a temporary file and a rename. */
export function writeIssueNumber(file: string, issue: number): void {
  const updated = addIssueNumber(readFileSync(file, "utf8"), issue);
  const temporary = `${file}.spl-sync`;
  writeFileSync(temporary, updated);
  renameSync(temporary, file);
}
