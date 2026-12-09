// Checks out a commit of a replica's harness.git into a fresh folder, prepares it for scoring
// (S-029 AC1) and runs a test command in it with a time limit.
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { constants } from "node:os";
import { join, matchesGlob } from "node:path";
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
  const deps = fs.lstatSync(p.deps, { throwIfNoEntry: false })?.isDirectory();
  for (const name of deps ? fs.readdirSync(p.deps) : []) {
    fs.rmSync(join(dir, name), { recursive: true, force: true });
    fs.cpSync(join(p.deps, name), join(dir, name), { recursive: true });
  }
}

/** The regular files under a folder by relative path, or null for an entry that is neither. */
export function listFiles(dir: string, rel = "", found = new Map<string, Buffer | null>()) {
  for (const e of fs.readdirSync(join(dir, rel), { withFileTypes: true })) {
    const path = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) listFiles(dir, path, found);
    else found.set(path, e.isFile() ? fs.readFileSync(join(dir, path)) : null);
  }
  return found;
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
