// `spl check pr`: the deterministic pull request gates of S-010, run in CI by the spl-gates
// action. Every gate runs; any failure or error fails the check (fail closed).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { readProtectedPaths } from "../../hooks/protect-oracle/policy.js";
import { Git } from "../dod/oracle.js";
import type { PullRequest } from "./event.js";
import { lockedChanges } from "./locked.js";
import { measure } from "./size.js";
import { missingStories, referencedStories } from "./story.js";

export const APPROVE_LABEL = "oracle-change-approved";
export const NO_STORY_LABEL = "no-story";

export interface PrGate {
  name: "oracle" | "size" | "story";
  ok: boolean;
  details: string[];
}

/** `limits.max_pr_changed_lines` of `<root>/.sprint/workflow.yaml`: a positive integer. */
export function readLimit(root: string): number {
  const file = join(root, ".sprint", "workflow.yaml");
  const limit: unknown = Object(
    Object(parse(readFileSync(file, "utf8"))).limits,
  ).max_pr_changed_lines;
  if (typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0) return limit;
  throw new Error(`${file}: limits.max_pr_changed_lines must be a positive integer`);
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
  const labels = new Set(pr.labels);

  const oracle = gate("oracle", () => {
    const changes = lockedChanges(git, root, prefix, readProtectedPaths(root), base);
    if (changes.length === 0) return { ok: true, details: ["no locked file changed"] };
    const listed = changes.map((c) => `  ${c.path} (${c.where})`);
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
    const limit = readLimit(root);
    const r = measure(here, base);
    const verdict = r.code > limit ? `over the limit of ${limit}` : `limit ${limit}`;
    const details = [
      `${r.code} changed lines of code (${verdict}, limits.max_pr_changed_lines)`,
      `${r.excluded} changed lines not counted (tests, docs, root Markdown, .sprint, package-lock.json; ADR 0009)`,
      ...r.binary.map((path) => `  ${path} (binary, counted as 1 line)`),
    ];
    return { ok: r.code <= limit, details };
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

  return [oracle, size, story];
}
