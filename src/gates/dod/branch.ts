// The Stop hook's check of every locked file (S-053): files under the oracle's protected paths
// that the branch changed and that are not the stories in progress's own, compared with the merge
// base with the default branch for HEAD, the index and the work tree. The stories' own files are
// the Definition of Done's oracle check. CI's `spl check pr` stays the check that holds.
import { parse } from "yaml";
import { readProtectedPaths } from "../../hooks/protect-oracle/policy.js";
import { lockedChanges as localChanges } from "../../hooks/protect-oracle/state.js";
import { loadWorkflow } from "../../workflow/workflow.js";
import {
  defaultBranch,
  type ExceptionLookup,
  lookupLines,
  readApprovedExceptions,
} from "../exceptions.js";
import { type LockedOptions, lockedChanges, ownerOf } from "../pr/locked.js";
import { Git, GitError, type OracleChange, oracleFolders } from "./oracle.js";

/** Lines for the hook: `ok` false blocks the stop. Every error is a failure (fail closed). */
export function branchLockedCheck(
  root: string,
  stories: string[],
  deadlineMs?: number,
): { ok: boolean; lines: string[] } {
  const own = stories.join(", ");
  try {
    const [top = "", prefix = ""] = new Git(root, deadlineMs)
      .run(["rev-parse", "--show-toplevel", "--show-prefix"])
      .split("\n");
    const git = new Git(top, deadlineMs);
    const ref = defaultBranch(git);
    if (ref === undefined) {
      const why = "no default branch (origin/HEAD, origin/main or main)";
      const ci = "CI's `spl check pr` still checks every protected path";
      return { ok: true, lines: [`locked files of other stories not checked: ${why}; ${ci}`] };
    }
    const name = ref.replace(/^refs\/(heads|remotes)\//, "");
    let base: string;
    try {
      base = git.run(["merge-base", "HEAD", ref]).trim();
    } catch {
      throw new GitError(`HEAD has no merge base with the default branch ${name}`);
    }
    // The work tree's protected paths and the merge base's: the branch cannot unprotect one.
    const patterns = [...new Set([...readProtectedPaths(root), ...patternsAt(git, prefix, base)])];
    let folders = oracleFolders(patterns, prefix);
    // A merge base that is HEAD (the stories worked on the default branch, or that branch moved
    // onto HEAD) compares from before the oldest spec commit of the stories instead, with that
    // commit's protected paths too, and no approved exception counts. A spec commit already on
    // the default branch below its tip does not move the base: files the default branch added
    // after it are not the branch's changes (S-053's locked AC1 cases).
    const moved = base === git.run(["rev-parse", "HEAD"]).trim();
    if (moved) {
      // Every version of workflow.yaml in HEAD's history: the story's commits cannot narrow the
      // paths that pick its spec commit.
      const file = `${prefix}.sprint/workflow.yaml`;
      for (const rev of git.lines("log", "-z", "--format=%H", "HEAD", "--", file)) {
        const old = (() => {
          try {
            return patternsAt(git, prefix, rev);
          } catch {
            return []; // a version without a readable list adds none
          }
        })();
        patterns.push(...old.filter((p) => !patterns.includes(p)));
      }
      folders = oracleFolders(patterns, prefix);
      const specs = stories.map((id) => specCommit(git, folders, id));
      const root = specs.find((c) => c.parent === undefined);
      if (root) throw new GitError(`the spec commit ${root.hash} has no parent`);
      base = specs.map((c) => c.parent as string).reduce((a, b) => mergeBase(git, a, b));
      patterns.push(...patternsAt(git, prefix, base).filter((p) => !patterns.includes(p)));
      folders = oracleFolders(patterns, prefix);
    }
    const skip = new Set(stories);
    const theirs = (path: string) => !skip.has(ownerOf(`${prefix}${path}`, folders) ?? "");
    const find = (options: LockedOptions): OracleChange[] => [
      ...lockedChanges(git, root, prefix, patterns, base, options),
      ...localChanges(root, patterns).map((c) => ({
        path: c.path,
        where: c.kind === "staged" ? "index" : `work tree: ${c.kind}`,
      })),
    ];
    let changes = find({ skip }).filter((c) => theirs(c.path));
    let notes: string[] = [];
    if (changes.length > 0) {
      // Only changes read the approved exceptions (ADR 0010) of the stories in progress.
      const states = loadWorkflow(root).states.map((s) => s.id);
      const lookup: ExceptionLookup = moved
        ? { ok: false, message: "the merge base with the default branch is HEAD, so none counts" }
        : readApprovedExceptions(root, states, deadlineMs);
      notes = lookupLines(lookup);
      const approvals = (lookup.ok ? lookup.records : []).flatMap((x) =>
        x.rule === "oracle_lock" && skip.has(x.story)
          ? [{ id: x.id, commit: x.case.commit, files: x.case.files }]
          : [],
      );
      if (approvals.length > 0) changes = find({ skip, approvals }).filter((c) => theirs(c.path));
    }
    const where = moved
      ? `${base.slice(0, 7)}, the parent of the oldest spec commit (the merge base with ${name} is HEAD)`
      : `${name} at ${base.slice(0, 7)}`;
    if (changes.length === 0) {
      return { ok: true, lines: [`no locked file of another story changed since ${where}`] };
    }
    return {
      ok: false,
      lines: [
        `✗ locked files that are not ${own}'s changed since ${where}:`,
        ...changes.map((c) => `    ${JSON.stringify(c.path)} (${c.where})`),
        ...notes.map((n) => `    ${n}`),
        "Never edit locked tests back; if a commit changed them, stop and tell a person.",
      ],
    };
  } catch (err) {
    return {
      ok: false,
      lines: [`✗ the check of other stories' locked files failed: ${(err as Error).message}`],
    };
  }
}

/** The oldest single-parent or root commit that touches the story's locked files. */
function specCommit(git: Git, folders: string[], id: string) {
  const specs = folders.flatMap((f) => [`${f}/${id}.*`, `${f}/${id}/**`, `${f}/${id}`]);
  const log = ["log", "--full-history", "--date-order", "--reverse", "-z", "--format=%H %P"];
  for (const entry of git.lines(...log, "HEAD", "--", ...specs.map((p) => `:(top,glob)${p}`))) {
    const [hash = "", ...parents] = entry.trim().split(" ").filter(Boolean);
    if (parents.length < 2) return { hash, parent: parents[0] };
  }
  throw new GitError(`no commit touches the locked files of ${id}: no spec commit to compare from`);
}

function mergeBase(git: Git, a: string, b: string): string {
  return git.run(["merge-base", a, b]).trim();
}

/** `oracle.protected_paths` of `.sprint/workflow.yaml` at `rev`, or none without the file. */
function patternsAt(git: Git, prefix: string, rev: string): string[] {
  const file = `${prefix}.sprint/workflow.yaml`;
  if (git.lines("ls-tree", "-z", "--name-only", rev, "--", file).length === 0) return [];
  const paths = Object(Object(parse(git.run(["show", `${rev}:${file}`]))).oracle).protected_paths;
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string")) {
    throw new GitError(`${rev.slice(0, 7)}: oracle.protected_paths is not a list`);
  }
  return paths;
}
