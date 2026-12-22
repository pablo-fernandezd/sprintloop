// AC1: locked oracle files that a pull request changes, judged per story with the S-009 check.
import {
  type Approvals,
  type Git,
  type OracleChange,
  oracleChanges,
  oracleFolders,
  regularFile,
} from "../dod/oracle.js";

const OWNER = /^(S-\d{3,})(?:\.[^/]*$|\/)/;

/** The story that owns `path` (from the git top) under one of `folders`, if any. */
export function ownerOf(path: string, folders: string[]): string | undefined {
  const folder = folders.find((f) => path.startsWith(`${f}/`));
  return folder === undefined ? undefined : OWNER.exec(path.slice(folder.length + 1))?.[1];
}

const NO_COMMIT_ID = ["--no-commit-id", "--no-renames", "--ignore-submodules=none"];

export interface LockedOptions {
  /** For the Stop hook (S-053): stories whose own files are left out, and approved changes. */
  skip?: ReadonlySet<string>;
  approvals?: Approvals;
  /**
   * For `spl check pr` (S-068): commits of the base branch that can be newer than `base`, each
   * with its merge bases with HEAD.
   */
  newer?: { rev: string; merged: string[] }[];
}

/** Whether a commit reachable from `rev` touches one of the story's own files under `folders`. */
function hasHistory(git: Git, rev: string, folders: string[], id: string): boolean {
  const own = folders.flatMap((f) => [`${f}/${id}.*`, `${f}/${id}/**`, `${f}/${id}`]);
  const specs = own.map((p) => `:(top,glob)${p}`);
  return git.run(["rev-list", "--full-history", "-1", rev, "--", ...specs]).trim() !== "";
}

/** ":old new oldblob newblob status\0path\0" entries: the path and its "mode blob" after. */
export function rawEntries(fields: string[]): { path: string; after: string | undefined }[] {
  const out: { path: string; after: string | undefined }[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, mode = "", , blob = "", status] = (fields[i] ?? "").split(" ");
    out.push({ path: fields[i + 1] ?? "", after: status === "D" ? undefined : `${mode} ${blob}` });
  }
  return out;
}

/** Path → "mode blob" of the files under `folders` in `rev`. */
function treeOf(git: Git, rev: string, folders: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of git.lines("ls-tree", "-r", "-z", rev, "--", ...folders)) {
    const tab = entry.indexOf("\t");
    const [mode, , blob] = entry.slice(0, tab).split(" ");
    map.set(entry.slice(tab + 1), `${mode} ${blob}`);
  }
  return map;
}

/**
 * Changes to files under the protected paths in the commits between `base` and HEAD (merges
 * against each parent), and in the end state. A file named for a story goes through that story's
 * oracle check from `base`, so its spec commit and valid strengthen commits pass; a file that
 * belongs to no story is locked as is. A symlink or gitlink there is always a change (S-021).
 * With `newer`, a story whose files have history at one of those commits, and none in what HEAD
 * has of the base branch, was locked there after the pull request branched: each of its files that
 * the pull request touches is a change (S-068 AC2).
 */
