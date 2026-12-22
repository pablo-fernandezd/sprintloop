// PostToolUse hook (S-047): after every tool call, the protected files of each project with a
// story in progress must match HEAD, whichever process wrote them. Exit 2 lists them otherwise.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { findProgram } from "../../bench/container.js";
import { gitSupportsAttrSource } from "../../gates/pr/check.js";
import { parseHookInput } from "../input.js";
import { escaped as escapedText, shown } from "../owner.js";
import { mayAffect, normalizePattern, staticPrefix } from "./glob.js";
import { activeStories, canonical, projects, readProtectedPaths } from "./policy.js";
import { GLOB } from "./strict.js";

type Change = { path: string; kind: "changed" | "deleted" | "new" | "staged"; inGit: boolean };

/** Settings that would run or read code the repository controls, switched off on every call. */
const OFF = [
  ...["core.fsmonitor=false", "core.untrackedCache=false", "core.quotePath=false"],
  ...["core.hooksPath=/dev/null", "protocol.allow=never", "core.attributesFile=/dev/null"],
  "core.excludesFile=/dev/null", // also the XDG default `git/ignore`
];

/** One deadline for the whole check, inside the hook's 30 s, so `finally` always cleans up. */
let until = Number.POSITIVE_INFINITY;

/** The nearest folder above `root` that neither the current user nor root owns, if any. */
export function foreignFolder(root: string, uid = process.getuid?.()): string | undefined {
  for (let dir = root; dirname(dir) !== dir; ) {
    dir = dirname(dir);
    const owner = lstatSync(dir, { throwIfNoEntry: false })?.uid;
    if (uid !== undefined && owner !== uid && owner !== 0) return dir;
  }
  return undefined;
}

/** Git by its absolute path, without the system and user config or inherited `GIT_*`. It looks for
 * a repository only below the first folder that another user owns (S-077). */
