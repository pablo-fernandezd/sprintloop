import { spawnSync } from "node:child_process";
import { parseFrontMatter } from "../model/frontmatter.js";

export interface Rounds {
  reviewRounds: number;
  rework: number;
}

function git(root: string, args: string[]): { ok: boolean; out: string; err: string } {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const err = r.error?.message ?? r.stderr?.trim().split("\n")[0] ?? "";
  return { ok: r.status === 0, out: r.stdout ?? "", err };
}

/** Says why the history of `root` cannot be read, or undefined when it can. */
export function historyProblem(root: string): string | undefined {
  const r = git(root, ["rev-parse", "--is-shallow-repository"]);
  if (!r.ok) return `git history unavailable, so review rounds and rework show no data: ${r.err}`;
  if (r.out.trim() === "true") {
    return "shallow clone, so review rounds and rework show no data (run git fetch --unshallow)";
  }
  if (!git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).ok) {
    return "git history unavailable (HEAD has no readable commit), so review rounds and rework show no data";
  }
  return undefined;
}

/**
 * Counts, over the commits that touch the story file (oldest first), those in which its status
 * became `in_review` (review rounds) and those in which it went from `in_review` or `verified` to
 * `in_progress` (rework). Undefined when the file has no committed history.
 */
export function storyRounds(root: string, id: string): Rounds | undefined {
  const path = `.sprint/stories/${id}.md`;
  const log = git(root, ["log", "--topo-order", "--reverse", "--format=%H", "--", path]);
  if (!log.ok) throw new Error(`git log failed for ${path}: ${log.err}`);
  const commits = log.out.split("\n").filter(Boolean);
  if (commits.length === 0) return undefined;
  const rounds = { reviewRounds: 0, rework: 0 };
  let previous: string | undefined;
  for (const sha of commits) {
    const show = git(root, ["show", `${sha}:./${path}`]);
    let status: unknown;
    try {
      status = (parseFrontMatter(show.out).data as { status?: unknown } | null)?.status;
    } catch {
      continue;
    }
    if (!show.ok || typeof status !== "string" || status === previous) continue;
    if (previous !== undefined && status === "in_review") rounds.reviewRounds++;
    if (status === "in_progress" && (previous === "in_review" || previous === "verified")) {
      rounds.rework++;
    }
    previous = status;
  }
  return rounds;
}
