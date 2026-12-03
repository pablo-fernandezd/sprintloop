import { describe, expect, it } from "vitest";
import type { SprintProject } from "../../../src/model/load.js";
import type { Story } from "../../../src/model/schema.js";
import type { GitHubClient } from "../../../src/sync/github/client.js";
import { planPull } from "../../../src/sync/github/pull.js";
import { parseWorkflow } from "../../../src/workflow/workflow.js";

const SHA = "a".repeat(40);

const story = (id: string, status: string, issue: number): Story =>
  ({ id, status, issue, file: `/x/.sprint/stories/${id}.md` }) as unknown as Story;
const project = (...stories: Story[]) => ({ stories }) as unknown as SprintProject;
const issue = (number: number, id: string, state = "closed", reason: string | null = null) => ({
  id: number,
  number,
  title: id,
  body: `<!-- spl:id ${id} -->\n`,
  labels: [],
  state,
  state_reason: reason,
});

const workflow = (moves: [string, string][]) =>
  parseWorkflow({
    version: 1,
    states: ["in_progress", "verified", "in_review", "merged", "done"].map((id) => ({ id })),
    transitions: moves.map(([from, to]) => ({ from, to, gates: [] })),
  });

/** A client whose lists come from `answers`, by path prefix; it records each path. */
function fake(answers: Record<string, unknown[]>, asked: string[] = []) {
  return {
    repo: "o/r",
    list: async (suffix: string) => {
      asked.push(suffix);
      const key = Object.keys(answers).find((k) => suffix.startsWith(k));
      if (!key) throw new Error(`unexpected ${suffix}`);
      return answers[key];
    },
  } as unknown as GitHubClient;
}

const merged = { number: 9, merged_at: "2026-01-01T00:00:00Z" };

describe("planPull", () => {
  it("follows the workflow's own transitions, not a fixed state", async () => {
    const client = fake({
      "/issues?": [issue(1, "S-001")],
      "/issues/1/events": [{ event: "closed", commit_id: SHA }],
      [`/commits/${SHA}/pulls`]: [{ number: 8, merged_at: null }, merged],
    });
    const plan = await planPull(
      project(story("S-001", "verified", 1)),
      workflow([["verified", "merged"]]),
      client,
      undefined,
    );
    expect(plan.moves.map((m) => m.line)).toEqual([
      "S-001: verified -> merged (issue #1 closed by merged pull request #9)",
    ]);
  });

  it("fails closed when the workflow has no merged state", async () => {
    const wf = parseWorkflow({ version: 1, states: [{ id: "in_review" }], transitions: [] });
    await expect(planPull(project(), wf, fake({}), undefined)).rejects.toThrow(/no merged state/);
  });

  it("refuses a commit id that is not a sha, before using it in a path", async () => {
    const asked: string[] = [];
    const client = fake(
      {
        "/issues?": [issue(1, "S-001")],
        "/issues/1/events": [{ event: "closed", commit_id: "../x" }],
      },
      asked,
    );
    const wf = workflow([["in_review", "merged"]]);
    await expect(
      planPull(project(story("S-001", "in_review", 1)), wf, client, undefined),
    ).rejects.toThrow(/unexpected commit id/);
    expect(asked.some((p) => p.includes("x/pulls"))).toBe(false);
  });

  it("reads no evidence for settled, open, not planned or unselected stories", async () => {
    const asked: string[] = [];
    const client = fake(
      {
        "/issues?": [
          issue(1, "S-001"),
          issue(2, "S-002"),
          issue(3, "S-003", "open"),
          issue(4, "S-004", "closed", "not_planned"),
          issue(5, "S-005"),
        ],
      },
      asked,
    );
    const plan = await planPull(
      project(
        story("S-001", "merged", 1),
        story("S-002", "done", 2),
        story("S-003", "in_review", 3),
        story("S-004", "in_review", 4),
        story("S-005", "in_review", 5),
      ),
      workflow([["in_review", "merged"]]),
      client,
      new Set(["S-001", "S-002", "S-003", "S-004"]),
    );
    expect(asked).toEqual(["/issues?state=all"]);
    expect(plan.moves).toEqual([]);
    expect(plan.notMerged).toEqual(["S-004: issue #4 was closed as not planned; not applied"]);
  });
});
