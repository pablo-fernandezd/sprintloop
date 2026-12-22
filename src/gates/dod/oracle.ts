// Which of a story's oracle files changed since its spec commit, read from git.
//
// The spec commit is the oldest commit (parents first, then by commit date) that touches the
// story's oracle files; a shallow clone fails, since it may lack that commit. Its content is the
// baseline. A later commit with the exact strengthen subject of ADR 0008 that only adds new
// `-strict` files or files in a new fixture folder, and touches nothing else, adds those files to
// the baseline. Every other commit that leaves one of the story's oracle files unlike the
// baseline is a change, even if a later commit reverts it. Then HEAD, the index and the work tree
// must all match the baseline. Errors fail closed: the caller gets a report, never an exception.
//
// With a `base` (the merge base of a pull request, S-010), only the pull request's commits count,
// the baseline is the base's content when the spec commit is already in the base, and only HEAD
// is compared at the end.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, readlinkSync } from "node:fs";
import { devNull } from "node:os";
import { delimiter, join } from "node:path";
import { findProgram } from "../../bench/container.js";
import { gitCeiling, NO_REPOSITORY } from "./ceiling.js";

export interface OracleChange {
  /** Path relative to the project root. */
  path: string;
  /** Where the change is: a commit (`abc1234 subject`), `HEAD`, `index` or `work tree`. */
  where: string;
}

/** An oracle change that an approved exception covers: the record's id, the commit and the file. */
export interface ApprovedChange {
  id: string;
  commit: string;
  path: string;
}

export type OracleReport =
  | { kind: "unchanged"; spec: string; strengthenedBy: string[]; approved: ApprovedChange[] }
  | { kind: "changed"; spec: string; changes: OracleChange[] }
  | { kind: "error"; message: string };

export const strengthenSubject = (storyId: string) =>
  `test(${storyId}): strengthen the oracle with reviewer-written acceptance tests`;

export class GitError extends Error {
  /** `status` is git's exit code, when git ran and ended by itself; `stdout`, what it printed. */
  constructor(
    message: string,
    readonly status?: number,
    readonly stdout = "",
  ) {
    super(message);
  }
}

/** Approved oracle changes of one story: a commit (full SHA) and files from the project root. */
export type Approvals = { id: string; commit: string; files: string[] }[];

/**
 * The folders of `oracle.protected_paths`: each pattern must be a folder followed by `/**`, at
 * most 4,096 characters, checked in linear time (a backtracking regex here was a ReDoS).
 */
export function oracleFolders(patterns: string[], prefix = ""): string[] {
  return patterns.map((pattern) => {
    const trimmed = pattern.trim();
    const folder = trimmed.slice(trimmed.startsWith("./") && trimmed.length > 5 ? 2 : 0, -3);
    const ok =
      pattern.length <= 4096 &&
      trimmed.endsWith("/**") &&
      folder !== "" &&
      !/[*?[\]{}]/.test(folder) &&
      !folder.endsWith("/") &&
      folder.lastIndexOf("/") !== 0;
    if (!ok) {
      const shown = JSON.stringify(pattern.length > 80 ? `${pattern.slice(0, 80)}…` : pattern);
      throw new GitError(`cannot scope oracle path ${shown} to a story (expected folder/**)`);
    }
    return `${prefix}${folder}`;
  });
}

/** Whether a "mode blob" entry is a regular file; a symlink or gitlink under the oracle is not. */
export const regularFile = (entry: string | undefined) => /^100(644|755) /.test(entry ?? "");

/**
 * Scopes `oracle.protected_paths` to one story: the story owns `<folder>/S-NNN.*` and
 * `<folder>/S-NNN/**`.
 */
