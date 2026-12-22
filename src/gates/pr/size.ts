// AC2: changed lines of code between two commits or trees, counted as ADR 0009 says.
import { spawnSync } from "node:child_process";
import { type Git, GitError } from "../dod/oracle.js";

export interface SizeReport {
  code: number;
  excluded: number;
  /** Files git calls binary that count toward `code`, with the lines they count (S-021). */
  binary: { path: string; lines: number }[];
  /** Symlinks and gitlinks that the pull request adds or changes in a counted path (S-021). */
  links: string[];
}

/** Paths that ADR 0009 leaves out of the count; everything else is code. */
export function excludedFromSize(path: string): boolean {
  return (
    ["tests/", "docs/", ".sprint/"].some((dir) => path.startsWith(dir)) ||
    path === "package-lock.json" ||
    (!path.includes("/") && path.endsWith(".md"))
  );
}

/** Line breaks git does not count: a CR not followed by LF, U+2028 and U+2029. */
const HIDDEN_BREAK = /\r(?!\n)|\u2028|\u2029/g;

/** Line breaks: LF, a CR not followed by LF, U+2028 and U+2029 (S-021 AC1). */
export function lineBreaks(text: string): number {
  return (text.match(/\n|\r(?!\n)|\u2028|\u2029/g) ?? []).length;
}

/** git with a Buffer output and its exit status, for blobs. */
function rawGit(git: Git, args: string[], input = ""): { status: number | null; out: Buffer } {
  const r = spawnSync("git", ["--no-replace-objects", ...args], {
    cwd: git.top,
    env: { ...process.env, ...git.vars },
    input,
    maxBuffer: 512 * 1024 * 1024,
  });
  if (r.error) throw new GitError(`git ${args[0]} failed: ${r.error.message}`);
  return { status: r.status, out: r.stdout };
}

/** The content of each blob, read in one `cat-file --batch`. */
function readBlobs(git: Git, ids: string[]): Map<string, Buffer> {
  const map = new Map<string, Buffer>();
  if (ids.length === 0) return map;
  const { status, out } = rawGit(git, ["cat-file", "--batch"], `${ids.join("\n")}\n`);
  if (status !== 0) throw new GitError("git cat-file failed");
  let at = 0;
  for (const id of ids) {
    const end = out.indexOf(10, at);
    const [name, type, size] = out.subarray(at, end).toString().split(" ");
    if (name !== id || type !== "blob") throw new GitError(`cannot read blob ${id}`);
    map.set(id, out.subarray(end + 1, end + 1 + Number(size)));
    at = end + 2 + Number(size);
  }
  return map;
}

/** Lines with their terminator, after mapping the breaks git does not count to LF. */
const splitLines = (text: string) =>
  text.replace(HIDDEN_BREAK, "\n").match(/[^\n]*\n|[^\n]+$/g) ?? [];

/**
 * Added plus deleted lines between two texts: the Myers edit distance of their lines, computed
 * here rather than by git, so that no attribute, filter or config of the pull request applies.
 * Past `cap` edits it returns the size of the differing middle, which can only count more.
 */
export function diffLines(before: string, after: string, cap = 10_000): number {
  const [a, b] = [splitLines(before), splitLines(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let [n, m] = [a.length, b.length];
  while (n > start && m > start && a[n - 1] === b[m - 1]) [n, m] = [n - 1, m - 1];
  const [x0, y0, max] = [start, start, Math.min(n + m - 2 * start, cap)];
  const v = new Int32Array(2 * max + 3);
  const off = max + 1;
  v[off + 1] = 0;
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && (v[off + k - 1] ?? 0) < (v[off + k + 1] ?? 0));
      let x = down ? (v[off + k + 1] ?? 0) : (v[off + k - 1] ?? 0) + 1;
      while (x0 + x < n && y0 + x - k < m && a[x0 + x] === b[y0 + x - k]) x++;
      v[off + k] = x;
      if (x0 + x >= n && y0 + x - k >= m) return d;
    }
  }
  return n + m - 2 * start;
}

interface Entry {
  added: string;
  deleted: string;
  modes: [string, string];
  blobs: [string, string];
}

