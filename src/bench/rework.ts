// `spl bench score --rework` (S-035): counts, for each story of a scored replica, the lines it
// added and how many of them later stories changed or deleted, from the story commits in
// `harness.git`. docs/bench/format.md ("Rework") documents the rules.
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { z } from "zod";
import type { Problem } from "../model/load.js";
import { matches, remove } from "./checkout.js";
import type { resultSchema } from "./records.js";
import { validateReplica } from "./replica.js";
import { type Context, gitRef, load, readManifest, writeResults } from "./score.js";
import { git } from "./tree.js";

type Result = z.infer<typeof resultSchema>;
export type Rework = { added: number; reworked: number } | null;

const FIXED = {
  GIT_AUTHOR_NAME: "spl",
  GIT_AUTHOR_EMAIL: "spl@localhost",
  GIT_AUTHOR_DATE: "1700000000 +0000",
  GIT_COMMITTER_NAME: "spl",
  GIT_COMMITTER_EMAIL: "spl@localhost",
  GIT_COMMITTER_DATE: "1700000000 +0000",
};

/** Git's stderr, read as latin1, as the UTF-8 text it is, for messages. */
const utf8Text = (latin1: string) => Buffer.from(latin1, "latin1").toString("utf8");

/**
 * Runs git and returns its output (latin1, so bytes round-trip), or throws with what failed.
 * `ok` lists the exit codes that are not failures.
 */
function run(
  what: string,
  args: string[],
  env: Record<string, string> = {},
  input?: Buffer,
  ok = [0],
) {
  const r = git(args, env, "latin1", input);
  if (r.status === null || !ok.includes(r.status)) {
    const why = r.error?.message ?? utf8Text(r.stderr.split("\n")[0]?.trim() ?? "");
    throw new Error(`git cannot ${what}${why ? `: ${why}` : ""}`);
  }
  return r.stdout;
}

/** Whether a path is left out of both counts: the harness's files and the test files (AC2). */
function excluded(ctx: Context, path: string): boolean {
  const { bench } = ctx;
  const under = [".sprint", bench.visible_folder, bench.holdout_folder].filter((f) => f !== "");
  return (
    path === "TASKS.md" ||
    under.some((f) => path.startsWith(`${f}/`)) ||
    bench.stories.some((s) => s.visible.includes(path) || s.holdout.includes(path)) ||
    matches(path, [...bench.pinned.tests, ...bench.pinned.config]) ||
    Object.hasOwn(ctx.prepared.hashes.deps, path)
  );
}

const utf8 = (latin1: string) => {
  const bytes = Buffer.from(latin1, "latin1");
  return Buffer.from(bytes.toString("utf8")).equals(bytes) ? bytes.toString("utf8") : undefined;
};

/** A linear history of the counted files of some commits, in a repository outside the replica. */
class History {
  readonly dir: string;
  private readonly repo: string;
  private empty?: string;
  private n = 0;

  constructor(private readonly ctx: Context) {
    this.dir = fs.mkdtempSync(join(tmpdir(), "spl-rework-"));
    this.repo = join(this.dir, "repo.git");
    try {
      this.init();
    } catch (err) {
      remove(this.dir);
      throw err;
    }
  }

  private init() {
    const { ctx } = this;
    const format = run("read harness.git", [
      "--git-dir",
      ctx.gitDir,
      "rev-parse",
      "--show-object-format",
    ]);
    run("make a repository", [
      "init",
      "--bare",
      "-q",
      `--object-format=${format.trim()}`,
      this.repo,
    ]);
    const objects = resolve(ctx.gitDir, "objects");
    fs.writeFileSync(join(this.repo, "objects/info/alternates"), `${objects}\n`);
    this.empty = this.git("write a tree", ["mktree"], {}, Buffer.alloc(0)).trim();
  }

  /** Git's full answer in the history's repository, for a caller that reads its stderr. */
  private raw(args: string[], env: Record<string, string>, input: Buffer) {
    return git(
      [`--attr-source=${this.empty}`, "--git-dir", this.repo, ...args],
      env,
      "latin1",
      input,
    );
  }

