// Checks out a commit of a replica's harness.git into a fresh folder, prepares it for scoring
// (S-029 AC1) and runs a test command in it with a time limit.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { constants } from "node:os";
import { dirname, isAbsolute, join, matchesGlob, normalize, relative, resolve } from "node:path";
import { git, gitBlob } from "./tree.js";

/** The regular files of a commit, by path, with their blob ids; undefined when it is missing. */
export function listTree(gitDir: string, commit: string): Map<string, string> | undefined {
  const r = git(["--git-dir", gitDir, "ls-tree", "-r", "-z", "--full-tree", `${commit}^{commit}`]);
  if (r.status !== 0) return undefined;
  const files = new Map<string, string>();
  for (const entry of r.stdout.split("\0")) {
    const m = /^100[67][45]{2} blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
    if (m?.[1] && m[2]) files.set(m[2], m[1]);
  }
  return files;
}

/** Checks out a commit into an empty folder, with an index of its own. */
export function checkout(gitDir: string, commit: string, into: string): boolean {
  fs.mkdirSync(into);
  const env = { GIT_INDEX_FILE: `${into}.index`, GIT_WORK_TREE: into };
  const base = ["--git-dir", gitDir, "--work-tree", into];
  return (
    git([...base, "read-tree", `${commit}^{commit}`], env).status === 0 &&
    git([...base, "checkout-index", "--all", "--force"], env).status === 0
  );
}

const RM =
  'trap "" INT TERM HUP; find "$1" -type d ! -perm -700 -execdir chmod u+rwx {} \\; 2>/dev/null; rm -rf -- "$1"';
/** Removes a folder that agent code may have made unreadable or too deep for `fs.rmSync`. */
export const remove = (path: string) => spawnSync("sh", ["-c", RM, "rm", path]);

/** Writes a file under root, replacing any symlink or file on the way rather than following it. */
export function put(root: string, path: string, bytes: Buffer): void {
  const parts = path.split("/");
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (stat?.isDirectory()) continue;
    if (stat) fs.rmSync(current, { force: true });
    fs.mkdirSync(current);
  }
  const file = join(current, parts.at(-1) ?? "");
  fs.rmSync(file, { recursive: true, force: true });
  fs.writeFileSync(file, bytes, { flag: "wx" });
}

export interface Preparation {
  gitDir: string;
  /** The prepared start commit's files: the benchmark's copy. */
  start: Map<string, string>;
  bench: { pinned: { config: string[]; tests: string[] } };
  deps: string;
  prepared: { hashes: { deps: Record<string, string> } };
}

/** Matches a path, with each name's leading dot also read as absent: Node's globs skip dot names. */
export const matches = (path: string, globs: string[]) =>
  globs.some((g) => matchesGlob(path, g) || matchesGlob(path.replace(/(^|\/)\./g, "$1"), g));

/**
 * Deletes, without following links, every entry whose name is not UTF-8 and every entry that
 * matches the globs and is not a regular file of the start commit.
 */
function sweep(dir: Buffer, rel: string, p: Preparation, globs: string[]): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true, encoding: "buffer" })) {
    const full = Buffer.concat([dir, Buffer.from("/"), e.name]);
    const name = e.name.toString("utf8");
    const path = rel ? `${rel}/${name}` : name;
    const kept =
      !e.isSymbolicLink() && (!matches(path, globs) || (e.isFile() && p.start.has(path)));
    if (!Buffer.from(name).equals(e.name) || !kept)
      fs.rmSync(full, { recursive: true, force: true });
    else if (e.isDirectory()) sweep(full, path, p, globs);
  }
}

