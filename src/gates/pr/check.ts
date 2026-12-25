// `spl check pr`: the deterministic pull request gates of S-010, run in CI by the spl-gates
// action. Every gate runs; any failure or error fails the check (fail closed).
import { rmSync } from "node:fs";
import { parse } from "yaml";
import { Git, GitError } from "../dod/oracle.js";
import type { PullRequest } from "./event.js";
import { humanValidation } from "./human.js";
import { changedUnder, JUDGE_PATHS, PILOT_PATHS, runnerChanges } from "./judge.js";
import { lockedByMerge, lockedChanges } from "./locked.js";
import { mergeChanges, mergeResults } from "./merge.js";
import { measure } from "./size.js";
import { missingStories, referencedStories } from "./story.js";
import { TRUST_LABEL, trustedChanges } from "./trusted.js";

export const APPROVE_LABEL = "oracle-change-approved";
export const NO_STORY_LABEL = "no-story";
export const EXCEPTION_LABEL = "exception-approved";

export interface PrGate {
  name: "oracle" | "size" | "story" | "workflow" | "trusted" | "exceptions" | "human" | "merge";
  ok: boolean;
  details: string[];
  /** A report that never fails the check (S-022 AC4). */
  notice?: boolean;
}

interface Config {
  /** Union of `oracle.protected_paths` at each commit read. */
  patterns: string[];
  /** The smallest `limits.max_pr_changed_lines` of those commits. */
  limit: number;
  /** The names of the commits whose limit that is (S-068). */
  limitFrom: string[];
}

export function validated(doc: unknown, where: string): Omit<Config, "limitFrom"> {
  const paths: unknown = Object(Object(doc).oracle).protected_paths;
  const ok = (p: unknown) => typeof p === "string" && p.trim() !== "";
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every(ok)) {
    throw new Error(`${where}: oracle.protected_paths must be a non-empty list of path patterns`);
  }
  const limit: unknown = Object(Object(doc).limits).max_pr_changed_lines;
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit <= 0) {
    throw new Error(`${where}: limits.max_pr_changed_lines must be a positive integer`);
  }
  return { patterns: paths as string[], limit };
}

/** A commit of the base branch whose rules count, with its name for messages (S-068). */
export interface BaseCommit {
  rev: string;
  from: "base.sha" | "base branch";
  /** Its merge bases with HEAD, most often one: what HEAD has of it. */
  merged: string[];
}

/**
 * The commit that the clone's `refs/remotes/origin/<branch>` names now: the event's `base.sha` can
 * be older. Undefined without such a ref; one that git cannot read, or that names no commit, throws.
 */
export function currentCommit(git: Git, branch: string): string | undefined {
  const ref = `refs/remotes/origin/${branch}`;
  const unreadable = () => new Error(`${JSON.stringify(ref)} in this clone names no commit`);
  if (git.run(["for-each-ref", "--format=%(refname)", ref]).split("\n").includes(ref)) {
    try {
      return git.run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).trim();
    } catch {
      throw unreadable();
    }
  }
  // Not listed: absent (exit status 1), or a ref that for-each-ref skips, broken or dangling.
  try {
    git.run(["symbolic-ref", "-q", ref]);
  } catch (err) {
    if (err instanceof GitError && err.status === 1) return undefined;
  }
  throw unreadable();
}

/** The event's `base.sha`, then the base branch's current commit when it is another one. */
function baseCommits(git: Git, pr: PullRequest): BaseCommit[] {
  const commit = (rev: string, from: BaseCommit["from"]): BaseCommit => {
    try {
      const merged = git.run(["merge-base", "--all", rev, "HEAD"]).trim().split("\n");
      return { rev, from, merged };
    } catch {
      throw new Error(`HEAD has no merge base with ${from} (${rev.slice(0, 7)})`);
    }
  };
  const named = commit(pr.baseSha, "base.sha");
  const current = pr.baseRef === undefined ? undefined : currentCommit(git, pr.baseRef);
  if (current === undefined || current === pr.baseSha) return [named];
  return [named, commit(current, "base branch")];
}