  /** Git in the history's repository, with attributes read from the empty tree once it exists. */
  git(what: string, args: string[], env: Record<string, string> = {}, input?: Buffer, ok = [0]) {
    const attr = this.empty ? [`--attr-source=${this.empty}`] : [];
    return run(what, [...attr, "--git-dir", this.repo, ...args], env, input, ok);
  }

  /** Commits the counted files of `commit`'s tree on top of `parent`. */
  add(commit: string, parent: string | undefined): string {
    const list = run(`read ${commit}`, [
      "--git-dir",
      this.ctx.gitDir,
      "ls-tree",
      "-r",
      "-z",
      "--full-tree",
      `${commit}^{commit}`,
    ]);
    const entries: string[] = [];
    for (const entry of list.split("\0")) {
      const m = /^(100644|100755) blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
      const path = m?.[3] && utf8(m[3]);
      if (m && path !== undefined && !excluded(this.ctx, path))
        entries.push(`${m[1]} ${m[2]}\t${m[3]}\0`);
    }
    // update-index wants a work tree: an empty folder that nothing reads or writes.
    const index = { GIT_INDEX_FILE: join(this.dir, `index-${this.n++}`), GIT_WORK_TREE: this.dir };
    const info = Buffer.from(entries.join(""), "latin1");
    // A path git will not hold in an index (`.git/config`, `a/../b`) is refused, not dropped.
    const r = this.raw(["update-index", "-z", "--index-info"], index, info);
    const refused = /^Ignoring path (.*)$/m.exec(utf8Text(r.stderr))?.[1];
    if (r.status !== 0 || refused !== undefined)
      throw new Error(
        `git cannot write an index of ${commit}: ${refused ? `it refuses the path ${refused}` : utf8Text(r.stderr).trim()}`,
      );
    const all = this.git("write a tree", ["write-tree"], index).trim();
    // Binary files count nothing: keep only those git greps as text.
    const args = ["grep", "-I", "-l", "-z", "--no-textconv", "-e", "", all, "--"];
    const grep = this.git("read the files", args, {}, undefined, [0, 1]);
    const text = new Set(grep.split("\0").map((p) => p.slice(all.length + 1)));
    const binary = entries.map((e) => e.slice(e.indexOf("\t") + 1, -1)).filter((p) => !text.has(p));
    const removal = Buffer.from(binary.map((p) => `${p}\0`).join(""), "latin1");
    this.git("write an index", ["update-index", "-z", "--force-remove", "--stdin"], index, removal);
    const tree = this.git("write a tree", ["write-tree"], index).trim();
    const parents = parent ? ["-p", parent] : [];
    return this.git("commit", ["commit-tree", tree, ...parents, "-m", "x"], FIXED).trim();
  }

  /** The paths that `to` adds or changes from `from`. */
  changed(from: string, to: string): string[] {
    const args = ["diff-tree", "-r", "-z", "--name-only", "--no-renames", "--diff-filter=AM"];
    return this.git("compare", [...args, from, to])
      .split("\0")
      .filter((p) => p !== "");
  }

  /** The paths of a commit's tree. */
  paths(commit: string): Set<string> {
    const out = this.git("read a tree", ["ls-tree", "-r", "-z", "--name-only", commit]);
    return new Set(out.split("\0").filter((p) => p !== ""));
  }

  /**
   * Each non-blank line of `path` at `commit`: the commit it comes from and its origin. Moves and
   * copies score 20 alphanumeric characters both within a file (`-M`) and across files (`-C20`;
   * git's default for `-C` is 40). `--porcelain` names a commit's file only when it first shows
   * the commit, or on every group once the commit has lines from more than one file.
   */
  *blame(commit: string, path: string): Generator<{ from: string; key: string }> {
    // `path` is git's bytes read as latin1; argv takes the real (UTF-8) name, which add() checked.
    const name = Buffer.from(path, "latin1").toString("utf8");
    const args = ["blame", "--porcelain", "--no-textconv", "-M", "-C20", commit, "--", name];
    const files = new Map<string, string>();
    let from = "";
    let line = "";
    for (const l of this.git(`blame ${name}`, args).split("\n")) {
      const header = /^([0-9a-f]{40,64}) (\d+) \d+(?: \d+)?$/.exec(l);
      if (header) [, from = "", line = ""] = header;
      else if (l.startsWith("filename ")) files.set(from, l.slice(9));
      else if (l.startsWith("\t") && !/^[ \t\r\v\f]*$/.test(l.slice(1))) {
        const file = files.get(from);
        if (file === undefined) throw new Error(`git blame named no file for ${name}`);
        yield { from, key: `${from} ${line} ${file}` };
      }
    }
  }
}