/** Prepares a fresh checkout before its one test run (S-029 AC1). */
export function prepare(dir: string, p: Preparation): void {
  const globs = [...p.bench.pinned.config, ...p.bench.pinned.tests];
  sweep(Buffer.from(dir), "", p, globs);
  for (const [path, id] of p.start) {
    const bytes = matches(path, globs) && gitBlob(["--git-dir", p.gitDir, "cat-file", "blob", id]);
    if (bytes) put(dir, path, bytes);
    else if (bytes === undefined) throw new Error(`cannot read ${path} from the start commit`);
  }
  if (!fs.lstatSync(p.deps, { throwIfNoEntry: false })?.isDirectory()) {
    if (Object.keys(p.prepared.hashes.deps).length === 0) return;
    throw new Error("deps is not what prepare.json records");
  }
  // Each entry is read once, without following a link, and written from what was checked (S-051).
  const tops = new Set<string>(); // deps' top level, listed once, by the walk itself
  const kinds: [string, Dep][] = [];
  const folders = recordedFolders(p.prepared.hashes.deps);
  eachDep(p.deps, (path, dep) => {
    const to = join(dir, path);
    if (!path.includes("/")) tops.add(path);
    if (!path.includes("/")) fs.rmSync(to, { recursive: true, force: true });
    if (dep === "dir" && folders.has(path)) return fs.mkdirSync(to);
    if (dep === "dir" || !dep || !hashMatches(p.prepared.hashes.deps, path, dep))
      throw new Error(`deps/${path} is not what prepare.json records`);
    if ("link" in dep) fs.symlinkSync(dep.link, to);
    else writeNew(to, dep.bytes, dep.mode);
    kinds.push([path, head(dep)]);
  });
  const copied = new Set(kinds.map(([path]) => path));
  const missing = Object.keys(p.prepared.hashes.deps).find((path) => !copied.has(path));
  const wrong = kinds.find(([path, dep]) => !kindMatches(dir, path, dep, tops))?.[0];
  if (missing ?? wrong)
    throw new Error(`deps/${missing ?? wrong} is not what prepare.json records`);
}

/**
 * The folders that hold a path of `hashes.deps`: prepare.json records no folder, so any other
 * folder in deps is one that changed since (an empty folder can give a link a target).
 */
export function recordedFolders(hashes: Record<string, string>): Set<string> {
  const parts = Object.keys(hashes).map((path) => path.split("/").slice(0, -1));
  return new Set(parts.flatMap((p) => p.map((_, i) => p.slice(0, i + 1).join("/"))));
}

