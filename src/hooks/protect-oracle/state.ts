// PostToolUse hook (S-047): after every tool call, the protected files of each project with a
// story in progress must match HEAD, whichever process wrote them. Exit 2 lists them otherwise.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { findProgram } from "../../bench/container.js";
import { gitSupportsAttrSource } from "../../gates/pr/check.js";
import { escaped as escapedText, shown } from "../owner.js";
import { MalformedInput } from "./errors.js";
import { mayAffect, normalizePattern, staticPrefix } from "./glob.js";
import { activeStories, canonical, projects, readProtectedPaths } from "./policy.js";

type Change = { path: string; kind: "changed" | "deleted" | "new" | "staged"; inGit: boolean };

/** Settings that would run or read code the repository controls, switched off on every call. */
const OFF = [
  ...["core.fsmonitor=false", "core.untrackedCache=false", "core.quotePath=false"],
  ...["core.hooksPath=/dev/null", "protocol.allow=never", "core.attributesFile=/dev/null"],
  "core.excludesFile=/dev/null", // also the XDG default `git/ignore`
];

/** One deadline for the whole check, inside the hook's 30 s, so `finally` always cleans up. */
let until = Number.POSITIVE_INFINITY;

/** Git by its absolute path, without the system and user config or inherited `GIT_*`. */
function git(cwd: string, args: string[], extra: Record<string, string> = {}): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" });
  Object.assign(env, { GIT_ATTR_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0" }, extra);
  // No transport, whatever `protocol.<name>.allow` says, and no fetch of a missing object.
  Object.assign(env, { GIT_ALLOW_PROTOCOL: "none", GIT_NO_LAZY_FETCH: "1" });
  const program = findProgram("git");
  if (program === undefined) throw new Error("git is not in an absolute PATH entry");
  const left = Math.min(9_000, until - Date.now());
  if (left <= 0) throw new Error("the check ran out of time");
  try {
    const options = OFF.flatMap((c) => ["-c", c]);
    return execFileSync(program, ["--no-replace-objects", ...options, ...args], {
      cwd,
      env,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      timeout: left,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? "").trim();
    const why = stderr.split("\n")[0] || (err as Error).message;
    if (/unknown option.*attr-source/.test(why)) {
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
  const [top = "", objects = "", head = ""] = git(root, [
    ...["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-path", "objects"],
    ...["--verify", "HEAD"], // the ref only: the commit is read in the private folder
  ]).split("\n");
  // `core.worktree` must not point the check at another copy of the files.
  let found = root;
  while (!existsSync(join(found, ".git")) && dirname(found) !== found) found = dirname(found);
  if (!within(top, root) || found !== top) {
    throw new Error(`the repository's work tree ${shown(top)} does not hold ${shown(root)}`);
  }
  const prefix = posix(relative(top, root));
  const folders = patterns.map((p) => staticPrefix(normalizePattern(p)).join("/"));
  const at = (f: string) => `:(top,literal,icase)${[prefix, f].filter(Boolean).join("/")}`;
  const specs = ["--", ...(folders.includes("") ? [at("")] : [...new Set(folders)].map(at))];
  const ours = (path: string) => {
    const rel =
      prefix === ""
        ? path
        : path.startsWith(`${prefix}/`)
          ? path.slice(prefix.length + 1)
          : undefined;
    return rel !== undefined && patterns.some((p) => mayAffect(rel, p)) ? rel : undefined;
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
    for (const entry of status.split("\0").filter((e) => e.length > 3)) {
      const path = ours(entry.slice(3));
      const code = entry.slice(0, 2);
      const kind = code === "??" ? "new" : code.includes("D") ? "deleted" : "changed";
      if (path !== undefined) changes.set(path, { path, kind, inGit: kind !== "new" });
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  const diff = ["diff-index", "--cached", "--name-only", "-z", "--no-renames", head];
  for (const name of git(top, [...diff, "--ignore-submodules=none", ...specs]).split("\0")) {
    const path = name === "" ? undefined : ours(name);
    if (path === undefined) continue;
    // A staged file: `git restore` also takes back one HEAD does not have.
    changes.set(path, { ...(changes.get(path) ?? { path, kind: "staged" }), inGit: true });
  }
  return [...changes.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

const posix = (p: string) => p.split(sep).join("/");
const within = (outer: string, inner: string) => !/^\.\.([\\/]|$)/.test(relative(outer, inner));
const CONTROL =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffd]/g;
const escaped = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
/** A name for the shell; one with control or bidi characters is shown escaped. */
const quote = (p: string): string =>
  hasControl(p)
    ? JSON.stringify(p).replace(CONTROL, escaped)
    : /^[\w./@%+=:,-]+$/.test(p)
      ? p
      : `'${p.replaceAll("'", "'\\''")}'`;
const hasControl = (p: string) => p.search(CONTROL) !== -1;
/** A name the commands can hold: control characters become `?` (one per byte) in a quoted git glob, which
 * the restore forms take; `./` keeps a leading `-` or `:` from reading as an option or magic. */
const operand = (p: string) => {
  const name = /^[-:~]/.test(p) ? `./${p}` : p;
  if (!hasControl(name)) return name;
  // A glob for git: its own `[*?` literal, `\` any one byte, a run of U+FFFD (invalid bytes) any, the rest per byte.
  return name
    .replace(/[[*?]/g, "[$&]")
    .replace(/\\/g, "?")
    .replace(/\ufffd+/g, "*")
    .replace(CONTROL, (c) => "?".repeat(Buffer.byteLength(c)));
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
  if (active.length === 0) return undefined;
  // Older git ignores GIT_ATTR_SOURCE, and a work-tree `.gitattributes` could then hide a change:
  // fail closed, but only with a story in progress. A git without `--attr-source` fails `status`.
  if (!checked) checked = floor(git(root, ["version"]));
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
    "In a name, `?` stands for a byte the command cannot show; the folder under a protected path works in place of any name. Files stored through a git filter (such as Git LFS) are compared unfiltered, so they are always listed.",
    "If a locked test is wrong, do not change it: stop and report it.",
  ].join("\n");
}

/** Runs the hook on its stdin; returns the exit code (2 blocks) and the message for stderr. */
export function postToolUse(stdin: string, env = process.env): { code: number; message: string } {
  try {
    const input: unknown = JSON.parse(stdin);
    if (Object(input) !== input || Array.isArray(input)) {
      throw new MalformedInput("hook input is not a JSON object");
    }
    const at = (input as { cwd?: unknown }).cwd;
    const cwd = canonical(typeof at === "string" && at !== "" ? at : process.cwd());
    [until, checked] = [Date.now() + 25_000, false];
    const anchor = env.CLAUDE_PROJECT_DIR ? canonical(env.CLAUDE_PROJECT_DIR) : cwd;
    const reports = projects(cwd, anchor, [], false).flatMap((root) => reportFor(root) ?? []);
    return { code: reports.length > 0 ? 2 : 0, message: reports.join("\n\n") };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      code: 2,
      message: `Sprintloop's oracle check after the call failed closed: ${escapedText(message)}`,
    };
  }
}
