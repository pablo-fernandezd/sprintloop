import { describe, expect, it } from "vitest";
import type { SprintProject } from "../../../src/model/load.js";
import type { Story } from "../../../src/model/schema.js";
import type { GitHubClient } from "../../../src/sync/github/client.js";
import { closingPull, planPull } from "../../../src/sync/github/pull.js";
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

/** Minimised shapes of the issue list: an issue closed at `closed`, and pull requests. */
const closedIssue = (number: number, closed: string | null) => ({
  ...issue(number, "S-001"),
  closed_at: closed,
});
const pr = (number: number, text: string, merged: string | null, title = `PR ${number}`) => ({
  id: number,
  number,
  title,
  body: text,
  labels: [],
  state: merged ? "closed" : "open",
  closed_at: merged,
  pull_request: { url: `https://example.invalid/pulls/${number}`, merged_at: merged },
});
const T = "2026-12-03T11:59:01Z";
const BEFORE = "2026-12-03T11:58:59Z";
const AFTER = "2026-12-03T12:10:00Z";

describe("closingPull: a merged pull request that closes the issue by keyword", () => {
  it.each([
    ["Closes #25", "Closes #25"],
    ["fixes: #25", "fixes: #25"],
    ["a keyword in the title", ""],
    ["RESOLVED #25 at the end of a line", "Some text.\nRESOLVED #25"],
  ])("matches %s", (_name, body) => {
    const title = body === "" ? "Resolve #25: the reader" : "The reader";
    expect(closingPull(closedIssue(25, T), [pr(52, body, BEFORE, title)])).toBe(52);
  });

  it("ignores a mention, an unmerged PR, another issue's number and a later merge", () => {
    const all = [
      pr(66, "Status after #25 merged. See #25.", null),
      pr(67, "See #25 and refs #25.", BEFORE),
      pr(68, "Closes #25", null),
      pr(69, "Closes #250 and fixes #125, fix#25", BEFORE),
      pr(70, "Closes #25", AFTER),
      pr(71, "Closes acme/other#25", BEFORE),
    ];
    expect(closingPull(closedIssue(25, T), all)).toBeUndefined();
  });

  it("accepts any one of several, and needs the issue's closed_at", () => {
    const all = [pr(66, "See #25", BEFORE), pr(52, "Closes #25", BEFORE)];
    expect(closingPull(closedIssue(25, T), all)).toBe(52);
    expect(closingPull(closedIssue(25, null), all)).toBeUndefined();
    expect(closingPull(closedIssue(25, T), [{ ...issue(52, "x"), body: "Closes #25" }])).toBe(
      undefined,
    );
  });

  it("moves a story on a keyword close with no commit and reads no events", async () => {
    const asked: string[] = [];
    const client = fake({ "/issues?": [closedIssue(25, T), pr(52, "Closes #25", BEFORE)] }, asked);
    const plan = await planPull(
      project(story("S-001", "in_review", 25)),
      workflow([["in_review", "merged"]]),
      client,
      undefined,
    );
    expect(plan.moves.map((m) => m.line)).toEqual([
      "S-001: in_review -> merged (issue #25 closed by merged pull request #52)",
    ]);
    expect(asked).toEqual(["/issues?state=all"]);
  });

  it("falls back to the events when only a mention exists, and reports no evidence", async () => {
    const client = fake({
      "/issues?": [closedIssue(25, T), pr(66, "See #25", BEFORE)],
      "/issues/25/events": [{ event: "closed", commit_id: null }],
    });
    const plan = await planPull(
      project(story("S-001", "in_review", 25)),
      workflow([["in_review", "merged"]]),
      client,
      undefined,
    );
    expect(plan.moves).toEqual([]);
    expect(plan.notMerged).toHaveLength(1);
  });
});