function git(cwd: string, args: string[], extra: Record<string, string> = {}): Buffer {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" });
  Object.assign(env, { GIT_ATTR_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0" }, extra);
  // No transport, whatever `protocol.<name>.allow` says, and no fetch of a missing object.
  Object.assign(env, { GIT_ALLOW_PROTOCOL: "none", GIT_NO_LAZY_FETCH: "1" });
  // English errors, whatever the locale: the hint below reads git's text.
  Object.assign(env, { LC_ALL: "C", GIT_CEILING_DIRECTORIES: foreignFolder(cwd) ?? "" });
  const program = findProgram("git");
  if (program === undefined) throw new Error("git is not in an absolute PATH entry");
  const left = Math.min(9_000, until - Date.now());
  if (left <= 0) throw new Error("the check ran out of time");
  try {
    const options = OFF.flatMap((c) => ["-c", c]);
    return execFileSync(program, ["--no-replace-objects", ...options, ...args], {
      cwd,
      env,
      maxBuffer: 256 * 1024 * 1024,
      timeout: left,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? "").trim();
    // One message for every project outside a checkout: git also names a mount point where it
    // stopped. A `.git` file that leads nowhere gets the same words with every git version.
    const why = (stderr.split("\n")[0] || (err as Error).message)
      .replace(/^fatal: not a git repository \(or any .*/, NO_REPOSITORY)
      .replace(/^fatal: (?:gitfile|invalid gitfile) /, "not a git repository: $&");
    if (/^unknown option: --attr-source/.test(why)) {
      throw new Error(`git 2.41 or later is needed (for --attr-source): ${why}`);
    }
    throw new Error(`git ${args.find((a) => !a.startsWith("-"))} failed in ${shown(cwd)}: ${why}`);
  }
}

/**
 * Protected files of `root` unlike HEAD. The work tree is read through a private git folder that
 * borrows the repository's objects: none of the repository's config, hooks, filters, attributes
 * or excludes apply, and its fresh index has no flags or cached times, so every file is hashed.
 * The real index is compared with HEAD for staged files.
 */
export function lockedChanges(root: string, patterns: string[]): Change[] {
  let found = root;
  while (!existsSync(join(found, ".git")) && dirname(found) !== found) found = dirname(found);
  const foreign = foreignFolder(root);
  // GIT_CEILING_DIRECTORIES cannot hold a path with a `:`, so git is not asked at all.
  if (foreign?.includes(":") && within(found, foreign)) {
    throw new Error(`git rev-parse failed in ${shown(root)}: ${NO_REPOSITORY}`);
  }
  const [top = "", objects = "", head = ""] = git(root, [
    ...["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-path", "objects"],
    ...["--verify", "HEAD"], // the ref only: the commit is read in the private folder
  ])
    .toString()
    .split("\n");
  // `core.worktree` must not point the check at another copy of the files.
  if (!within(top, root) || found !== top) {
    throw new Error(`the repository's work tree ${shown(top)} does not hold ${shown(root)}`);
  }
  const prefix = posix(relative(top, root));
  const folders = patterns.map((p) => staticPrefix(normalizePattern(p)).join("/"));
  const at = (f: string) => `:(top,literal,icase)${[prefix, f].filter(Boolean).join("/")}`;
  const specs = ["--", ...(folders.includes("") ? [at("")] : [...new Set(folders)].map(at))];
  // A `\` in git's names is a character of the name; in a pattern it reads as `/`.
  const name = (rel: string) => rel.replaceAll("\\", "\ue000");
  const ours = (path: string) => {
    const rel =
      prefix === ""
        ? path
        : path.startsWith(`${prefix}/`)
          ? path.slice(prefix.length + 1)
          : undefined;
    return rel !== undefined && patterns.some((p) => mayAffect(name(rel), p)) ? rel : undefined;
  };
  const changes = new Map<string, Change>();
  const temp = mkdtempSync(join(tmpdir(), "spl-oracle-"));
  try {
    for (const dir of ["objects/info", "refs"]) mkdirSync(join(temp, dir), { recursive: true });
    writeFileSync(join(temp, "objects/info/alternates"), `${objects}\n`);
    writeFileSync(join(temp, "HEAD"), `${head}\n`);
    const own = { GIT_DIR: temp, GIT_WORK_TREE: top, GIT_ATTR_SOURCE: head };
    git(top, ["read-tree", head], own);
    const flags = ["--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"];
    const status = git(
      top,
      [`--attr-source=${head}`, "status", ...flags, "--ignore-submodules=dirty", ...specs],
      own,
    );
    for (const entry of namesIn(status).filter((e) => e.length > 3)) {
      const path = ours(entry.slice(3));
      const code = entry.slice(0, 2);
      const kind = code === "??" ? "new" : code.includes("D") ? "deleted" : "changed";
      if (path !== undefined) changes.set(path, { path, kind, inGit: kind !== "new" });
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  const diff = ["diff-index", "--cached", "--name-only", "-z", "--no-renames", head];
  for (const name of namesIn(git(top, [...diff, "--ignore-submodules=none", ...specs]))) {
    const path = name === "" ? undefined : ours(name);
    if (path === undefined) continue;
    // A staged file: `git restore` also takes back one HEAD does not have.
    changes.set(path, { ...(changes.get(path) ?? { path, kind: "staged" }), inGit: true });
  }
  return [...changes.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

const NO_REPOSITORY = "fatal: not a git repository (or any of the parent directories): .git";
/** One UTF-8 character of a name read as latin1, or any one byte. */
const UTF8 =
  /[\xc2-\xdf][\x80-\xbf]|(?:\xe0[\xa0-\xbf]|\xed[\x80-\x9f]|[\xe1-\xec\xee\xef][\x80-\xbf])[\x80-\xbf]|(?:\xf0[\x90-\xbf]|\xf4[\x80-\x8f]|[\xf1-\xf3][\x80-\xbf])[\x80-\xbf]{2}|[\x80-\xff]/g;
/** Git's NUL-separated names; a byte that is not UTF-8 becomes one lone surrogate (U+DC80 to U+DCFF). */
const namesIn = (out: Buffer) =>
  out
    .toString("latin1")
    .replace(UTF8, (c) =>
      c.length > 1
        ? Buffer.from(c, "latin1").toString()
        : String.fromCharCode(0xdc00 + c.charCodeAt(0)),
    )
    .split("\0");
const NOT_UTF8 = /[\udc80-\udcff]/gu;
const posix = (p: string) => p.split(sep).join("/");
const within = (outer: string, inner: string) => !/^\.\.([\\/]|$)/.test(relative(outer, inner));
const CONTROL =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffd]/g;
const escaped = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
/** A name for the shell; one with control or bidi characters is shown escaped. */
const quote = (name: string): string => {
  const p = name.replace(NOT_UTF8, "\ufffd");
  if (p.search(CONTROL) !== -1) return JSON.stringify(p).replace(CONTROL, escaped);
  return /^[\w./@%+=:,-]+$/.test(p) ? p : `'${p.replaceAll("'", "'\\''")}'`;
};
/** A name the commands can hold: as it is, or a `:(glob)` pathspec, whose wildcards stay within one
 * folder, with `?` for each byte the command cannot show, and for a `\`. */
const operand = (p: string) => {
  const glob = p
    .replace(/[[*?]/g, "[$&]")
    .replace(/\\/g, "?")
    .replace(NOT_UTF8, "?")
    .replace(CONTROL, (c) => "?".repeat(Buffer.byteLength(c)));
  if (glob !== p) return `${GLOB}${glob}`;
  return /^[-:~]/.test(p) ? `./${p}` : p; // not an option, magic or a home folder
};
const MAX_LISTED = 50;
let checked = false;
function floor(version: string): true {
  if (gitSupportsAttrSource(version)) return true;
  throw new Error(`git 2.41 or later is needed (for --attr-source); found "${version.trim()}"`);
}

/** The message for one project, or undefined when nothing is locked and changed. */
function reportFor(root: string): string | undefined {
  const active = activeStories(root);
  if (Date.now() > until) throw new Error("the check ran out of time");
  if (active.length === 0) return undefined;
  // Older git ignores GIT_ATTR_SOURCE, and a work-tree `.gitattributes` could then hide a change:
  // fail closed, but only with a story in progress. A git without `--attr-source` fails `status`.
  if (!checked) checked = floor(git(root, ["version"]).toString());
  const changes = lockedChanges(root, readProtectedPaths(root));
  if (changes.length === 0) return undefined;
  const are = active.length > 1 ? "are" : "is";
  const more = changes.length - MAX_LISTED;
  const listed = changes.slice(0, MAX_LISTED);
  return [
    `Sprintloop's test oracle is locked while ${active.map(shown).join(", ")} ${are} in_progress, and after this tool call these locked files no longer match HEAD:`,
    ...listed.map((c) => `  ${quote(c.path)} (${c.kind})`),
    ...(more > 0 ? [`  and ${more} more, not listed here`] : []),
    `Restore them now, from the project root ${quote(root)}:`,
    ...[
      ...new Set(
        listed.map((c) =>
          c.inGit
            ? `  git restore --source=HEAD --staged --worktree --ignore-skip-worktree-bits -- ${quote(operand(c.path))}`
            : `  git clean -f -- ${quote(operand(c.path))}`,
        ),
      ),
    ],
    "In a command, `?` stands for one byte (not `/`) that the command cannot show, a `\\`, or a byte that is not UTF-8 (`[?]` is a `?`), and the commands match within one folder. The folder under a protected path works in place of any name. Files stored through a git filter (such as Git LFS) are compared unfiltered, so they are always listed.",
    "If a locked test is wrong, do not change it: stop and report it.",
  ].join("\n");
}

/** The hook's answer, for stderr, when it cannot check: it blocks. */
export function failedClosed(err: unknown): { code: number; message: string } {
  const message = err instanceof Error ? err.message : String(err);
  return {
    code: 2,
    message: `Sprintloop's oracle check after the call failed closed: ${escapedText(message)}`,
  };
}

/** Runs the hook on its stdin; returns the exit code (2 blocks) and the message for stderr. A check
 * that is not finished after 25 s, or at `end` when that is sooner, blocks: `git` is stopped then,
 * and reading a project's stories, which nothing stops, is followed by a look at the clock. */
export function postToolUse(
  stdin: string,
  env = process.env,
  end = Number.POSITIVE_INFINITY,
): { code: number; message: string } {
  try {
    const at = parseHookInput(stdin).cwd;
    const cwd = canonical(typeof at === "string" && at !== "" ? at : process.cwd());
    [until, checked] = [Math.min(Date.now() + 25_000, end), false];
    const anchor = env.CLAUDE_PROJECT_DIR ? canonical(env.CLAUDE_PROJECT_DIR) : cwd;
    const reports = projects(cwd, anchor, [], false).flatMap((root) => reportFor(root) ?? []);
    return { code: reports.length > 0 ? 2 : 0, message: reports.join("\n\n") };
  } catch (err) {
    return failedClosed(err);
  }
}
