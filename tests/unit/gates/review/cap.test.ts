import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkReviewCap } from "../../../../src/gates/review/cap.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const round = (n: number, blocking: number) =>
  JSON.stringify({
    kind: "review_round",
    story: "S-001",
    round: n,
    stage: "pr",
    reviewer: "security",
    commit: "a".repeat(40),
    blocking,
    follow_up: 0,
    at: "2026-12-03T10:00:00.000Z",
  });

/** A project whose cap is 3 (or has no cap), with the given ledger text. */
function project(ledger: string | undefined, cap = "review: { max_rounds: 3 }\n"): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-review-cap-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".sprint"));
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), `version: 1\n${cap}`);
  if (ledger !== undefined) writeFileSync(join(dir, ".sprint", "ledger.jsonl"), ledger);
  return dir;
}

describe("checkReviewCap", () => {
  it("names the last round that blocks, the cap and its key", () => {
    const { ok, details } = checkReviewCap(
      project(`${round(4, 1)}\n${round(3, 2)}\n${round(5, 0)}\n`),
      "S-001",
    );
    expect(ok).toBe(false);
    expect(details[0]).toMatch(/round 4 .* cap is 3 \(review\.max_rounds\)/);
  });

  it("fails on a line that could be a round and cannot be read, and names it", () => {
    const cut = round(3, 1).slice(0, 40);
    const wrong = round(3, 1).replace('"round":3', '"round":"3"');
    for (const line of [cut, wrong]) {
      const { ok, details } = checkReviewCap(project(`${round(1, 1)}\n${line}\n`), "S-001");
      expect(ok).toBe(false);
      expect(details[0]).toContain("line 2");
    }
  });

  it("names five lines that cannot be read, and counts the others", () => {
    const { ok, details } = checkReviewCap(project("{\n".repeat(7)), "S-001");
    expect(ok).toBe(false);
    expect(details[0]).toContain("(line 1, line 2, line 3, line 4, line 5 and 2 more)");
    const five = checkReviewCap(project("{\n".repeat(5)), "S-001");
    expect(five.details[0]).toContain("line 5)");
  });

  it("says when the story has no pull request round recorded", () => {
    const oracle = round(1, 1).replace('"pr"', '"oracle"');
    const none = { ok: true, details: ["no review round recorded for S-001"] };
    expect(checkReviewCap(project(undefined), "S-001")).toEqual(none);
    expect(checkReviewCap(project(`${oracle}\n`), "S-001")).toEqual(none);
    expect(checkReviewCap(project(`${round(1, 1)}\n`), "S-001")).toEqual({ ok: true, details: [] });
  });

  it("passes over a wrong line of another kind", () => {
    const dir = project(`{"kind":"run","story":"S-001"}\n${round(1, 1)}\n`);
    expect(checkReviewCap(dir, "S-001").ok).toBe(true);
  });

  it("fails when the ledger is not a file, unless there is no cap", () => {
    const dir = project(undefined);
    mkdirSync(join(dir, ".sprint", "ledger.jsonl"));
    expect(checkReviewCap(dir, "S-001").ok).toBe(false);
    writeFileSync(join(dir, ".sprint", "workflow.yaml"), "version: 1\n");
    expect(checkReviewCap(dir, "S-001").ok).toBe(true);
  });
});