function storyScope(git: Git, prefix: string, patterns: string[], id: string) {
  const folders = oracleFolders(patterns, prefix);
  const strict = new RegExp(`^${escapeRe(id)}\\.[^/]+-strict(?:-\\d+)?\\.test\\.ts$`);
  const fileOf = (path: string) => {
    for (const folder of folders) {
      if (!path.startsWith(`${folder}/`)) continue;
      const rest = path.slice(folder.length + 1);
      if (rest.startsWith(`${id}.`) && !rest.includes("/")) return { folder, rest };
      if (rest.startsWith(`${id}/`) || rest === id) return { folder, rest };
    }
    return undefined;
  };
  return {
    /** For ls-tree, which takes no glob pathspecs. */
    folders,
    /** For log and ls-files. */
    pathspecs: folders.flatMap((f) => [
      `:(top,glob)${f}/${id}.*`,
      `:(top,glob)${f}/${id}/**`,
      `:(top,glob)${f}/${id}`,
    ]),
    owns: (path: string) => fileOf(path) !== undefined,
    /**
     * Whether a strengthen commit may add the file: a new `-strict` test, or a file in a fixture
     * folder that neither its parent nor the locked baseline has.
     */
    addable: (path: string, parent: string, locked: Map<string, string>) => {
      const file = fileOf(path);
      if (!file || locked.has(path)) return false;
      const parts = file.rest.split("/");
      if (parts.length === 1) return strict.test(file.rest);
      if (parts.length < 3) return false;
      const folder = `${file.folder}/${parts[0]}/${parts[1]}`;
      if ([...locked.keys()].some((p) => p.startsWith(`${folder}/`))) return false;
      return git.lines("ls-tree", "-z", "--name-only", parent, "--", folder).length === 0;
    },
  };
}

/** A `.gitmodules` with `ignore = all` must not hide gitlinks from a diff (S-021). */
const NO_IGNORE = ["--no-renames", "--ignore-submodules=none"];
const DIFF_TREE = ["diff-tree", "-r", "-z", "-m", ...NO_IGNORE, "--root", "--no-commit-id"];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * On every git call (S-070): no program that the checkout's configuration names runs, nothing is
 * written to the index, and history is read from the commits themselves: no replace refs, no
 * commit graph.
 */
const GLOBAL_OPTIONS = [
  ...["--no-replace-objects", "--no-optional-locks"],
  ...["core.quotePath=false", "core.fsmonitor=false", "core.untrackedCache=false"].flatMap((c) => [
    "-c",
    c,
  ]),
  ...["-c", `core.hooksPath=${devNull}`, "-c", "log.showSignature=false"],
  ...["-c", "core.commitGraph=false", "-c", "advice.graftFileDeprecated=false"],
];

/** The only transport git may use: a name that no configuration can hold. */
const NO_TRANSPORT = `none-${randomBytes(16).toString("hex")}`;

/** An empty variable, for the settings that `noFilters` empties. */
const EMPTY = "SPL_EMPTY";

/** What git says when it lacks an object, which it is not allowed to fetch. */
const MISSING_OBJECT =
  /transport '.*' not allowed|lazy fetching disabled|promisor remote|unable to read|could not (?:read|parse|get object info)|bad (?:file|object)|missing (?:blob|tree|commit)|not a tree object/i;

