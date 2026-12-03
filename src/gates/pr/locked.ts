// AC1: locked oracle files that a pull request changes, judged per story with the S-009 check.
import { type Git, type OracleChange, oracleChanges, oracleFolders } from "../dod/oracle.js";

const OWNER = /^(S-\d{3,})(?:\.[^/]*$|\/)/;

/**
 * Changes to files under the protected paths in the commits between `base` and HEAD, and in the
 * end state. A file named for a story goes through that story's oracle check from `base`, so its
 * spec commit and valid strengthen commits pass; a file that belongs to no story is locked as is.
 */
export function lockedChanges(
  git: Git,
  root: string,
  prefix: string,
  patterns: string[],
  base: string,
): OracleChange[] {
  const folders = oracleFolders(patterns, prefix);
  const specs = folders.map((f) => `:(top)${f}`);
  const touched = new Set([
    ...git.lines(
      "log",
      "--full-history",
      "--format=",
      "--name-only",
      "-z",
      "--no-renames",
      `${base}..HEAD`,
      "--",
      ...specs,
    ),
    ...git.lines("diff", "--name-only", "-z", "--no-renames", base, "HEAD", "--", ...specs),
  ]);
  const display = (path: string) => (path.startsWith(prefix) ? path.slice(prefix.length) : path);
  const changes: OracleChange[] = [];
  const stories = new Set<string>();
  for (const path of touched) {
    const folder = folders.find((f) => path.startsWith(`${f}/`));
    if (!folder) continue;
    const id = OWNER.exec(path.slice(folder.length + 1))?.[1];
    if (id) stories.add(id);
    else changes.push({ path: display(path), where: "a file that belongs to no story" });
  }
  for (const id of [...stories].sort()) {
    const report = oracleChanges(root, id, patterns, { base });
    if (report.kind === "error") throw new Error(`${id}: ${report.message}`);
    if (report.kind === "changed") changes.push(...report.changes);
  }
  return changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