/**
 * The gates' configuration from `.sprint/workflow.yaml` at HEAD and at the merge base, so that a
 * pull request can neither unprotect the oracle nor raise the limit it is judged by; and at each
 * of `others`, so that it is judged by newer rules of the base branch too (S-068). Each copy must
 * be valid; a base commit without the file (a repository adopting Sprintloop) is left out.
 */
export function readConfig(
  git: Git,
  prefix: string,
  base: string,
  headRev = "HEAD",
  others: Pick<BaseCommit, "rev" | "from">[] = [],
): Config {
  const file = `${prefix}.sprint/workflow.yaml`;
  const read = [{ from: "HEAD", ...validated(configAt(git, prefix, headRev, "HEAD"), "HEAD") }];
  for (const { rev, from } of [{ rev: base, from: "merge base" }, ...others]) {
    if (git.lines("ls-tree", "-z", "--name-only", rev, "--", file).length === 0) continue;
    read.unshift({ from, ...validated(configAt(git, prefix, rev, from), from) });
  }
  const limit = Math.min(...read.map((c) => c.limit));
  return {
    patterns: [...new Set(read.flatMap((c) => c.patterns))],
    limit,
    limitFrom: read.filter((c) => c.limit === limit).map((c) => c.from),
  };
}

/**
 * The parsed `.sprint/workflow.yaml` of a commit, read from git, never through the work tree: a
 * symlink there, or in place of `.sprint`, fails (S-021 AC6). A YAML error names only its position.
 */
function configAt(git: Git, prefix: string, rev: string, label: string): unknown {
  const mode = (path: string) => git.lines("ls-tree", "-z", rev, "--", path)[0]?.split(" ")[0];
  if (
    mode(`${prefix}.sprint`) !== "040000" ||
    mode(`${prefix}.sprint/workflow.yaml`) !== "100644"
  ) {
    throw new Error(`${label}: .sprint/workflow.yaml is not a regular file`);
  }
  const text = git.run(["show", `${rev}:${prefix}.sprint/workflow.yaml`, "--"]);
  try {
    return parse(text, { logLevel: "error" });
  } catch (err) {
    const at = Object(err).linePos?.[0];
    const where = at ? ` at line ${Number(at.line)}, column ${Number(at.col)}` : "";
    throw new Error(`${label}: .sprint/workflow.yaml does not parse${where}`);
  }
}

/** Whether `git version` output names 2.40 or later. `--attr-source` came with 2.41. */
export function gitSupportsAttrSource(version: string): boolean {
  const match = /git version (\d+)\.(\d+)/.exec(version);
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 2 || (major === 2 && minor >= 40);
}

/**
 * The quoted paths at or under `folder` (from the top) that differ between `base` and `head`; a
 * rename names both sides. A name that is not UTF-8 is shown as git quotes it, byte by byte.
 */
function changedFiles(git: Git, base: string, folder: string, head = "HEAD"): string[] {
  const args = ["diff", "--name-only", "--no-renames", "--ignore-submodules=none", base, head];
  const spec = ["--", `:(top,literal)${folder}`];
  const names = git.lines(...args, "-z", ...spec);
  if (!names.some((name) => name.includes("\ufffd"))) return names.map((n) => JSON.stringify(n));
  const quoted = git.run(["-c", "core.quotePath=true", ...args, ...spec]).split("\n");
  return names.map((n, i) => (n.includes("\ufffd") ? (quoted[i] ?? "") : JSON.stringify(n)));
}

/**
 * The lines of all the lists, each as often as the list that has it most: in one list two names
 * that are not UTF-8 can look the same.
 */
function union(lists: string[][]): string[] {
  const lines = new Map<string, string>();
  for (const list of lists) {
    const times = new Map<string, number>();
    for (const line of list) {
      const n = (times.get(line) ?? 0) + 1;
      times.set(line, n);
      lines.set(`${n} ${line}`, line);
    }
  }
  return [...lines.values()];
}

