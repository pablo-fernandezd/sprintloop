import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SprintProject } from "../../../src/model/load.js";
import type { Story } from "../../../src/model/schema.js";
import type { GitHubClient } from "../../../src/sync/github/client.js";
import { closingPulls, planPull } from "../../../src/sync/github/pull.js";
import { parseWorkflow } from "../../../src/workflow/workflow.js";

const SHA = "a".repeat(40);

/** A project root whose workflow.yaml has only what planPull reads from the file: `risk`. */
let root = "";
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "spl-pull-"));
  mkdirSync(join(root, ".sprint"));
  writeFileSync(
    join(root, ".sprint", "workflow.yaml"),
    "risk:\n  medium: { extra: [tide_check] }\n",
  );
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const story = (id: string, status: string, issue: number): Story =>
  ({ id, status, issue, risk: "medium", file: `/x/.sprint/stories/${id}.md` }) as unknown as Story;
const project = (...stories: Story[]) => ({ root, stories }) as unknown as SprintProject;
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
    expect(plan.moves[0]?.gates).toEqual(["tide_check"]);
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
    expect(plan.notMerged).toEqual([
      "S-004: issue #4 was closed as not planned: not merged, not applied",
    ]);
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
const LONG_BEFORE = "2026-12-03T11:57:00Z";

describe("closingPulls: merged pull requests that close the issue by keyword", () => {
  it.each([
    ["Closes #25", "Closes #25"],
    ["fixes: #25", "fixes: #25"],
    ["a keyword on a later line", "Some text.\nRESOLVED #25"],
  ])("matches %s", (_name, body) => {
    expect(closingPulls(closedIssue(25, T), [pr(52, body, BEFORE)])).toEqual([52]);
  });

  it("matches a close in the same second as the merge", () => {
    expect(closingPulls(closedIssue(25, T), [pr(52, "Closes #25", T)])).toEqual([52]);
  });

  it("ignores a mention, unmerged, other numbers, titles, odd spacing and a close long after", () => {
    const all = [
      pr(66, "Status after #25 merged. See #25.", null),
      pr(67, "See #25 and refs #25.", BEFORE),
      pr(68, "Closes #25", null),
      pr(69, "Closes #250 and fixes #125, fix#25", BEFORE),
      pr(70, "Closes #25", AFTER),
      pr(71, "Closes acme/other#25", BEFORE),
      pr(72, "Plain body.", BEFORE, "Fixes #25"),
      pr(73, "Closes\n#25, closes #25x, auto-closes #25", BEFORE),
      pr(74, "Closes #25", LONG_BEFORE),
    ];
    expect(closingPulls(closedIssue(25, T), all)).toEqual([]);
  });

  it("lists every candidate, and needs the issue's closed_at", () => {
    const all = [pr(66, "See #25", BEFORE), pr(52, "Closes #25", BEFORE), pr(53, "Fixes #25", T)];
    expect(closingPulls(closedIssue(25, T), all)).toEqual([52, 53]);
    expect(closingPulls(closedIssue(25, null), all)).toEqual([]);
    expect(closingPulls(closedIssue(25, T), [{ ...issue(52, "x"), body: "Closes #25" }])).toEqual(
      [],
    );
  });
});

/** A client for planPull with a keyword close: `bases` gives each pull request's base branch. */
function keywordClient(bases: Record<number, string>, asked: string[], all: unknown[]) {
  return {
    repo: "o/r",
    path: (suffix: string) => `/repos/o/r${suffix}`,
    list: async (suffix: string) => {
      asked.push(suffix);
      if (suffix.startsWith("/issues?")) return all;
      if (suffix.startsWith("/issues/25/events")) return [{ event: "closed", commit_id: null }];
      throw new Error(`unexpected ${suffix}`);
    },
    request: async (_method: string, path: string) => {
      asked.push(path);
      if (path === "/repos/o/r") return { default_branch: "main" };
      const n = Number(/\/pulls\/(\d+)$/.exec(path)?.[1]);
      if (bases[n]) return { base: { ref: bases[n] } };
      throw new Error(`unexpected ${path}`);
    },
  } as unknown as GitHubClient;
}

describe("planPull with a keyword close", () => {
  const run = (client: GitHubClient) =>
    planPull(
      project(story("S-001", "in_review", 25)),
      workflow([["in_review", "merged"]]),
      client,
      undefined,
    );

  it("moves a story when the pull request merged into the default branch", async () => {
    const asked: string[] = [];
    const all = [closedIssue(25, T), pr(52, "Closes #25", BEFORE)];
    const plan = await run(keywordClient({ 52: "main" }, asked, all));
    expect(plan.moves.map((m) => m.line)).toEqual([
      "S-001: in_review -> merged (issue #25 closed by merged pull request #52)",
    ]);
    expect(asked).toEqual(["/issues?state=all", "/repos/o/r/pulls/52", "/repos/o/r"]);
  });

  it("ignores a pull request merged into another branch, and tries the next one", async () => {
    const asked: string[] = [];
    const all = [closedIssue(25, T), pr(52, "Closes #25", BEFORE), pr(53, "Fixes #25", T)];
    const plan = await run(keywordClient({ 52: "develop", 53: "main" }, asked, all));
    expect(plan.moves.map((m) => m.line)).toEqual([
      "S-001: in_review -> merged (issue #25 closed by merged pull request #53)",
    ]);
    const only = await run(keywordClient({ 52: "develop" }, [], all.slice(0, 2)));
    expect(only.moves).toEqual([]);
    expect(only.notMerged).toEqual([
      "S-001: issue #25 was closed by no merged pull request and no commit: not merged, not applied",
    ]);
  });

  it("fails closed when issue: names a pull request", async () => {
    const all = [pr(25, "Closes #24", BEFORE)];
    await expect(run(keywordClient({}, [], all))).rejects.toThrow(/#25.*is a pull request/);
  });
});