/**
 * Added plus deleted lines per file, renames as a deletion plus an addition. Paths are relative
 * to the git working directory of `git`'s commands. Line breaks git does not count still count
 * (S-021 AC2). A file that `base`'s attributes mark `-diff` counts one line; any other file git
 * calls binary counts by S-021 AC1: the larger of one line per 40 bytes of its larger version and
 * the line breaks of the version with more of them. Needs git 2.41 or later.
 */
export function measure(git: Git, base: string, head = "HEAD"): SizeReport {
  const common = [
    "--no-renames",
    "--ignore-submodules=none",
    "--no-textconv",
    "--no-ext-diff",
    "--relative",
    base,
    head,
    "--",
  ];
  // Attributes come from the base, so the pull request cannot mark its own code binary.
  const numstat = git.lines(`--attr-source=${base}`, "diff", "--numstat", "-z", ...common);
  const raw = git.lines("diff", "--raw", "-z", "--no-abbrev", ...common);
  const entries = new Map<string, Entry>();
  for (const field of numstat) {
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(field);
    if (!match) throw new Error(`unexpected git diff --numstat output: ${field}`);
    const [, added = "", deleted = "", path = ""] = match;
    entries.set(path, { added, deleted, modes: ["", ""], blobs: ["", ""] });
  }
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [oldMode = "", newMode = "", oldBlob = "", newBlob = ""] = (raw[i] ?? "")
      .slice(1)
      .split(" ");
    const entry = entries.get(raw[i + 1] ?? "");
    if (!entry) throw new Error(`unexpected git diff --raw output: ${raw[i + 1]}`);
    entry.modes = [oldMode, newMode];
    entry.blobs = [oldBlob, newBlob];
  }
  const report: SizeReport = { code: 0, excluded: 0, binary: [], links: [] };
  const counted = [...entries].filter(([path]) => !excludedFromSize(path));
  for (const [path, e] of entries) {
    if (!excludedFromSize(path)) continue;
    report.excluded += e.added === "-" ? 1 : Number(e.added) + Number(e.deleted);
  }
  const binary = counted.filter(([, e]) => e.added === "-" || e.deleted === "-");
  const attrs = git
    .run(
      ["check-attr", "-z", `--source=${base}`, "--stdin", "diff"],
      binary.map(([p]) => `${p}\0`).join(""),
    )
    .split("\0");
  const unset = new Set(binary.filter((_, i) => attrs[i * 3 + 2] === "unset").map(([p]) => p));
  // Blobs of both versions of every counted file, except gitlinks (commits, not blobs).
  const isBlob = (mode: string, id: string) => mode !== "160000" && !/^0+$/.test(id);
  const ids = counted.flatMap(([, e]) => e.blobs.filter((id, i) => isBlob(e.modes[i] ?? "", id)));
  const blobs = readBlobs(git, [...new Set(ids)]);
  const content = (e: Entry, i: 0 | 1) => blobs.get(e.blobs[i]) ?? Buffer.alloc(0);
  for (const [path, e] of counted) {
    if (e.modes[1] === "120000" || e.modes[1] === "160000") report.links.push(path);
    let lines: number;
    if (unset.has(path)) lines = 1;
    else if (e.added === "-" || e.deleted === "-") {
      const [a, b] = [content(e, 0), content(e, 1)];
      const bySize = Math.ceil(Math.max(a.length, b.length) / 40);
      lines = Math.max(1, bySize, lineBreaks(a.toString()), lineBreaks(b.toString()));
    } else {
      const [a, b] = [content(e, 0).toString("utf8"), content(e, 1).toString("utf8")];
      const hidden = a.search(HIDDEN_BREAK) >= 0 || b.search(HIDDEN_BREAK) >= 0;
      const byGit = Number(e.added) + Number(e.deleted);
      lines = hidden ? Math.max(byGit, diffLines(a, b)) : byGit;
    }
    report.code += lines;
    if (lines > 0 && (e.added === "-" || e.deleted === "-")) report.binary.push({ path, lines });
  }
  return report;
}
