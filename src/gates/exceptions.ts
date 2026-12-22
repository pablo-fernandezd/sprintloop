// Approved exceptions (ADR 0010) as the gates see them: only the records in the tree of the merge
// base of HEAD and the default branch count. A record that the story's branch, index or work tree
// adds or changes is ignored with a note, so an agent on a story branch cannot approve its own
// exception. Anything that keeps the records from being read fails closed: the caller gets an
// error and grants nothing.
import { lstatSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  type ApprovedException,
  describeException,
  EXCEPTION_ID,
  parseException,
} from "../model/exception.js";
import { blobs, Git, GitError, workTree } from "./dod/oracle.js";

export type ExceptionLookup =
  | { ok: true; records: ApprovedException[]; notes: string[] }
  | { ok: false; message: string };

const DIR = ".sprint/exceptions";
const REMOTE_MAIN = "refs/remotes/origin/main";
const REMOTE_HEAD = "refs/remotes/origin/HEAD";

/**
 * The default branch: origin/HEAD's target when it is under refs/remotes/origin/, else
 * origin/main, else main. An origin/main that exists and that git cannot read (a symbolic ref to a
 * missing ref, a file that holds no object id) throws: a local main never stands in for it. One
 * that names a missing commit fails at the merge base.
 */
export function defaultBranch(git: Git): string | undefined {
  const unreadable = () =>
    new GitError(`origin/main (${REMOTE_MAIN}) is a ref that cannot be read`);
  // Before git opens it: reading a FIFO there would never end.
  const place = refPlace(git, REMOTE_MAIN);
  if (place === "special") throw unreadable();
  if (refPlace(git, REMOTE_HEAD) === "special") {
    throw new GitError(`origin/HEAD (${REMOTE_HEAD}) is a ref that cannot be read`);
  }
  const refs = git
    .run(["for-each-ref", "--format=%(refname)", REMOTE_MAIN, "refs/heads/main"])
    .split("\n");
  if (!refs.includes(REMOTE_MAIN) && (place === "file" || isSymbolic(git, REMOTE_MAIN))) {
    throw unreadable();
  }
  let head = "";
  try {
    head = git.run(["symbolic-ref", "-q", REMOTE_HEAD]).trim();
  } catch {
    // Exit 1: origin/HEAD is missing or not a symbolic ref.
  }
  if (head.startsWith("refs/remotes/origin/")) return head;
  return [REMOTE_MAIN, "refs/heads/main"].find((ref) => refs.includes(ref));
}

/** What is in the place of the ref's file: nothing, a file or link, or neither (a FIFO, say). */
function refPlace(git: Git, ref: string): "none" | "file" | "special" {
  const file = resolve(git.top, git.run(["rev-parse", "--git-path", ref]).replace(/\n$/, ""));
  try {
    const at = lstatSync(file);
    if (at.isDirectory()) return "none"; // what git leaves of a deleted ref
    if (at.isFile()) return "file";
    if (!at.isSymbolicLink()) return "special";
  } catch (err) {
    if (["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) return "none";
    throw err;
  }
  try {
    const to = statSync(file);
    return to.isFile() || to.isDirectory() ? "file" : "special";
  } catch {
    return "file"; // a link that leads nowhere
  }
}

/** Whether `ref` is a symbolic ref, wherever git stores it. */
function isSymbolic(git: Git, ref: string): boolean {
  try {
    git.run(["symbolic-ref", "-q", ref]);
    return true;
  } catch (err) {
    if (err instanceof GitError && err.status !== undefined) return false;
    throw err;
  }
}

/** Control and format characters, and the line and paragraph separators. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const unicode = (text: string) =>
  text
    .split("")
    .map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .join("");
/** A path as a JSON string with only visible characters. */
const quoted = (path: string) => JSON.stringify(path).replace(HIDDEN, unicode);
/** A path for an error: as it is, or quoted when it holds a character that does not show. */
const named = (path: string) => (path.search(HIDDEN) < 0 ? path : quoted(path));

/**
 * Paths under `dir` whose index entry or work tree file is unlike `base`, and untracked ones. The
 * files are hashed here: `git diff` would run the clean filters of the checkout's configuration.
 */
function differing(git: Git, base: string, dir: string): string[] {
  const specs = ["--", `:(top,literal)${dir}`];
  const tree = blobs(git.lines("ls-tree", "-r", "-z", base, "--", `${dir}/`), false);
  const index = blobs(git.lines("ls-files", "-s", "-z", ...specs), true);
  const files = workTree(git, specs.slice(1), tree, true);
  // Files that a sparse checkout leaves out: `S`, for skip-worktree.
  const tags = git.lines("ls-files", "-t", "-z", ...specs);
  const sparse = new Set(tags.filter((t) => t.startsWith("S ")).map((t) => t.slice(2)));
  const paths = [...tree.keys(), ...index.keys()].filter((path) => {
    const entry = tree.get(path);
    // git's output replaces bytes that are not UTF-8, so such a file is not found by its name.
    const absent = sparse.has(path) || path.includes("\ufffd");
    const file = files.get(path) ?? (absent ? entry : undefined);
    return index.get(path) !== entry || file !== entry;
  });
  return [...new Set([...paths, ...git.lines("ls-files", "-z", "-o", ...specs)])].sort();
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
      const shown = named(path.slice(prefix.length));
      if (!path.endsWith(".md")) continue;
      if (type !== "blob" || !/^100(644|755)$/.test(mode ?? "")) {
        throw new GitError(`${shown} on ${where} is not a regular file`);
      }
      if (tip.get(path) !== blob) {
        stale.push(
          `ignored: ${quoted(path.slice(prefix.length))} at the merge base (${where}) is not on the tip of ${name} as it is there; only records on the default branch count`,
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
    const notes = differing(git, base, dir).map(
      (path) =>
        `ignored: ${quoted(path.slice(prefix.length))} is not on the default branch (${where}) as it is here; only records merged there count`,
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
