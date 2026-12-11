// The Stop hook's check of every locked file (S-053): files under the oracle's protected paths
// that the branch changed and that are not the stories in progress's own, compared with the merge
// base with the default branch for HEAD, the index and the work tree. The stories' own files are
// the Definition of Done's oracle check. CI's `spl check pr` stays the check that holds.
import { parse } from "yaml";
import { readProtectedPaths } from "../../hooks/protect-oracle/policy.js";
import { lockedChanges as localChanges } from "../../hooks/protect-oracle/state.js";
import { loadWorkflow } from "../../workflow/workflow.js";
import { defaultBranch, lookupLines, readApprovedExceptions } from "../exceptions.js";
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
      return { ok: true, lines: [`locked files of other stories not checked: ${why}`] };
    }
    const name = ref.replace(/^refs\/(heads|remotes)\//, "");
    let base: string;
    try {
      base = git.run(["merge-base", "HEAD", ref]).trim();
    } catch {
      throw new GitError(`HEAD has no merge base with the default branch ${name}`);
    }
    // The work tree's protected paths and the merge base's: the branch cannot unprotect one.
    const file = `${prefix}.sprint/workflow.yaml`;
    const atBase = git.lines("ls-tree", "-z", "--name-only", base, "--", file).length
      ? Object(Object(parse(git.run(["show", `${base}:${file}`]))).oracle).protected_paths
      : [];
    if (!Array.isArray(atBase) || !atBase.every((p) => typeof p === "string")) {
      throw new GitError(`${name} at ${base.slice(0, 7)}: oracle.protected_paths is not a list`);
    }
    const patterns = [...new Set([...readProtectedPaths(root), ...atBase])];
    const folders = oracleFolders(patterns, prefix);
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
      const lookup = readApprovedExceptions(
        root,
        loadWorkflow(root).states.map((s) => s.id),
      );
      notes = lookupLines(lookup);
      const approvals = (lookup.ok ? lookup.records : []).flatMap((x) =>
        x.rule === "oracle_lock" && skip.has(x.story)
          ? [{ id: x.id, commit: x.case.commit, files: x.case.files }]
          : [],
      );
      if (approvals.length > 0) changes = find({ skip, approvals }).filter((c) => theirs(c.path));
    }
    const where = `${name} at ${base.slice(0, 7)}`;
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
