import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addHumanCheck, addReview, checkLedger } from "../../../src/cli/ledger.js";
import { checkReviewCap } from "../../../src/gates/review/cap.js";
import { ledgerPath, readLedger } from "../../../src/ledger/file.js";
import { summarizeLedger } from "../../../src/report/ledger.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("spl ledger check (S-069)", () => {
  it("names a problem on one line, with no hidden character or workflow command", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-ledger-"));
    dirs.push(dir);
    mkdirSync(join(dir, ".sprint"));
    const tokens = { input: 0, output: 0, cache_creation: 0, cache_read: 0, total: 0 };
    const line = {
      kind: "run",
      story: "S-001",
      session_id: "s",
      at: "2026-12-22T00:00:00.000Z",
      duration_ms: 1,
      tokens,
      cost_usd: 0,
      models: { "m\u202En\n::error::x##[y": { ...tokens, input: -1, cost_usd: 0 } },
    };
    writeFileSync(join(dir, ".sprint", "ledger.jsonl"), `${JSON.stringify(line)}\n`);
    const said: string[] = [];
    vi.spyOn(console, "error").mockImplementation((text) => said.push(text));
    expect(checkLedger(dir)).toBe(1);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("line 1: ");
    expect(said[0]).toContain("m?n?:\u2060:error:\u2060:x#\u2060#[y");
    expect(said[0]).not.toMatch(/\n|\u202E/);
  });

  it("shows the ledger's path by the same rule", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-ledger-a\u202Eb\n::c##[d-"));
    dirs.push(dir);
    mkdirSync(join(dir, ".sprint"));
    writeFileSync(join(dir, ".sprint", "ledger.jsonl"), "not JSON\n");
    const said: string[] = [];
    vi.spyOn(console, "error").mockImplementation((text) => said.push(text));
    expect(checkLedger(dir)).toBe(1);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("a?b?:\u2060:c#\u2060#[d-");
    expect(said[0]).not.toMatch(/\n|\u202E/);
  });
});

describe("spl ledger add-human-check (S-042)", () => {
  it("names the option, or the story, that it refuses, and writes no ledger", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-ledger-"));
    dirs.push(dir);
    mkdirSync(join(dir, ".sprint"));
    const said: string[] = [];
    vi.spyOn(console, "error").mockImplementation((text) => said.push(text));
    const given = { dir, story: "S-001", checks: "1" };
    expect(addHumanCheck({ ...given, minutes: "2 h" })).toBe(1);
    expect(addHumanCheck({ ...given, findings: "" })).toBe(1);
    expect(addHumanCheck({ ...given, checks: "9007199254740992" })).toBe(1);
    expect(addHumanCheck({ ...given, story: "S-1" })).toBe(1);
    expect(addHumanCheck(given)).toBe(1);
    const start = "✗ spl ledger add-human-check: ";
    expect(said).toEqual([
      `${start}--minutes must be a whole number of 0 or more`,
      `${start}--findings must be a whole number of 0 or more`,
      `${start}--checks must be a whole number of 0 or more`,
      `${start}S-1 is not a story id (S-001, for example).`,
      `${start}Unknown story S-001.`,
    ]);
    expect(existsSync(join(dir, ".sprint", "ledger.jsonl"))).toBe(false);
  });
});

it("a person's checks and the review rounds share a ledger, and each reader takes its own", () => {
  const dir = mkdtempSync(join(tmpdir(), "spl-ledger-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".sprint", "stories"), { recursive: true });
  const story = [
    ...["id: S-001", "title: A", "epic: E1", "status: in_review", "risk: low", "sprint: 1"],
    ...["depends_on: []", 'scope: { include: ["src/**"] }'],
  ];
  writeFileSync(
    join(dir, ".sprint", "stories", "S-001.md"),
    `---\n${story.join("\n")}\n---\n\n## Acceptance criteria\n\n- **AC1.** Given a, When b, Then c.\n`,
  );
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), "version: 1\nreview: { max_rounds: 3 }\n");
  const said: string[] = [];
  vi.spyOn(console, "log").mockImplementation((text) => said.push(text));
  const review = (blocking: string) =>
    addReview({
      ...{ dir, story: "S-001", round: "3", reviewer: "security", commit: "a".repeat(40) },
      ...{ blocking, followUp: "1", stage: "pr" },
    });
  const summary = () => summarizeLedger(readLedger(ledgerPath(dir)).lines);

  expect(addHumanCheck({ dir, story: "S-001", checks: "4" })).toBe(0);
  expect(checkReviewCap(dir, "S-001").details).toEqual(["no review round recorded for S-001"]);
  expect(review("0")).toBe(0);
  expect(checkLedger(dir)).toBe(0);
  expect(said.at(-1)).toMatch(/^OK: 2 ledger lines/);
  expect([...summary().humanChecks.keys()]).toEqual(["S-001"]);
  expect(summary().humanChecks.get("S-001")?.checks).toBe(4);
  expect(summary().stories.size).toBe(0);
  // A line of a person's checks that is not right does not stop the gate; a blocking round does.
  appendFileSync(ledgerPath(dir), '{"kind":"human_check","story":"S-001","checks":-1}\n');
  expect(checkReviewCap(dir, "S-001")).toEqual({ ok: true, details: [] });
  expect(review("1")).toBe(0);
  expect(checkReviewCap(dir, "S-001").ok).toBe(false);
});
