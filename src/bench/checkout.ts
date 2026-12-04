// Checks out a commit of a replica's harness.git into a fresh folder, prepares it for scoring
// (S-029 AC1) and runs a test command in it with a time limit.
import { spawn } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { git, gitBytes } from "./tree.js";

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

export function blob(gitDir: string, id: string): Buffer {
  const r = gitBytes(["--git-dir", gitDir, "cat-file", "blob", id]);
  if (r.status !== 0) throw new Error(`cannot read blob ${id} from ${gitDir}`);
  return r.stdout;
}

/** Checks out a commit into an empty folder, with an index of its own. */
export function checkout(gitDir: string, commit: string, into: string): boolean {
  mkdirSync(into);
  const env = { GIT_INDEX_FILE: `${into}.index`, GIT_WORK_TREE: into };
  const base = ["--git-dir", gitDir, "--work-tree", into];
  return (
    git([...base, "read-tree", `${commit}^{commit}`], env).status === 0 &&
    git([...base, "checkout-index", "--all", "--force"], env).status === 0
  );
}

/**
 * Removes a relative path under root without following a symlink: the first component on the way
 * that is not a real folder (a symlink or a file) is removed in its place.
 */
export function clear(root: string, path: string): void {
  let current = root;
  for (const part of path.split("/")) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isDirectory()) break;
  }
  rmSync(current, { recursive: true, force: true });
}

/** Writes a file under root, replacing any symlink or file on the way rather than following it. */
export function put(root: string, path: string, bytes: Buffer): void {
  const parts = path.split("/");
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat?.isDirectory()) continue;
    if (stat) rmSync(current, { force: true });
    mkdirSync(current);
  }
  const file = join(current, parts.at(-1) ?? "");
  rmSync(file, { recursive: true, force: true });
  writeFileSync(file, bytes, { flag: "wx" });
}

export interface Preparation {
  gitDir: string;
  /** The prepared start commit's files: the benchmark's copy. */
  start: Map<string, string>;
  bench: { pinned: { config: string[]; tests: string[] } };
  deps: string;
}

export const matches = (path: string, globs: string[]) => globs.some((g) => matchesGlob(path, g));

/** Prepares a checkout of `tree` before any test runs (S-029 AC1); holdouts are written after. */
export function prepare(dir: string, tree: Map<string, string>, p: Preparation): void {
  const { config, tests } = p.bench.pinned;
  for (const path of tree.keys()) {
    if (matches(path, config) && !p.start.has(path)) clear(dir, path);
  }
  for (const [path, id] of p.start) {
    if (matches(path, config) || matches(path, tests)) put(dir, path, blob(p.gitDir, id));
  }
  const deps = lstatSync(p.deps, { throwIfNoEntry: false })?.isDirectory();
  for (const name of deps ? readdirSync(p.deps) : []) {
    clear(dir, name);
    cpSync(join(p.deps, name), join(dir, name), { recursive: true, verbatimSymlinks: true });
  }
}

const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/**
 * Runs a benchmark command in `cwd` with `{files}` and `{report}` filled in, and kills its whole
 * process group at the time limit and when it ends. False when the command cannot start.
 */
export function runCommand(
  command: string,
  files: string[],
  report: string,
  cwd: string,
  timeoutMs: number,
): Promise<boolean> {
  const line = command
    .replaceAll("{report}", quote(report))
    .replaceAll("{files}", files.map(quote).join(" "));
  return new Promise((done) => {
    // The agent's code runs here: it gets the PATH and locale, not the scorer's other variables.
    const keep = ["PATH", "HOME", "LANG", "TMPDIR"].filter((k) => process.env[k] !== undefined);
    const env = Object.fromEntries(keep.map((k) => [k, process.env[k]]));
    const child = spawn("/bin/sh", ["-c", line], { cwd, env, detached: true, stdio: "ignore" });
    const kill = () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group has already ended.
      }
    };
    const timer = setTimeout(kill, timeoutMs);
    const end = (started: boolean) => {
      clearTimeout(timer);
      kill();
      done(started);
    };
    child.once("error", () => end(false));
    // The shell exits 126 or 127 when the command is not executable or not found.
    child.once("exit", (code) => end(code !== 126 && code !== 127));
  });
}
