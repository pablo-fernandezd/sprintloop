import { z } from "zod";
import type { SprintProject } from "../../model/load.js";
import type { Story } from "../../model/schema.js";
import { extraReviews, MERGED } from "../../workflow/risk.js";
import { findTransition, type Workflow } from "../../workflow/workflow.js";
import { type GitHubClient, issueShape, SyncError } from "./client.js";
import { findIssue } from "./push.js";

export { MERGED };

/** States at or past `merged`: a story there has nothing to pull. */
const SETTLED = new Set([MERGED, "done"]);
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

const stateShape = issueShape.extend({
  state: z.string(),
  state_reason: z.string().nullable().optional(),
  closed_at: z.string().nullable().optional(),
});
type IssueState = z.infer<typeof stateShape>;
const prShape = z.object({ merged_at: z.string().nullable().optional() });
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

/** GitHub's closing keywords for issue `n` of the same repository (`Closes #25`, not `#250`). */
const closes = (n: number) =>
  new RegExp(`(?<![\\w/-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \\t]+#${n}(?!\\w)`, "i");
/** GitHub closes the issue as part of the merge: seconds apart on this repository. */
export const CLOSE_WINDOW_MS = 60_000;

/**
 * Merged pull requests, from the issue list, whose description closes `issue` with a keyword
 * (GitHub reads the description, not the title) and that merged at most CLOSE_WINDOW_MS before
 * the issue's last close. A close later than that was not the merge's (by hand, after a reopen).
 */
export function closingPulls(issue: IssueState, all: IssueState[]): number[] {
  const closedAt = Date.parse(issue.closed_at ?? "");
  const keyword = closes(issue.number);
  return all
    .filter((pr) => {
      const merged = Date.parse(prShape.safeParse(pr.pull_request).data?.merged_at ?? "");
      const gap = closedAt - merged;
      return gap >= 0 && gap <= CLOSE_WINDOW_MS && keyword.test(pr.body ?? "");
    })
    .map((pr) => pr.number);
}

const repoShape = z.object({ default_branch: z.string() });
const baseShape = z.object({ base: z.object({ ref: z.string() }) });

/**
 * The merged pull request that closed `issue`, or why there is none. (1) A pull request from
 * `closingPulls` merged into the default branch (GitHub ignores keywords elsewhere). (2) Else the
 * issue's last `closed` event names a commit that a merged pull request contains (a commit message).
 */
async function mergedBy(client: GitHubClient, issue: IssueState, all: IssueState[], branch: Lazy) {
  const n = issue.number;
  for (const pull of closingPulls(issue, all)) {
    const pr = baseShape.safeParse(await client.request("GET", client.path(`/pulls/${pull}`)));
    if (!pr.success)
      throw new SyncError(`GET ${client.path(`/pulls/${pull}`)}: unexpected response`);
    if (pr.data.base.ref === (await branch())) return pull;
  }
  const events = await client.list(`/issues/${n}/events`, eventShape);
  const sha = events.filter((e) => e.event === "closed").at(-1)?.commit_id;
  if (!sha) return "was closed by no merged pull request and no commit";
  if (!SHA.test(sha)) throw new SyncError(`issue #${n}: unexpected commit id in its events`);
  const pulls = await client.list(`/commits/${sha}/pulls`, pullShape);
  const merged = pulls.find((p) => p.merged_at);
  return merged?.number ?? `was closed by commit ${sha.slice(0, 7)}, in no merged pull request`;
}

type Lazy = () => Promise<string>;

/** The repository's default branch, read once and only when a keyword pull request needs it. */
function defaultBranch(client: GitHubClient): Lazy {
  let branch: Promise<string> | undefined;
  return () => {
    branch ??= client.request("GET", client.path("")).then((answer) => {
      const repo = repoShape.safeParse(answer);
      if (!repo.success) throw new SyncError(`GET ${client.path("")}: unexpected response`);
      return repo.data.default_branch;
    });
    return branch;
  };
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
  const pr = all.find(
    (i) => i.pull_request != null && project.stories.some((s) => s.issue === i.number),
  );
  if (pr) throw new SyncError(`issue #${pr.number}, named by issue: in a story, is a pull request`);
  const branch = defaultBranch(client);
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
        : await mergedBy(client, issue, all, branch);
    if (typeof by === "string") {
      plan.notMerged.push(`${at} ${by}: not merged, not applied`);
      continue;
    }
    const transition = findTransition(workflow, story.status, MERGED);
    const pr = `closed by merged pull request #${by}`;
    if (!transition) {
      plan.forbidden.push(
        `${at} ${pr}; forbidden: the workflow does not allow ${story.status} -> ${MERGED}, not applied`,
      );
      continue;
    }
    plan.moves.push({
      story,
      gates: [...new Set([...transition.gates, ...extraReviews(project.root, story.risk)])],
      line: `${story.id}: ${story.status} -> ${MERGED} (issue #${issue.number} ${pr})`,
    });
  }
  return plan;
}
