// Strict acceptance tests for S-081, from the security review of round 1 (ADR 0008).
// AC1: a name is another model's unless it is the study's name exactly.
// AC5: the message that `spl bench score` prints when it stops is plain text too.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000 });
const scratch = mkdtempSync(join(tmpdir(), "s081-strict-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function bench(...args: string[]) {
  const r = spawnSync(process.execPath, [resolve("dist/cli.js"), "bench", ...args], {
    encoding: "utf8",
    timeout: 50_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const A = "model-a";
const TOKENS = { input: 10, output: 0, cache_creation: 0, cache_read: 0, total: 10 };
const usage = (name: string) => ({
  models: { [name]: { ...TOKENS, cost_usd: 0.5 } },
  tokens: TOKENS,
  cost_usd: 0.5,
});
const ROLE = { runs: 1, tokens: TOKENS, cost_usd: 0.5 };
const BY_ROLE = { writer: ROLE, reviewer: ROLE, rework: ROLE };
const TIME = "2026-12-03T10:00:00Z";
const run = (name: string) => ({
  started_at: TIME,
  wall_time_ms: 1,
  exit_code: 0,
  timed_out: false,
  invalid_json: false,
  files: [],
  ...usage(name),
  usage_error: null,
  ledger_run: true,
});

let count = 0;
/** A replica of one reviewed story, whose review and rework runs name these models. */
function replica(review: string, rework: string): string {
  const dir = join(scratch, `r${count++}`);
  mkdirSync(join(dir, "runs/S-501"), { recursive: true });
  const write = (path: string, value: object) =>
    writeFileSync(join(dir, path), `${JSON.stringify(value)}\n`);
  write("prepare.json", {
    schema_version: 1,
    benchmark: { id: "sum-sprint", commit: "cd".repeat(20) },
    condition: "full",
    replica: 1,
    versions: { sprintloop: "0.2.0", claude_code: "9.9.9" },
    start_commit: "ab".repeat(20),
    prepared_at: TIME,
    hashes: { workspace: {}, deps: {}, governance: {} },
    image_digest: null,
  });
  write("runs/S-501/manifest.json", {
    schema_version: 1,
    story: "S-501",
    start_commit: "ab".repeat(20),
    boundary_commit: "ac".repeat(20),
    started_at: TIME,
    wall_time_ms: 1,
    exit_code: 0,
    timed_out: false,
    invalid_json: false,
    restored: { differences: [], agent_ledger_lines: 0 },
    files: [],
    ...usage(A),
    ledger_run: true,
    review: {
      rounds_limit: 1,
      not_run: null,
      rounds: [
        {
          round: 1,
          definition_of_done: null,
          review: run(review),
          verdict: { blockers: ["a criterion fails"], malformed: false },
          reverted: [],
          rework: run(rework),
        },
      ],
      by_role: BY_ROLE,
    },
  });
  write("results.jsonl", {
    schema_version: 1,
    story: "S-501",
    scored_in: "host",
    ...usage(A),
    wall_time_ms: 1,
    ended_normally: true,
    rework: null,
    review: BY_ROLE,
    result: "error",
    error: "the boundary commit is missing",
  });
  return join(dir, "results.jsonl");
}
const summary = (file: string) => bench("summary", file, "--model", A, "--resamples", "5");

describe("S-081 AC1 (strict): only the study's exact name passes", () => {
  it("passes when both runs name it", () => {
    const s = summary(replica(A, A));
    expect(s.code, s.stderr).toBe(0);
  });

  const others: [string, string][] = [
    ["a space after it", `${A} `],
    ["a space before it", ` ${A}`],
    ["a line end after it", `${A}\n`],
    ["a zero-width character inside", "model\u200b-a"],
    ["a full-width letter", "\uff4dodel-a"],
  ];
  for (const [what, name] of others)
    it(`lists a review and a rework whose name has ${what}`, () => {
      const runs = [
        [replica(name, A), /\breview\b.*\bround 1\b/],
        [replica(A, name), /\brework\b.*\bround 1\b/],
      ] as const;
      for (const [file, kind] of runs) {
        const s = summary(file);
        expect(s.code, s.stdout).toBe(1);
        expect(s.stdout).toBe("");
        const lines = s.stderr.split("\n").filter((l) => l.startsWith(`${dirname(file)}/`));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(kind);
      }
    });
});

describe("S-081 AC5 (strict): the message of a score that stops is plain text", () => {
  it("breaks what it quotes, on one line", () => {
    // A name too long for the file system: score stops with an error that quotes it.
    const name = `::a\u001b[1m\n::b ##[c]\u0085${"x".repeat(300)}`;
    const s = bench(
      "score",
      join(scratch, name),
      "--benchmark",
      resolve("tests/fixtures/locked/S-048/bench"),
    );
    expect(s.code).toBe(1);
    expect(s.stdout).toBe("");
    expect(s.stderr).toContain("xxx");
    expect(s.stderr.split("\n").filter((l) => /\p{Cc}|::|##\[/u.test(l))).toEqual([]);
    expect(s.stderr.trimEnd().split("\n")).toHaveLength(1);
  });
});