export function lockedChanges(
  git: Git,
  root: string,
  prefix: string,
  patterns: string[],
  base: string,
  options: LockedOptions = {},
): OracleChange[] {
  const { skip = new Set<string>(), approvals = [], newer = [] } = options;
  const folders = oracleFolders(patterns, prefix);
  const specs = folders.map((f) => `:(top)${f}`);
  const headChanged = git.lines(
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    "--ignore-submodules=none",
    base,
    "HEAD",
    "--",
    ...specs,
  );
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
  const entries = rawEntries(log).filter((e) => inScope(e.path));
  for (const e of entries) {
    if (e.after !== undefined && !regularFile(e.after))
      notRegular("a commit of the pull request")(e.path);
  }
  // A file that belongs to no story is changed when a commit of the pull request (a merge against
  // each parent) leaves it unlike the base, or HEAD differs from the base. Merging main is not.
  const atBase = treeOf(git, base, folders);
  const atHead = treeOf(git, "HEAD", folders);
  // An approved change (ADR 0010) to a file of no story: what its single-parent commit, one of
  // the pull request's, wrote there is allowed too.
  const allowed = new Map<string, Set<string | undefined>>();
  const inPr = approvals.length
    ? new Set(git.run(["rev-list", "--full-history", `${base}..HEAD`, "--"]).split("\n"))
    : new Set<string>();
  for (const x of approvals.filter((a) => inPr.has(a.commit))) {
    const files = new Set(x.files.map((f) => `${prefix}${f}`));
    // One commit's diff-tree is empty for a merge: only a single-parent commit can approve.
    const raw = rawEntries(git.lines("diff-tree", "-r", "-z", ...NO_COMMIT_ID, x.commit, "--"));
    // A deletion (`after` undefined) or a regular file; never a symlink or gitlink.
    for (const e of raw.filter((e) => files.has(e.path))) {
      if (e.after === undefined || regularFile(e.after))
        allowed.set(e.path, (allowed.get(e.path) ?? new Set()).add(e.after));
    }
  }
  const stories = new Map<string, Set<string>>();
  const noStory = (path: string) =>
    changes.push({ path: display(path), where: "a file that belongs to no story" });
  for (const { path, after } of [...entries, ...headChanged.map((path) => ({ path, after: "" }))]) {
    if (!folders.some((f) => path.startsWith(`${f}/`))) continue;
    const id = ownerOf(path, folders);
    const state = after === "" ? atHead.get(path) : after;
    if (id) stories.set(id, (stories.get(id) ?? new Set()).add(path));
    // HEAD's own diff with the base is a change whatever the decoded keys say, as without options.
    else if ((after === "" || state !== atBase.get(path)) && !allowed.get(path)?.has(state))
      noStory(path);
  }
  // What HEAD already has of the base branch: a story in one of these is judged as usual.
  const bases = [base, ...newer.flatMap((c) => c.merged)];
  for (const id of [...stories.keys()].filter((s) => !skip.has(s)).sort()) {
    const known = (rev: string) => hasHistory(git, rev, folders, id);
    if (newer.some((c) => known(c.rev)) && !bases.some(known)) {
      const where = `${id} was locked on the base branch after the pull request branched: merge the base branch into it first`;
      // First, so that this is the reason kept for the path.
      changes.unshift(...[...(stories.get(id) ?? [])].map((p) => ({ path: display(p), where })));
      continue;
    }
    const deadline = git.deadlineMs === undefined ? {} : { deadlineMs: git.deadlineMs };
    // From a merge base that knows the story, so that its spec commit there counts.
    const from = bases.find(known) ?? base;
    const report = oracleChanges(root, id, patterns, {
      base: from,
      approved: approvals,
      ...deadline,
    });
    if (report.kind === "error") throw new Error(`${id}: ${report.message}`);
    if (report.kind === "changed") changes.push(...report.changes);
  }
  const first = [...new Map(changes.reverse().map((c) => [c.path, c])).values()];
  return first.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * The locked files that the merge changes on the base branch's current commit `tip` (S-087): each
 * one, unless the story's spec commit or a valid strengthen commit in HEAD accounts for what the
 * merge leaves there. `changed`: each path with its "mode blob" after the merge, undefined for a
 * deleted file.
 */
export function lockedByMerge(
  git: Git,
  root: string,
  prefix: string,
  patterns: string[],
  tip: string,
  changed: { path: string; after: string | undefined }[],
): OracleChange[] {
  const folders = oracleFolders(patterns, prefix);
  const isLocked = (path: string) => folders.some((f) => path.startsWith(`${f}/`));
  // A file in the place of a protected folder, or of one above it, moves the oracle elsewhere.
  const isFolder = (path: string) => folders.some((f) => `${f}/`.startsWith(`${path}/`));
  const paths = changed.filter((e) => isLocked(e.path) || (e.after && isFolder(e.path)));
  if (paths.length === 0) return [];
  const atHead = treeOf(git, "HEAD", folders);
  const byStory = new Map<string, Set<string>>();
  /** The paths, from the project root, that the story's oracle check finds changed since `tip`. */
  const refused = (id: string): Set<string> => {
    const report = oracleChanges(root, id, patterns, { base: tip });
    if (report.kind === "error") throw new Error(`${id}: ${report.message}`);
    return new Set(report.kind === "changed" ? report.changes.map((c) => c.path) : []);
  };
  const changes: OracleChange[] = [];
  for (const { path: full, after } of paths) {
    const path = full.startsWith(prefix) ? full.slice(prefix.length) : full;
    const id = ownerOf(full, folders);
    if (id !== undefined && regularFile(after) && after === atHead.get(full)) {
      const found = byStory.get(id) ?? refused(id);
      byStory.set(id, found);
      if (!found.has(path)) continue;
    }
    changes.push({ path, where: "changed by the merge" });
  }
  return changes;
}
