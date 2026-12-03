import { z } from "zod";
import type { SprintProject } from "../../model/load.js";
import type { Story } from "../../model/schema.js";
import { findTransition, type Workflow } from "../../workflow/workflow.js";
import { type GitHubClient, issueShape, SyncError } from "./client.js";
import { findIssue } from "./push.js";

export const MERGED = "merged";
/** States at or past `merged`: a story there has nothing to pull. */
const SETTLED = new Set([MERGED, "done"]);
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

const stateShape = issueShape.extend({
  state: z.string(),
  state_reason: z.string().nullable().optional(),
});
const eventShape = z.object({ event: z.string(), commit_id: z.string().nullable().optional() });
const pullShape = z.object({ number: z.number().int(), merged_at: z.string().nullable() });

export interface PullMove {
  story: Story;
  gates: string[];
  line: string;
}

export interface PullPlan {
  moves: PullMove[];
  /** Merged on GitHub, but the workflow has no transition to `merged` from the story's status. */
  forbidden: string[];
  /** Closed on GitHub without a merged pull request: reported, never applied. */
  notMerged: string[];
}

/**
 * The merged pull request that closed issue `n`, or why there is none. The evidence is the issue's
 * last `closed` event: it must name a commit, and a merged pull request must contain that commit.
 */
async function mergedBy(client: GitHubClient, n: number): Promise<number | string> {
  const events = await client.list(`/issues/${n}/events`, eventShape);
  const sha = events.filter((e) => e.event === "closed").at(-1)?.commit_id;
  if (!sha) return "was closed without a commit (by hand)";
  if (!SHA.test(sha)) throw new SyncError(`issue #${n}: unexpected commit id in its events`);
  const pulls = await client.list(`/commits/${sha}/pulls`, pullShape);
  const merged = pulls.find((p) => p.merged_at);
  return merged?.number ?? `was closed by commit ${sha.slice(0, 7)}, in no merged pull request`;
}

/**
 * Reads GitHub and decides, without writing anything, which stories move to `merged`. Every
 * story's issue is resolved first, so a conflict stops the run before any request for evidence.
 */
export async function planPull(
  project: SprintProject,
  workflow: Workflow,
  client: GitHubClient,
  only: ReadonlySet<string> | undefined,
): Promise<PullPlan> {
  if (!workflow.states.some((s) => s.id === MERGED)) {
    throw new SyncError(`the workflow has no ${MERGED} state`);
  }
  const all = await client.list("/issues?state=all", stateShape);
  const issues = all.filter((i) => i.pull_request == null);
  const found = project.stories.map((story) => ({
    story,
    issue: findIssue({ ...story, issue: story.issue }, issues),
  }));
  const plan: PullPlan = { moves: [], forbidden: [], notMerged: [] };
  for (const { story, issue } of found) {
    if (only && !only.has(story.id)) continue;
    if (!issue || issue.state !== "closed" || SETTLED.has(story.status)) continue;
    const at = `${story.id}: issue #${issue.number}`;
    const by =
      issue.state_reason === "not_planned"
        ? "was closed as not planned"
        : await mergedBy(client, issue.number);
    if (typeof by === "string") {
      plan.notMerged.push(`${at} ${by}; not applied`);
      continue;
    }
    const transition = findTransition(workflow, story.status, MERGED);
    const pr = `closed by merged pull request #${by}`;
    if (!transition) {
      plan.forbidden.push(
        `${at} ${pr}, but the workflow does not allow ${story.status} -> ${MERGED}; not applied`,
      );
      continue;
    }
    plan.moves.push({
      story,
      gates: transition.gates,
      line: `${story.id}: ${story.status} -> ${MERGED} (issue #${issue.number} ${pr})`,
    });
  }
  return plan;
}
