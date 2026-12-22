import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { checkProjectFile, replaceFile } from "../../files/replace.js";
import { locateFrontMatter } from "../../model/frontmatter.js";

export { checkProjectFile };

/**
 * Returns `text` with `issue: <number>` added as the last line of its front matter. Every other
 * byte is kept; the result is parsed again and must differ from the input in `issue` alone.
 */
export function addIssueNumber(text: string, issue: number): string {
  const range = locateFrontMatter(text);
  if (!range) throw new Error("missing YAML front matter");
  const block = text.slice(range.start, range.end);
  // Without the library's own warnings, which quote the file raw on stderr (S-069).
  const before = parse(block, { logLevel: "error" }) as unknown;
  if (typeof before !== "object" || before === null || Array.isArray(before)) {
    throw new Error("front matter is not a mapping");
  }
  if ("issue" in before) throw new Error("front matter already has an issue field");
  const eol = /\r\n/.test(text.slice(0, range.end)) ? "\r\n" : "\n";
  const updated = `${block}${eol}issue: ${issue}`;
  let after: unknown;
  try {
    after = parse(updated, { logLevel: "error" });
  } catch {
    after = undefined;
  }
  if (!isDeepStrictEqual(after, { ...before, issue })) {
    throw new Error("cannot add the issue number safely; add it by hand");
  }
  return text.slice(0, range.start) + updated + text.slice(range.end);
}

/** Writes the issue number into `file`, through a new temporary file and a rename. */
export function writeIssueNumber(file: string, root: string, issue: number): void {
  checkProjectFile(file, root);
  const updated = addIssueNumber(readFileSync(file, "utf8"), issue);
  replaceFile(file, root, updated, () => checkProjectFile(file, root), "spl-sync");
}
