// AC2: changed lines of code between the merge base and HEAD, counted as ADR 0009 says.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Git, GitError } from "../dod/oracle.js";

export interface SizeReport {
  code: number;
  excluded: number;
  /** Files git calls binary that count toward `code`, with the lines they count (S-021). */
  binary: { path: string; lines: number }[];
  /** Symlinks that the pull request adds, retargets or makes in a counted path (S-021). */
  symlinks: string[];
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

/** git with a Buffer output and its exit status, for blobs and `diff --no-index`. */
function rawGit(top: string, args: string[], input = ""): { status: number | null; out: Buffer } {
  const r = spawnSync("git", ["--no-replace-objects", ...args], {
    cwd: top,
    input,
    maxBuffer: 512 * 1024 * 1024,
  });
  if (r.error) throw new GitError(`git ${args[0]} failed: ${r.error.message}`);
  return { status: r.status, out: r.stdout };
}

/** The content of each blob, read in one `cat-file --batch`. */
function readBlobs(top: string, ids: string[]): Map<string, Buffer> {
  const map = new Map<string, Buffer>();
  if (ids.length === 0) return map;
  const { status, out } = rawGit(top, ["cat-file", "--batch"], `${ids.join("\n")}\n`);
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

/** Added plus deleted lines between two texts, by git's own diff, after `normal` maps them. */
function diffLines(top: string, before: string, after: string): number {
  const dir = mkdtempSync(join(tmpdir(), "spl-size-"));
  try {
    const [a, b] = [join(dir, "a"), join(dir, "b")];
    const normal = (s: string) => s.replace(HIDDEN_BREAK, "\n");
    writeFileSync(a, normal(before));
    writeFileSync(b, normal(after));
    const args = ["diff", "--no-index", "--numstat", "--text", "--no-renames", "--", a, b];
    const { status, out } = rawGit(top, args);
    const match = /^(\d+)\t(\d+)\t/.exec(out.toString());
    if (status === 0) return 0;
    if (status !== 1 || !match) throw new GitError("git diff --no-index failed");
    return Number(match[1]) + Number(match[2]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
 * (S-021 AC2). A file the merge base's attributes mark `-diff` counts one line; any other file git
 * calls binary counts by S-021 AC1: the larger of one line per 40 bytes of its larger version and
 * the line breaks of the version with more of them. Needs git 2.40 or later.
 */
export function measure(git: Git, base: string): SizeReport {
  const common = ["--no-renames", "--no-textconv", "--no-ext-diff", "--relative", base, "HEAD"];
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
  const report: SizeReport = { code: 0, excluded: 0, binary: [], symlinks: [] };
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
  const blobs = readBlobs(git.top, [...new Set(ids)]);
  const content = (e: Entry, i: 0 | 1) => blobs.get(e.blobs[i]) ?? Buffer.alloc(0);
  for (const [path, e] of counted) {
    if (e.modes[1] === "120000") report.symlinks.push(path);
    let lines: number;
    if (unset.has(path)) lines = 1;
    else if (e.added === "-" || e.deleted === "-") {
      const [a, b] = [content(e, 0), content(e, 1)];
      const bySize = Math.ceil(Math.max(a.length, b.length) / 40);
      lines = Math.max(1, bySize, lineBreaks(a.toString()), lineBreaks(b.toString()));
    } else {
      const [a, b] = [content(e, 0).toString("utf8"), content(e, 1).toString("utf8")];
      const hidden = a.search(HIDDEN_BREAK) >= 0 || b.search(HIDDEN_BREAK) >= 0;
      lines = hidden ? diffLines(git.top, a, b) : Number(e.added) + Number(e.deleted);
    }
    report.code += lines;
    if (lines > 0 && (e.added === "-" || e.deleted === "-")) report.binary.push({ path, lines });
  }
  return report;
}
