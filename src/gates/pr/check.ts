// `spl check pr`: the deterministic pull request gates of S-010, run in CI by the spl-gates
// action. Every gate runs; any failure or error fails the check (fail closed).
import { parse } from "yaml";
import { Git } from "../dod/oracle.js";
import type { PullRequest } from "./event.js";
import { changedUnder, JUDGE_PATHS, PILOT_PATHS, runnerChanges } from "./judge.js";
import { lockedChanges } from "./locked.js";
import { measure } from "./size.js";
import { missingStories, referencedStories } from "./story.js";
import { TRUST_LABEL, trustedChanges } from "./trusted.js";

export const APPROVE_LABEL = "oracle-change-approved";
export const NO_STORY_LABEL = "no-story";

export interface PrGate {
  name: "oracle" | "size" | "story" | "workflow" | "trusted";
  ok: boolean;
  details: string[];
  /** A report that never fails the check (S-022 AC4). */
  notice?: boolean;
}

interface Config {
  /** Union of `oracle.protected_paths` at the merge base and at HEAD. */
  patterns: string[];
  /** The smaller `limits.max_pr_changed_lines` of the merge base and HEAD. */
  limit: number;
}

export function validated(doc: unknown, where: string): Config {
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

/**
 * The gates' configuration from `.sprint/workflow.yaml` at HEAD and at the merge base, so that a
 * pull request can neither unprotect the oracle nor raise the limit it is judged by. Both copies
 * must be valid; a base without the file (a repository adopting Sprintloop) uses HEAD's alone.
 */
export function readConfig(git: Git, prefix: string, base: string, headRev = "HEAD"): Config {
  const file = `${prefix}.sprint/workflow.yaml`;
  const head = validated(configAt(git, prefix, headRev, "HEAD"), "HEAD");
  if (git.lines("ls-tree", "-z", "--name-only", base, "--", file).length === 0) return head;
  const atBase = validated(configAt(git, prefix, base, "merge base"), "merge base");
  return {
    patterns: [...new Set([...atBase.patterns, ...head.patterns])],
    limit: Math.min(atBase.limit, head.limit),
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
  const text = git.run(["show", `${rev}:${prefix}.sprint/workflow.yaml`]);
  try {
    return parse(text, { logLevel: "error" });
  } catch (err) {
    const at = Object(err).linePos?.[0];
    const where = at ? ` at line ${Number(at.line)}, column ${Number(at.col)}` : "";
    throw new Error(`${label}: .sprint/workflow.yaml does not parse${where}`);
  }
}

/** Whether `git version` output names 2.40 or later, which `--attr-source` needs. */
export function gitSupportsAttrSource(version: string): boolean {
  const match = /git version (\d+)\.(\d+)/.exec(version);
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 2 || (major === 2 && minor >= 40);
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
  const version = new Git(root).run(["version"]).trim();
  if (!gitSupportsAttrSource(version)) {
    throw new Error(`git 2.40 or later is needed (for --attr-source); found "${version}"`);
  }
  const [top = "", prefix = "", shallow] = new Git(root)
    .run(["rev-parse", "--show-toplevel", "--show-prefix", "--is-shallow-repository"])
    .split("\n");
  if (shallow !== "false") {
    throw new Error("shallow clone: check out with full history (fetch-depth: 0)");
  }
  const git = new Git(top);
  const here = new Git(root);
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
  let config: Config | undefined;
  const configOf = () => {
    config ??= readConfig(git, prefix, base);
    return config;
  };

  const oracle = gate("oracle", () => {
    const changes = lockedChanges(git, root, prefix, configOf().patterns, base);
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
    const limit = configOf().limit;
    const r = measure(here, base);
    const verdict = r.code > limit ? `over the limit of ${limit}` : `limit ${limit}`;
    const details = [
      `${r.code} changed lines of code (${verdict}: limits.max_pr_changed_lines, the smaller of the merge base and HEAD)`,
      `${r.excluded} changed lines not counted (tests, docs, root Markdown, .sprint, package-lock.json; ADR 0009)`,
      ...r.binary.map(
        (b) =>
          `  ${JSON.stringify(b.path)} (binary, counted as ${b.lines} line${b.lines === 1 ? "" : "s"})`,
      ),
      ...r.links.map(
        (path) => `  ${JSON.stringify(path)} (a symlink or gitlink in a counted path)`,
      ),
    ];
    return { ok: r.code <= limit && r.links.length === 0, details };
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
      changedUnder(git, base, folders).map((p) => `  ${JSON.stringify(p)}`);
    const paths = under(JUDGE_PATHS);
    const pilot = under(PILOT_PATHS);
    const { lines, refused } = runnerChanges(git, prefix, base);
    const runner = lines.map((p) => `  ${p}`);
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
    const listed = trustedChanges(git, prefix, base, pr.baseSha).map((c) => `  ${c}`);
    if (listed.length === 0) return { ok: true, details: [] };
    const ok = labels.has(TRUST_LABEL);
    const how = ok ? `allowed by the label ${TRUST_LABEL}` : `without the label ${TRUST_LABEL}`;
    return { ok, details: [`files or keys the judge trusts changed, ${how}:`, ...listed] };
  });

  return [oracle, size, story, workflow, ...(trusted.details.length > 0 ? [trusted] : [])];
}