/** The line of git's output that says why it failed: its first error, else its first line. */
function reason(stderr: string): string {
  const lines = stderr.split("\n");
  const line = lines.find((l) => /^(?:fatal|error): /.test(l)) ?? lines[0] ?? "";
  // The same message wherever git stops looking: a mount point, `/` or the ceiling.
  const same = line.replace(/^fatal: not a git repository \(or any .*$/, NO_REPOSITORY);
  if (!lines.some((l) => MISSING_OBJECT.test(l))) return same;
  return `${same} (if an object is missing: git fetch --refetch --no-filter)`;
}

export class Git {
  private ceiling?: { dir: string | undefined };

  /**
   * `deadlineMs` (ms since the epoch): no git call starts after it, and each ends by it. `vars` are
   * set last in each call's environment, and one that is undefined is unset there (S-087).
   */
  constructor(
    readonly top: string,
    readonly deadlineMs?: number,
    readonly vars: NodeJS.ProcessEnv = {},
  ) {}

  /** The user's own environment, without grafts, fetches and folders git must not look in. */
  private env(): NodeJS.ProcessEnv {
    this.ceiling ??= { dir: gitCeiling(this.top) };
    const { dir } = this.ceiling;
    const own = process.env.GIT_CEILING_DIRECTORIES;
    return {
      ...process.env,
      GIT_GRAFT_FILE: devNull,
      // `git config` alone reads it: with it, git would list other settings than it uses.
      GIT_CONFIG: undefined,
      // A missing object is an error: fetching it would start the transport the config names.
      GIT_NO_LAZY_FETCH: "1",
      GIT_ALLOW_PROTOCOL: NO_TRANSPORT,
      [EMPTY]: "",
      ...(dir && { GIT_CEILING_DIRECTORIES: own ? `${dir}${delimiter}${own}` : dir }),
      ...this.vars,
    };
  }

  /** `latin1` is one character per byte, for names and values that need not be UTF-8 (S-065). */
  run(args: string[], input = "", encoding: "utf8" | "latin1" = "utf8"): string {
    const left = this.deadlineMs === undefined ? undefined : this.deadlineMs - Date.now();
    const name = args.find((a) => !a.startsWith("-"));
    if (left !== undefined && left <= 0) throw new GitError(`git ${name}: the time ran out`);
    try {
      const program = findProgram("git");
      if (program === undefined) throw new Error("git is not in an absolute PATH entry");
      return execFileSync(program, [...GLOBAL_OPTIONS, ...args], {
        cwd: this.top,
        env: this.env(),
        input: Buffer.from(input, encoding),
        encoding,
        maxBuffer: 512 * 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
        ...(left === undefined ? {} : { timeout: left, killSignal: "SIGKILL" as const }),
      });
    } catch (err) {
      const stderr = String((err as { stderr?: unknown }).stderr ?? "").trim();
      const detail = reason(stderr) || (err as Error).message.split("\n")[0];
      const status = (err as { status?: unknown }).status;
      const code = typeof status === "number" ? status : undefined;
      const stdout = String((err as { stdout?: unknown }).stdout ?? "");
      throw new GitError(`git ${name} failed: ${detail}`, code, stdout);
    }
  }

  /** Output split on NUL, empty entries dropped. */
  lines(...args: string[]): string[] {
    return this.run(args)
      .split("\0")
      .filter((s) => s !== "");
  }
}

/** Path → "mode blob", from `ls-tree -r -z` or `ls-files -s -z` output. */
export function blobs(entries: string[], stageColumn: boolean): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of entries) {
    const tab = entry.indexOf("\t");
    const fields = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    // ls-files -s: "mode blob stage"; ls-tree: "mode type blob". A conflict never matches.
    const blob = stageColumn ? (fields[2] === "0" ? fields[1] : "conflict") : fields[2];
    map.set(path, map.has(path) ? "conflict" : `${fields[0]} ${blob}`);
  }
  return map;
}

interface RawChange {
  status: string;
  /** "mode blob" after the commit. */
  blob: string;
  path: string;
}

/** `diff-tree -r -z --raw` output: ":old new oldblob newblob status\0path\0". */
function rawChanges(fields: string[]): RawChange[] {
  const out: RawChange[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const meta = (fields[i] ?? "").split(" ");
    out.push({ status: meta[4] ?? "?", blob: `${meta[1]} ${meta[3]}`, path: fields[i + 1] ?? "" });
  }
  return out;
}

/**
 * Compares the story's oracle files with its spec commit, allowing valid strengthen commits.
 * `protectedPaths` are the `oracle.protected_paths` patterns of workflow.yaml.
 */
export function oracleChanges(
  root: string,
  storyId: string,
  protectedPaths: string[],
  options: { base?: string; deadlineMs?: number; approved?: Approvals } = {},
): OracleReport {
  try {
    const approved = options.approved ?? [];
    return compare(root, storyId, protectedPaths, options.base, options.deadlineMs, approved);
  } catch (err) {
    if (err instanceof GitError) return { kind: "error", message: err.message };
    return { kind: "error", message: `oracle check failed: ${(err as Error).message}` };
  }
}

