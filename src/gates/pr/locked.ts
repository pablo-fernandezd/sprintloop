// AC1: locked oracle files that a pull request changes, judged per story with the S-009 check.
import {
  type Git,
  type OracleChange,
  oracleChanges,
  oracleFolders,
  regularFile,
} from "../dod/oracle.js";

const OWNER = /^(S-\d{3,})(?:\.[^/]*$|\/)/;

/** ":old new oldblob newblob status\0path\0" entries whose new side is not a regular file. */
function irregular(fields: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, mode = "", , blob = "", status] = (fields[i] ?? "").split(" ");
    if (status !== "D" && !regularFile(`${mode} ${blob}`)) out.push(fields[i + 1] ?? "");
  }
  return out;
}

/**
 * Changes to files under the protected paths in the commits between `base` and HEAD (merges
 * against each parent), and in the end state. A file named for a story goes through that story's
 * oracle check from `base`, so its spec commit and valid strengthen commits pass; a file that
 * belongs to no story is locked as is. A symlink or gitlink there is always a change (S-021).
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
      "--ignore-submodules=none",
      "--diff-merges=separate",
      "--format=",
      "--name-only",
      "-z",
      "--no-renames",
      `${base}..HEAD`,
      "--",
      ...specs,
    ),
    ...git.lines(
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      "--ignore-submodules=none",
      base,
      "HEAD",
      "--",
      ...specs,
    ),
  ]);
  const display = (path: string) => (path.startsWith(prefix) ? path.slice(prefix.length) : path);
  const changes: OracleChange[] = [];
  const notRegular = (where: string) => (path: string) =>
    changes.push({ path: display(path), where: `${where}: not a regular file` });
  // With -t, ls-tree also lists the folders above each protected one; each of those must be a
  // folder too, or absent, since a symlink there moves the whole oracle elsewhere.
  const trees = new Set<string>();
  for (const entry of git.lines("ls-tree", "-r", "-t", "-z", "HEAD", "--", ...folders)) {
    const tab = entry.indexOf("\t");
    const [mode, , blob] = entry.slice(0, tab).split(" ");
    if (mode === "040000") trees.add(entry.slice(tab + 1));
    else if (!regularFile(`${mode} ${blob}`)) notRegular("HEAD")(entry.slice(tab + 1));
  }
  const above = new Set<string>();
  for (const folder of folders) {
    const parts = folder.split("/").slice(0, -1);
    const chain = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
    for (const p of chain) above.add(p);
    const gap = chain.find((p) => !trees.has(p));
    if (gap && git.lines("ls-tree", "-z", "HEAD", "--", `:(top,literal)${gap}`).length > 0) {
      notRegular("HEAD")(gap);
    }
  }
  const raw = ["--format=", "--raw", "-z", "--no-abbrev", "--no-renames", "--diff-merges=separate"];
  const roots = new Set(folders.map((f) => `:(top,literal)${f.split("/")[0]}`));
  const watched = [...specs, ...roots];
  const log = git.lines(
    "log",
    "--full-history",
    "--ignore-submodules=none",
    ...raw,
    `${base}..HEAD`,
    "--",
    ...watched,
  );
  const inScope = (path: string) =>
    above.has(path) || folders.some((f) => path === f || path.startsWith(`${f}/`));
  irregular(log).filter(inScope).forEach(notRegular("a commit of the pull request"));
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
  const first = [...new Map(changes.reverse().map((c) => [c.path, c])).values()];
  return first.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