/** The merges' lines of the trusted gate, with one for each file whose attributes differ (S-065). */
function oneForEachFile(lines: string[]): string[] {
  const out = new Map<string, string>();
  for (const line of lines) {
    const [, file = line, notes] = /^("(?:[^"\\]|\\.)*") \(attribute (.*)\)$/s.exec(line) ?? [];
    const other = notes && out.get(file);
    out.set(file, other ? `${other.slice(0, -1)}; or ${notes})` : line);
  }
  return [...out.values()];
}

/** Runs one gate; an exception is a failed gate with its message. */
function gate(name: PrGate["name"], run: () => Omit<PrGate, "name">): PrGate {
  try {
    return { name, ...run() };
  } catch (err) {
    return { name, ok: false, details: [`could not run: ${(err as Error).message}`] };
  }
}

/** Checks the pull request `pr` against the repository at `root`, whose HEAD is the PR head. */
export function checkPullRequest(root: string, pr: PullRequest): PrGate[] {
  const made: string[] = [];
  try {
    return judge(root, pr, made);
  } finally {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  }
}

/** The result of every gate. `made` takes the temporary folders that they read until the end. */
function judge(root: string, pr: PullRequest, made: string[]): PrGate[] {
  const version = new Git(root).run(["version"]).trim();
  if (!gitSupportsAttrSource(version)) {
    throw new Error(`git 2.41 or later is needed (for --attr-source); found "${version}"`);
  }
  const [top = "", prefix = "", shallow] = new Git(root)
    .run(["rev-parse", "--show-toplevel", "--show-prefix", "--is-shallow-repository"])
    .split("\n");
  if (shallow !== "false") {
    throw new Error("shallow clone: check out with full history (fetch-depth: 0)");
  }
  let git = new Git(top);
  let here = new Git(root);
  try {
    git.run(["rev-parse", "--verify", "--quiet", `${pr.baseSha}^{commit}`]);
  } catch {
    throw new Error(`the base commit ${pr.baseSha} is not in this clone`);
  }
  const base = git.run(["merge-base", pr.baseSha, "HEAD"]).trim();
  const head = git.run(["rev-parse", "HEAD"]).trim();
  if (head !== pr.headSha) {
    throw new Error(`HEAD is ${head}, not the pull request head ${pr.headSha}`);
  }
  const labels = new Set(pr.labels);
  let commits: BaseCommit[] | undefined;
  const commitsOf = () => {
    commits ??= baseCommits(git, pr);
    return commits;
  };
  /** Each merge base of HEAD and the base branch's current commit (S-068). */
  const mergedOf = () => (commitsOf().at(-1) as BaseCommit).merged;
  // S-087, S-090: the gates judge what the merges change on that commit, `tip`. HEAD itself is the
  // one result when it contains that commit and is judged with it as its base.
  let tip = "";
  let results: string[] = [];
  const unused: string[] = [];
  try {
    const { rev, merged } = commitsOf().at(-1) as BaseCommit;
    if (base !== rev) {
      const merges = mergeResults(git, rev, head, merged, made);
      [tip, results] = [rev, merges.results];
      unused.push(...merges.failed);
      git = new Git(top, undefined, merges.vars);
      here = new Git(root, undefined, merges.vars);
    }
  } catch (err) {
    unused.push(`the merge's result was not used: ${(err as Error).message}`);
  }
  /**
   * What `read` finds in each merge's result from that commit; without a result, in HEAD from
   * `base` and from each of those merge bases. Each line once.
   */
  const fromEach = (read: (from: string, to?: string) => string[]) => {
    if (results.length > 0) return union(results.map((tree) => read(tip, tree)));
    return [...new Set([...new Set([base, ...mergedOf()])].flatMap((from) => read(from)))];
  };
  let config: (Config & { others: BaseCommit[] }) | undefined;
  const configOf = () => {
    if (config === undefined) {
      const others = commitsOf().filter((c) => c.rev !== base);
      config = { ...readConfig(git, prefix, base, "HEAD", others), others };
    }
    return config;
  };

  const oracle = gate("oracle", () => {
    const { patterns, others } = configOf();
    const changes = lockedChanges(git, root, prefix, patterns, base, { newer: others });
    for (const tree of results) {
      const listed = new Set(changes.map((c) => c.path));
      const changed = mergeChanges(git, tip, tree);
      const more = lockedByMerge(git, root, prefix, patterns, tip, changed);
      changes.push(...more.filter((c) => !listed.has(c.path)));
      changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    }
    if (changes.length === 0) return { ok: true, details: ["no locked file changed"] };
    const listed = changes.map((c) => `  ${JSON.stringify(c.path)} (${c.where})`);
    if (labels.has(APPROVE_LABEL)) {
      return {
        ok: true,
        details: [`locked files changed, allowed by the label ${APPROVE_LABEL}:`, ...listed],
      };
    }
    return {
      ok: false,
      details: [`locked files changed without the label ${APPROVE_LABEL}:`, ...listed],
    };
  });

  const size = gate("size", () => {
    const { limit, limitFrom, others } = configOf();
    const sizes = results.map((tree) => measure(here, tip, tree));
    if (sizes.length === 0) sizes.push(measure(here, base));
    // S-090: the largest count, and the links of every result.
    const r = sizes.reduce((a, b) => (b.code > a.code ? b : a));
    const links = [...new Set(sizes.flatMap((s) => s.links))];
    const verdict = r.code > limit ? `over the limit of ${limit}` : `limit ${limit}`;
    // S-068: which commits set the limit, unless HEAD contains the base branch's current commit and
    // the limit is that of the merge base or HEAD: such a pull request keeps today's line.
    const upToDate = commitsOf()
      .slice(-1)
      .every((c) => c.merged.includes(c.rev));
    const today = limitFrom.some((name) => name === "merge base" || name === "HEAD");
    const read = others.map((c) => `, of ${c.from} (${c.rev.slice(0, 7)})`).join("");
    // Its line of what is not counted, too.
    if (results.length > 0 && upToDate) r.excluded = measure(here, base).excluded;
    const from = upToDate && today ? "" : `${read}; set by ${limitFrom.join(" and ")}`;
    // S-090: when not every result has a count that is over the limit, why, and what helps.
    const ways =
      r.code <= limit || sizes.every((s) => s.code === r.code)
        ? ""
        : "; git can merge this branch in more than one way, and this is the largest count: merging the base branch into it leaves one merge to judge";
    const details = [
      `${r.code} changed lines of code (${verdict}: limits.max_pr_changed_lines, the smaller of the merge base and HEAD${from})${ways}`,
      `${r.excluded} changed lines not counted (tests, docs, root Markdown, .sprint, package-lock.json; ADR 0009)`,
      ...r.binary.map(
        (b) =>
          `  ${JSON.stringify(b.path)} (binary, counted as ${b.lines} line${b.lines === 1 ? "" : "s"})`,
      ),
      ...links.map((path) => `  ${JSON.stringify(path)} (a symlink or gitlink in a counted path)`),
    ];
    return { ok: r.code <= limit && links.length === 0, details };
  });

  const story = gate("story", () => {
    const ids = referencedStories(pr.title, pr.body);
    const missing = missingStories(root, ids);
    if (missing.length > 0) {
      return {
        ok: false,
        details: [`no story file in .sprint/stories/ for ${missing.join(", ")}`],
      };
    }
    if (ids.length > 0) return { ok: true, details: [`references ${ids.join(", ")}`] };
    if (labels.has(NO_STORY_LABEL)) {
      return { ok: true, details: [`no story referenced; allowed by the label ${NO_STORY_LABEL}`] };
    }
    return {
      ok: false,
      details: [
        `no story id in the title or on a "Story: S-NNN" body line (label ${NO_STORY_LABEL} for a PR that is not a story)`,
      ],
    };
  });

  // S-022 AC4: under `pull_request` the workflow and `./action` come from the pull request itself.
  const workflow = gate("workflow", () => {
    const under = (folders: string[]) =>
      fromEach((from, to) => changedUnder(git, from, folders, to)).map(
        (p) => `  ${JSON.stringify(p)}`,
      );
    const paths = under(JUDGE_PATHS);
    const pilot = under(PILOT_PATHS);
    let refused = false;
    const runnerOf = (from: string, trees?: string[]) => {
      const changes = runnerChanges(git, prefix, from, trees);
      refused ||= changes.refused;
      return changes.lines;
    };
    // One line for each package, whatever each merge does to it.
    const packages =
      results.length > 0 ? runnerOf(tip, results) : fromEach((from) => runnerOf(from));
    const runner = packages.map((p) => `  ${p}`);
    if (paths.length + pilot.length + runner.length === 0) {
      return {
        ok: true,
        details: [`no change to ${JUDGE_PATHS.map((p) => `${p}/`).join(" or ")}`],
      };
    }
    return {
      ok: true,
      notice: true,
      details: [
        ...(paths.length > 0
          ? [
              "the pull request changes the job that judges it; review these files with care:",
              ...paths,
            ]
          : []),
        // S-066: before the lockfile's entries, which can be many.
        ...(pilot.length > 0
          ? [
              "the pull request changes the benchmark workflow or its container, which run with the pilot's key; review these files with care:",
              ...pilot,
            ]
          : []),
        ...(runner.length > 0
          ? ["the pull request changes the packages that run the locked tests:", ...runner]
          : []),
        ...(refused
          ? [
              'the install of the locked tests refuses these files: see each note other than "changed" or "removed"',
            ]
          : []),
      ],
    };
  });

  // S-054 AC2: shown only when something the judge trusts changed, or when it cannot be read.
  const trusted = gate("trusted", () => {
    const patterns = () => configOf().patterns;
    const changes = fromEach((from, to) =>
      trustedChanges(git, prefix, patterns, from, pr.baseSha, to),
    );
    const lines = results.length > 0 ? oneForEachFile(changes) : changes;
    const listed = lines.map((c) => `  ${c}`);
    if (listed.length === 0) return { ok: true, details: [] };
    const ok = labels.has(TRUST_LABEL);
    const how = ok ? `allowed by the label ${TRUST_LABEL}` : `without the label ${TRUST_LABEL}`;
    return { ok, details: [`files or keys the judge trusts changed, ${how}:`, ...listed] };
  });

  // S-068 AC3: shown only when an exception record changed, or when that cannot be read.
  const exceptions = gate("exceptions", () => {
    const folder = `${prefix}.sprint/exceptions`;
    const changed = (from: string, to?: string) => changedFiles(git, from, folder, to);
    // HEAD is compared with each merge base of the base branch's current commit; the event's
    // base.sha can be older. With several, a record that HEAD holds as that commit does is no change.
    const merged = results.length > 0 ? [] : mergedOf();
    const atTip =
      merged.length > 1 ? new Set(changed((commitsOf().at(-1) as BaseCommit).rev)) : undefined;
    const paths =
      results.length > 0
        ? fromEach(changed)
        : [...new Set(merged.flatMap((from) => changed(from)))]
            .filter((p) => atTip?.has(p) ?? true)
            .sort();
    const listed = paths.map((p) => `  ${p}`);
    if (listed.length === 0) return { ok: true, details: [] };
    const what = "files under .sprint/exceptions/ changed";
    if (labels.has(EXCEPTION_LABEL)) {
      return {
        ok: true,
        details: [`${what}, allowed by the label ${EXCEPTION_LABEL}:`, ...listed],
      };
    }
    const how = "a maintainer reviews each one and sets the label";
    return {
      ok: false,
      details: [`${what} without the label ${EXCEPTION_LABEL} (${how}):`, ...listed],
    };
  });

  // S-042: shown only when a story has human checks, or when that cannot be read.
  const human = gate("human", () => {
    const rev = () => (commitsOf().at(-1) as BaseCommit).rev;
    return humanValidation(git, prefix, pr, labels.has(NO_STORY_LABEL), rev);
  });

  const note: PrGate = { name: "merge", ok: true, notice: true, details: unused };
  const shown = [trusted, exceptions, human, note].filter((g) => g.details.length > 0);
  return [oracle, size, story, workflow, ...shown];
}
