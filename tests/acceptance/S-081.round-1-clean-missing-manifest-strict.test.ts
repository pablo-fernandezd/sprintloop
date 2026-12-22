// Stricter tests for S-081 (ADR 0008): a reviewed line whose manifest is missing because a file
// stands where a folder of the replica should be is listed as a problem, like any missing manifest.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const scratch = mkdtempSync(join(tmpdir(), "s081-strict-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const TOKENS = { input: 10, output: 0, cache_creation: 0, cache_read: 0, total: 10 };
const ROLE = { runs: 1, tokens: TOKENS, cost_usd: 0.5 };
const PREPARE = {
  schema_version: 1,
  benchmark: { id: "sum-sprint", commit: "cd".repeat(20) },
  condition: "full",
  replica: 1,
  versions: { sprintloop: "0.2.0", claude_code: "9.9.9" },
  start_commit: "ab".repeat(20),
  prepared_at: "2026-12-03T10:00:00Z",
  hashes: { workspace: {}, deps: {}, governance: {} },
  image_digest: null,
};
const LINE = {
  schema_version: 1,
  story: "S-501",
  scored_in: "host",
  models: { "model-a": { ...TOKENS, cost_usd: 0.5 } },
  tokens: TOKENS,
  cost_usd: 0.5,
  wall_time_ms: 1000,
  ended_normally: true,
  rework: null,
  review: { writer: ROLE, reviewer: ROLE, rework: ROLE },
  result: "error",
  error: "the boundary commit is missing",
};

describe("S-081 AC2 and AC5: a manifest that is missing under a file", () => {
  const places: [string, (dir: string) => void][] = [
    ["runs is a file", (dir) => writeFileSync(join(dir, "runs"), "x")],
    [
      "the story's folder is a file",
      (dir) => {
        mkdirSync(join(dir, "runs"));
        writeFileSync(join(dir, "runs", "S-501"), "x");
      },
    ],
  ];
  for (const [i, [what, place]] of places.entries())
    it(`lists the line, in plain text, when ${what}`, () => {
      const dir = join(scratch, `r${i}`, "::a##[c]\u001b[1m");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "prepare.json"), JSON.stringify(PREPARE));
      writeFileSync(join(dir, "results.jsonl"), `${JSON.stringify(LINE)}\n`);
      place(dir);
      const file = join(dir, "results.jsonl");
      const args = [CLI, "bench", "summary", file, "--model", "model-a", "--resamples", "10"];
      const s = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 60_000 });
      expect(s.status).toBe(1);
      expect(s.stdout).toBe("");
      expect(s.stderr).toMatch(/results\.jsonl: line 1: .*models cannot be read/);
      expect(s.stderr).toMatch(/^\d+ problem/m);
      const odd = s.stderr.split("\n").filter((l) => /\p{Cc}|::|##\[/u.test(l));
      expect(odd).toEqual([]);
    });
});