/** A file made with `wx` (never through a planted link) and the given permission bits. */
function writeNew(file: string, bytes: Buffer, mode: number): void {
  const fd = fs.openSync(file, "wx", mode);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fchmodSync(fd, mode);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * An entry of the dependency snapshot, read without following a link: a link's target text, a
 * regular file's bytes and permission bits, or null for anything else.
 */
export type Dep = { link: string } | { bytes: Buffer; mode: number } | null;

const NOFOLLOW = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;

function readDep(file: string, link: boolean): Dep {
  let fd: number | undefined;
  try {
    if (link) return { link: fs.readlinkSync(file) };
    fd = fs.openSync(file, NOFOLLOW);
    const stat = fs.fstatSync(fd);
    // prepare copies, so a file of deps with another hard link has changed since.
    return stat.isFile() && stat.nlink === 1
      ? { bytes: fs.readFileSync(fd), mode: stat.mode & 0o777 }
      : null;
  } catch {
    return null; // replaced since it was listed
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** The device and inode of a folder that is not a link, or undefined. */
function folderId(path: string): string | undefined {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  return stat?.isDirectory() ? `${stat.dev}:${stat.ino}` : undefined;
}

/**
 * Calls `use` with every entry under `dir`, a folder ("dir") before what it holds, and throws
 * when a folder is replaced, by a link for one, while it is read.
 */
export function eachDep(dir: string, use: (path: string, dep: Dep | "dir") => void, rel = "") {
  const folder = join(dir, rel);
  const id = folderId(folder);
  const found = id ? fs.readdirSync(folder, { withFileTypes: true, encoding: "buffer" }) : [];
  if (!id || folderId(folder) !== id) throw new Error(`${folder} changed while it was read`);
  for (const e of found) {
    const name = e.name.toString();
    const path = rel ? `${rel}/${name}` : name;
    const link = e.isSymbolicLink();
    // A name that is not UTF-8 could read as another, recorded one.
    if (!Buffer.from(name).equals(e.name)) use(path, null);
    else if (!e.isDirectory())
      use(path, e.isFile() || link ? readDep(join(dir, path), link) : null);
    else {
      use(path, "dir");
      eachDep(dir, use, path);
    }
  }
}

/** What a kind check needs of an entry: a link whole, a file's first 4 KiB. */
export const head = (dep: Dep): Dep =>
  dep && !("link" in dep) ? { bytes: dep.bytes.subarray(0, 4096), mode: 0 } : dep;

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** Whether an entry's bytes, or a link's target text, have the hash recorded for its path. */
export function hashMatches(hashes: Record<string, string>, path: string, dep: Dep): boolean {
  const bytes = dep && ("link" in dep ? dep.link : dep.bytes);
  return bytes !== null && Object.hasOwn(hashes, path) && sha256(bytes) === hashes[path];
}

/**
 * Whether `text`, as the target of a link at `path` under `root`, is relative, in normal form
 * (`..` only at its start) and resolves, by the kernel, inside one of `tops`, the top-level
 * entries of the dependency snapshot (S-051). "loop" when resolving needs too many links: then
 * the answer would hang on other entries' kinds. `own` resolves the link at `path` itself, so
 * its own hop counts.
 */
export function staysIn(
  root: string,
  path: string,
  text: string,
  tops: Set<string>,
  own = false,
): boolean | "loop" {
  if (text === "" || text.includes("\0") || isAbsolute(text) || normalize(text) !== text)
    return false;
  // Its leading ".." stay below `root`: a path that leaves it and comes back by name does not.
  const ups = text.split("/").filter((part) => part === "..").length;
  if (ups >= path.split("/").length) return false;
  try {
    if (own && fs.readlinkSync(join(root, path)) !== text) return false;
    const real = fs.realpathSync.native(
      own ? join(root, path) : resolve(root, dirname(path), text),
    );
    return tops.has(relative(fs.realpathSync.native(root), real).split("/")[0] ?? "");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ELOOP" ? "loop" : false; // or dangling
  }
}

/**
 * Whether an entry whose hash matches is of the kind recorded: prepare.json holds only hashes, so
 * a link is one whose text stays in the snapshot, and prepare refuses a file whose bytes would.
 * An entry whose text needs too many links to resolve is refused either way.
 */
export function kindMatches(root: string, path: string, dep: Dep, tops: Set<string>): boolean {
  if (!dep) return false;
  const link = "link" in dep;
  const text = link ? dep.link : dep.bytes.length < 4096 ? dep.bytes.toString() : "";
  const inside = staysIn(root, path, text, tops, link);
  return inside !== "loop" && inside === link;
}

const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/** A benchmark command with `{files}` and `{report}` filled in, each path single-quoted. */
export const commandLine = (command: string, files: string[], report: string) =>
  command.replaceAll("{report}", quote(report)).replaceAll("{files}", files.map(quote).join(" "));

/** The process groups of the commands that run now, which an abort kills (S-033). */
export const live = new Set<number>();

/**
 * Runs a benchmark command in `cwd` with `{files}` and `{report}` filled in, and kills its whole
 * process group at the time limit and when it ends. Resolves to its exit code (-1 when killed at
 * the time limit, 128 + n when a signal n ended it), or undefined when the command cannot start.
 */
export function runCommand(
  command: string,
  files: string[],
  report: string,
  cwd: string,
  timeoutMs: number,
  extra: Record<string, string> = {},
): Promise<number | undefined> {
  const line = commandLine(command, files, report);
  return new Promise((done) => {
    // The agent's code runs here: it gets the PATH and locale, not the scorer's other variables.
    const keep = ["PATH", "HOME", "LANG", "TMPDIR"].filter((k) => process.env[k] !== undefined);
    const env = { ...Object.fromEntries(keep.map((k) => [k, process.env[k]])), ...extra };
    const child = spawn("/bin/sh", ["-c", line], { cwd, env, detached: true, stdio: "ignore" });
    if (child.pid !== undefined) live.add(child.pid);
    const kill = () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group has already ended.
      }
    };
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      kill();
    }, timeoutMs);
    const end = (code: number | undefined) => {
      clearTimeout(timer);
      kill();
      if (child.pid !== undefined) live.delete(child.pid);
      done(code);
    };
    child.once("error", () => end(undefined));
    // The shell exits 126 or 127 when the command is not executable or not found.
    child.once("exit", (code, signal) => {
      const killed = late ? -1 : 128 + (signal ? (constants.signals[signal] ?? 0) : 0);
      end(code === 126 || code === 127 ? undefined : (code ?? killed));
    });
  });
}