function compare(
  root: string,
  id: string,
  protectedPaths: string[],
  base: string | undefined,
  deadlineMs: number | undefined,
  approvals: Approvals,
): OracleReport {
  if (protectedPaths.length === 0) throw new GitError("oracle.protected_paths is empty");
  const [top = "", prefix = "", shallow] = new Git(root, deadlineMs)
    .run(["rev-parse", "--show-toplevel", "--show-prefix", "--is-shallow-repository"])
    .split("\n");
  if (shallow !== "false") {
    throw new GitError(
      "shallow repository: the spec commit may be missing (git fetch --unshallow)",
    );
  }
  const git = new Git(top, deadlineMs);
  const scope = storyScope(git, prefix, protectedPaths, id);
  const display = (path: string) => (path.startsWith(prefix) ? path.slice(prefix.length) : path);
  // Commit and path (from the git top) → the id of the record that approves that change.
  const approvedBy = new Map(
    approvals.flatMap((x) => x.files.map((f) => [`${x.commit}\0${prefix}${f}`, x.id] as const)),
  );
  const approved: ApprovedChange[] = [];

  // Merges are walked too (S-021): each is diffed against every parent below.
  const log = ["log", "--full-history", "--ignore-submodules=none", "--date-order", "--reverse"];
  const history = (rev: string) =>
    git
      // NUL ends each record and the first \x1f ends the hashes: a subject cannot forge either.
      .run([...log, "-z", "--format=%H %P%x1f%s", rev, "--", ...scope.pathspecs])
      .split("\0")
      .filter((s) => s !== "")
      .map((s) => {
        const cut = s.indexOf("\x1f");
        const [hash = "", ...parents] = s.slice(0, cut).split(" ");
        if (cut < 0 || !/^[0-9a-f]{40,64}$/.test(hash))
          throw new GitError("unexpected git log output");
        return { hash, parents: parents.filter(Boolean), subject: s.slice(cut + 1) };
      });
  const commits = history("HEAD");
  const strengthen = strengthenSubject(id);
  // With a base whose history already touches the story's files, the spec commit is in the base,
  // and the baseline is the base's content: a commit merged in from elsewhere, however old its
  // date, cannot stand in for it. A merge commit is never the spec commit.
  const fromBase = base === undefined ? [] : history(base);
  const inBase = fromBase.length > 0;
  const spec = (inBase ? fromBase : commits).find((c) => c.parents.length < 2);
  if (!spec) throw new GitError(`no commit touches the oracle files of ${id}: no spec commit`);

  const tree = (rev: string) => {
    const all = blobs(git.lines("ls-tree", "-r", "-z", rev, "--", ...scope.folders), false);
    return new Map([...all].filter(([path]) => scope.owns(path)));
  };
  const baseline = tree(inBase ? (base as string) : spec.hash);
  const inPr =
    base === undefined
      ? undefined
      : new Set(git.run(["rev-list", "--full-history", `${base}..HEAD`, "--"]).split("\n"));
  const changes = new Map<string, string>();
  const note = (path: string, where: string) => {
    if (!changes.has(path)) changes.set(path, where);
  };
  const strengthenedBy: string[] = [];
  // Every commit that is not the spec commit or one of its ancestors comes after it.
  const before = new Set(
    git.run(["rev-list", "--full-history", spec.hash, "--", ...scope.pathspecs]).split("\n"),
  );
  for (const c of commits.filter((c) => !before.has(c.hash) && (inPr?.has(c.hash) ?? true))) {
    const all = rawChanges(git.lines(...DIFF_TREE, c.hash, "--"));
    const parent = c.parents[0];
    const valid =
      c.subject === strengthen &&
      parent !== undefined &&
      c.parents.length === 1 &&
      all.length > 0 &&
      all.every((x) => x.status === "A" && scope.addable(x.path, parent, baseline)) &&
      git.run(["merge-base", spec.hash, c.hash]).trim() === spec.hash;
    if (valid) {
      for (const x of all) baseline.set(x.path, x.blob);
      strengthenedBy.push(c.hash.slice(0, 7));
      continue;
    }
    // A commit changes a file when it leaves it unlike its locked content; one that writes the
    // same bytes again (a branch that adds the same file, say) does not.
    for (const x of all) {
      if (!scope.owns(x.path)) continue;
      const id = c.parents.length === 1 ? approvedBy.get(`${c.hash}\0${x.path}`) : undefined;
      if (id !== undefined) {
        // The approved change becomes the baseline of that file: a later change is a change.
        if (x.status === "D") baseline.delete(x.path);
        else baseline.set(x.path, x.blob);
        approved.push({ id, commit: c.hash.slice(0, 7), path: display(x.path) });
        continue;
      }
      const differs =
        x.status === "D"
          ? baseline.has(x.path)
          : baseline.get(x.path) !== x.blob || !regularFile(x.blob);
      if (differs) note(x.path, `${c.hash.slice(0, 7)} ${c.subject}`);
    }
  }

  const states: [string, Map<string, string>][] = [["HEAD", tree("HEAD")]];
  if (base === undefined) {
    states.push(
      ["index", blobs(git.lines("ls-files", "-s", "-z", "--", ...scope.pathspecs), true)],
      ["work tree", workTree(git, scope.pathspecs, baseline)],
    );
  }
  for (const [where, state] of states) {
    for (const path of new Set([...baseline.keys(), ...state.keys()])) {
      const entry = state.get(path);
      if (entry !== baseline.get(path) || (entry && !regularFile(entry))) note(path, where);
    }
  }

  const specName = `${spec.hash.slice(0, 7)} ${spec.subject}`;
  if (changes.size === 0) return { kind: "unchanged", spec: specName, strengthenedBy, approved };
  const list = [...changes]
    .map(([path, where]) => ({ path: display(path), where }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { kind: "changed", spec: specName, changes: list };
}

/**
 * Options that empty every filter driver of git's configuration, whichever files the attributes
 * give it. A driver's name may hold `=`, so its settings go through `--config-env`, not `-c`.
 */
function noFilters(git: Git): string[] {
  let keys: string[];
  try {
    keys = git.lines("config", "-z", "--name-only", "--get-regexp", "^filter\\.");
  } catch (err) {
    if (err instanceof GitError && err.status === 1) return []; // none is set
    throw err;
  }
  const drivers = new Set(keys.map((key) => key.slice(0, key.lastIndexOf("."))));
  return [...drivers].flatMap((driver) => {
    if (driver.includes("\ufffd")) throw new GitError("a filter's name is not UTF-8");
    return ["clean", "process", "required"].map((k) => `--config-env=${driver}.${k}=${EMPTY}`);
  });
}

/** A name that `hash-object --stdin-paths` would not take as it is. */
const ODD_NAME = /^"|[\r\n]/;

/**
 * "mode blob" of the files of `pathspecs` in the work tree, tracked or not, ignored ones included.
 * A name with a line feed fails, unless `lineFeeds` is set.
 */
export function workTree(
  git: Git,
  pathspecs: string[],
  baseline: Map<string, string>,
  lineFeeds = false,
): Map<string, string> {
  const listed = git.lines("ls-files", "-z", "-c", "-o", "--", ...pathspecs);
  const found = [...new Set([...listed, ...baseline.keys()])].flatMap((path) => {
    if (path.includes("\n") && !lineFeeds) throw new GitError("an oracle path contains a newline");
    try {
      return [{ path, stat: lstatSync(join(git.top, path)) }];
    } catch {
      return []; // missing
    }
  });
  const files = found.filter((f) => f.stat.isFile()).map((f) => f.path);
  // Hash as git status does, but without any filter that the configuration sets.
  const options = [...noFilters(git), "hash-object"];
  const filter = git.run(["check-attr", "-z", "--stdin", "filter"], files.join("\0")).split("\0");
  const plain = files.filter((_, i) => ["unspecified", "unset"].includes(filter[i * 3 + 2] ?? ""));
  const hash = (all: string[], flags: string[]) => {
    const list = all.filter((f) => !ODD_NAME.test(f));
    const input = `${list.join("\n")}\n`;
    const ids = list.length ? git.run([...options, ...flags, "--stdin-paths"], input) : "";
    return [
      ...ids.split("\n").map((id, i) => [list[i], id] as const),
      // --stdin-paths takes one name per line and unquotes it, so these go one by one.
      ...all
        .filter((f) => ODD_NAME.test(f))
        .map((f) => [f, git.run([...options, ...flags, "--", f]).trim()] as const),
    ];
  };
  const rest = files.filter((f) => !plain.includes(f));
  const ids = new Map([...hash(plain, []), ...hash(rest, ["--no-filters"])]);
  // Without core.fileMode, git ignores the executable bit, and so does this check.
  const fileMode = !git
    .run(["config", "--bool", "--default", "true", "core.fileMode"])
    .startsWith("f");
  return new Map(
    found.map(({ path, stat }) => {
      const was = baseline.get(path);
      if (stat.isSymbolicLink()) {
        const id = git.run(["hash-object", "--stdin"], readlinkSync(join(git.top, path))).trim();
        return [path, `120000 ${id}`];
      }
      if (stat.isDirectory() && was?.startsWith("160000")) return [path, was];
      const exec = fileMode ? stat.mode & 0o111 : was?.startsWith("100755");
      const mode = exec ? "100755" : "100644";
      return [path, stat.isFile() ? `${mode} ${ids.get(path)}` : "not a regular file"];
    }),
  );
}