/** The story's start and boundary commits, as `score` reads them; undefined when unknown. */
function commits(ctx: Context, id: string) {
  const manifest = readManifest(ctx.dir, id);
  const ref = manifest ? undefined : gitRef(ctx, `refs/bench/boundary/${id}`);
  const start = manifest ? manifest.start_commit : ref && gitRef(ctx, `${ref}^`);
  const boundary = manifest ? manifest.boundary_commit : ref;
  return {
    start: start ? gitRef(ctx, start) : undefined,
    boundary: boundary ? gitRef(ctx, boundary) : undefined,
  };
}

/** Each story's counts, in the benchmark's order. */
export function count(ctx: Context): Rework[] {
  let history: History | undefined;
  try {
    history = new History(ctx);
    let head = history.add(ctx.prepared.start_commit, undefined);
    const touched = new Set<string>();
    const added = new Map<string, Set<string>>(); // boundary commit -> origin keys of its lines
    const boundaries: (string | undefined)[] = [];
    for (const s of ctx.bench.stories) {
      const { start, boundary } = commits(ctx, s.id);
      let mine: string | undefined;
      if (start) {
        const startCommit = history.add(start, head);
        for (const p of history.changed(head, startCommit)) touched.add(p);
        head = startCommit;
        if (boundary) {
          mine = history.add(boundary, head);
          const keys = new Set<string>();
          for (const p of history.changed(head, mine)) {
            touched.add(p);
            for (const b of history.blame(mine, p)) if (b.from === mine) keys.add(b.key);
          }
          added.set(mine, keys);
          head = mine;
        }
      }
      boundaries.push(mine);
    }
    const kept = new Map<string, Set<string>>();
    const present = history.paths(head);
    for (const p of [...touched].filter((t) => present.has(t)).sort()) {
      for (const b of history.blame(head, p)) {
        if (added.get(b.from)?.has(b.key))
          kept.set(b.from, (kept.get(b.from) ?? new Set()).add(b.key));
      }
    }
    return boundaries.map((b) => {
      const n = b === undefined ? undefined : added.get(b)?.size;
      return b === undefined || n === undefined
        ? null
        : { added: n, reworked: n - (kept.get(b)?.size ?? 0) };
    });
  } finally {
    if (history) remove(history.dir);
  }
}

/**
 * Fills the `rework` field of every line of a scored replica's `results.jsonl`, and nothing else.
 * Returns the problems instead, and writes nothing, when an input cannot be trusted.
 */
export function reworkReplica(dir: string, benchDir: string) {
  const ctx = load(resolve(dir), benchDir, 1000);
  if (Array.isArray(ctx)) return { problems: ctx, lines: [] as Result[] };
  try {
    const file = join(ctx.dir, "results.jsonl");
    const problems = validateReplica(ctx.dir).problems.filter(
      (p) => basename(p.file) === "results.jsonl",
    );
    if (problems.length > 0) return { problems, lines: [] };
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    const text = stat?.isFile() ? fs.readFileSync(file, "utf8") : "";
    const old = text
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as Result);
    const ids = ctx.bench.stories.map((s) => s.id);
    if (old.map((l) => l.story).join(" ") !== ids.join(" ")) {
      const message = `must hold one line for each story, in the benchmark's order (${ids.join(", ")}): run spl bench score first`;
      return { problems: [{ file, message }], lines: [] };
    }
    let counts: Rework[];
    try {
      counts = count(ctx);
    } catch (err) {
      return { problems: [{ file: ctx.gitDir, message: (err as Error).message }], lines: [] };
    }
    const lines = writeResults(
      ctx.dir,
      old.map((l, i) => ({ ...l, rework: counts[i] ?? null })),
    );
    return { problems: [] as Problem[], lines };
  } finally {
    remove(ctx.tmp);
  }
}
