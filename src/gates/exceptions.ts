// Approved exceptions (ADR 0010) as the gates see them: only the records in the tree of the merge
// base of HEAD and the default branch count. A record that the story's branch, index or work tree
// adds or changes is ignored with a note, so an agent on a story branch cannot approve its own
// exception. Anything that keeps the records from being read fails closed: the caller gets an
// error and grants nothing.
import { basename } from "node:path";
import {
  type ApprovedException,
  describeException,
  EXCEPTION_ID,
  parseException,
} from "../model/exception.js";
import { Git, GitError } from "./dod/oracle.js";

export type ExceptionLookup =
  | { ok: true; records: ApprovedException[]; notes: string[] }
  | { ok: false; message: string };

const DIR = ".sprint/exceptions";

/**
 * The default branch: origin/HEAD's target when it is under refs/remotes/origin/, else
 * origin/main, else main. A local main is not used while for-each-ref lists origin/main; if
 * that ref names a missing commit, the merge base fails, and so does the lookup. A dangling
 * symbolic origin/main or a ref file holding garbage is not listed, so main is used then: the
 * local-ref trust limit of the README.
 */
export function defaultBranch(git: Git): string | undefined {
  let head = "";
  try {
    head = git.run(["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]).trim();
  } catch {
    // Exit 1: origin/HEAD is missing or not a symbolic ref.
  }
  if (head.startsWith("refs/remotes/origin/")) return head;
  const refs = git
    .run(["for-each-ref", "--format=%(refname)", "refs/remotes/origin/main", "refs/heads/main"])
    .split("\n");
  return ["refs/remotes/origin/main", "refs/heads/main"].find((ref) => refs.includes(ref));
}

/** Reads the records that the gates honour, from the merge base with the default branch. */
export function readApprovedExceptions(
  root: string,
  states: readonly string[],
  deadlineMs?: number,
): ExceptionLookup {
  try {
    const [top = "", prefix = "", shallow] = new Git(root, deadlineMs)
      .run(["rev-parse", "--show-toplevel", "--show-prefix", "--is-shallow-repository"])
      .split("\n");
    if (shallow !== "false") throw new GitError("shallow repository (git fetch --unshallow)");
    const git = new Git(top, deadlineMs);
    const ref = defaultBranch(git);
    if (!ref) throw new GitError("no default branch (origin/HEAD, origin/main or main)");
    const name = ref.replace(/^refs\/(heads|remotes)\//, "");
    let base: string;
    try {
      base = git.run(["merge-base", "HEAD", ref]).trim();
    } catch {
      throw new GitError(`HEAD has no merge base with the default branch ${name}`);
    }
    const dir = `${prefix}${DIR}`;
    const spec = `:(top,literal)${dir}`;
    const where = `${name} at ${base.slice(0, 7)}`;
    const records: ApprovedException[] = [];
    // A record counts only when the default branch's tip holds the same blob as the merge base:
    // not one that only an older commit of its history held (a merged branch's intermediate
    // commit), nor one that the default branch changed or removed since (revoked).
    const tip = new Map(
      git.lines("ls-tree", "-z", ref, "--", `${dir}/`).map((e) => {
        const tab = e.indexOf("\t");
        return [e.slice(tab + 1), e.slice(0, tab).split(" ")[2]] as const;
      }),
    );
    const stale: string[] = [];
    for (const entry of git.lines("ls-tree", "-z", base, "--", `${dir}/`)) {
      const tab = entry.indexOf("\t");
      const [mode, type, blob = ""] = entry.slice(0, tab).split(" ");
      const path = entry.slice(tab + 1);
      const shown = path.slice(prefix.length);
      if (!path.endsWith(".md")) continue;
      if (type !== "blob" || !/^100(644|755)$/.test(mode ?? "")) {
        throw new GitError(`${shown} on ${where} is not a regular file`);
      }
      if (tip.get(path) !== blob) {
        stale.push(
          `ignored: ${shown} at the merge base (${where}) is not on the tip of ${name} as it is there; only records on the default branch count`,
        );
        continue;
      }
      const parsed = parseException(git.run(["cat-file", "blob", blob]), states);
      if (!parsed.ok) {
        const issues =
          typeof parsed.issues === "string"
            ? parsed.issues
            : parsed.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
        throw new GitError(`${shown} on ${where} is not a valid record: ${issues}`);
      }
      if (`${parsed.value.id}.md` !== basename(path) || !EXCEPTION_ID.test(parsed.value.id)) {
        throw new GitError(`${shown} on ${where}: id must match the file name`);
      }
      records.push(parsed.value);
    }
    // Records the branch adds, changes or deletes, staged or not, and untracked ones.
    const differ = new Set([
      ...git.lines("diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", base, "--", spec),
      ...git.lines("ls-files", "-z", "-o", "--", spec),
    ]);
    const notes = [...differ]
      .sort()
      .map(
        (path) =>
          `ignored: ${path.slice(prefix.length)} is not on the default branch (${where}) as it is here; only records merged there count`,
      );
    return { ok: true, records, notes: [...stale, ...notes] };
  } catch (err) {
    const message = err instanceof GitError ? err.message : (err as Error).message;
    return { ok: false, message };
  }
}

/** Lines that `spl move` shows for a passing gate too: records used and records ignored. */
export const isExceptionLine = (line: string) =>
  line.startsWith("ignored: ") || /approved exceptions cover|^ {2}X-\d{3,} \(/.test(line);

/** Lines for a lookup: its notes, or why it failed. */
export const lookupLines = (lookup: ExceptionLookup): string[] =>
  lookup.ok ? lookup.notes : [`approved exceptions not read: ${lookup.message}`];

/** The record that approves moving `story` from `from` to `to`, and lines to show. */
export function transitionException(
  root: string,
  states: readonly string[],
  story: string,
  from: string,
  to: string,
): { record?: ApprovedException; lines: string[] } {
  const lookup = readApprovedExceptions(root, states);
  const record = lookup.ok
    ? lookup.records.find(
        (x) =>
          x.rule === "status_transition" &&
          x.story === story &&
          x.case.from === from &&
          x.case.to === to,
      )
    : undefined;
  if (!record) return { lines: lookupLines(lookup) };
  return {
    record,
    lines: [...lookupLines(lookup), `by the approved exception ${describeException(record)}`],
  };
}
