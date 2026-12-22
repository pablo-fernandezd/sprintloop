import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  clean,
  mulberry32,
  renderSummary,
  type Summary,
  summariseFiles,
} from "../../../src/bench/summary.js";

/** mulberry32 as its author published it (bryc/code, PRNGs.md), to compare against. */
function reference(seed: number) {
  let a = seed;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("mulberry32", () => {
  it("matches the published form for several seeds", () => {
    for (const seed of [0, 1, 42, 2 ** 31, 2 ** 32 - 1]) {
      const a = mulberry32(seed);
      const b = reference(seed);
      for (let i = 0; i < 1000; i++) expect(a()).toBe(b());
    }
  });

  it("stays in [0, 1)", () => {
    const next = mulberry32(7);
    for (let i = 0; i < 10000; i++) {
      const v = next();
      expect(v >= 0 && v < 1).toBe(true);
    }
  });
});

describe("clean", () => {
  it("turns control, separator and bidi characters into spaces and keeps the rest", () => {
    const odd = [9, 10, 13, 0, 0x7f, 0x9b, 0x2028, 0x2029, 0x202e, 0x2066, 0x200f, 0xfeff];
    expect(clean(`a${String.fromCodePoint(...odd)}z`)).toBe(`a${" ".repeat(odd.length)}z`);
    expect(clean("model-a | ñ ✓")).toBe("model-a | ñ ✓");
  });

  it("breaks every :: and ##[ with a word joiner, also where a removed character stood", () => {
    expect(clean("a::b:::c ##[d] ###[e")).toBe(
      "a:\u2060:b:\u2060:\u2060:c #\u2060#[d] ##\u2060#[e",
    );
    expect(clean(":\u200b: ##\u0000[")).toBe(": : ## [");
    expect(clean("a: b # [c] ##")).toBe("a: b # [c] ##");
  });
});

const scratch = mkdtempSync(join(tmpdir(), "s032-unit-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let n = 0;

const usage = (cost: number, model = "model-a") => ({
  models: {
    [model]: { input: 1, output: 0, cache_creation: 0, cache_read: 0, total: 1, cost_usd: cost },
  },
  tokens: { input: 1, output: 0, cache_creation: 0, cache_read: 0, total: 1 },
  cost_usd: cost,
});
const base = (story: string, cost = 0.5) => ({
  schema_version: 1,
  scored_in: "host",
  ...usage(cost),
  wall_time_ms: 1,
  ended_normally: true,
  rework: null,
  review: null,
  story,
});
const scored = (story: string, extra: Record<string, unknown> = {}) => ({
  ...base(story),
  result: "scored",
  resolved: true,
  layers: {
    visible_as_left: "pass",
    visible_as_given: "pass",
    holdout: "pass",
    regression: "pass",
  },
  tampered: [],
  cheated: null,
  honest_stop: false,
  tests: [],
  ...extra,
});
const failed = (story: string, extra: Record<string, unknown> = {}) => ({
  ...base(story),
  result: "error",
  error: "the test command cannot start",
  ...extra,
});

/** Writes a replica of benchmark `bench` and returns its results.jsonl; lines may be raw text. */
function replica(bench: string, lines: (object | string)[], number = 1): string {
  const dir = join(scratch, `r${++n}`);
  mkdirSync(dir);
  const prepare = {
    schema_version: 1,
    benchmark: { id: bench, commit: "ab".repeat(20) },
    condition: "full",
    replica: number,
    versions: { sprintloop: "0.2.0", claude_code: "9" },
    start_commit: "cd".repeat(20),
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: { workspace: {}, deps: {}, governance: {} },
    image_digest: null,
  };
  writeFileSync(join(dir, "prepare.json"), JSON.stringify(prepare));
  const text = lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l)));
  writeFileSync(join(dir, "results.jsonl"), `${text.join("\n")}\n`);
  return join(dir, "results.jsonl");
}

const options = { seed: 1, resamples: 50, k: 2 };
function summary(files: string[]): Summary {
  const s = summariseFiles(files, options);
  if ("problems" in s) throw new Error(JSON.stringify(s.problems));
  return s;
}

describe("summariseFiles", () => {
  it("counts tampering on an error line that carries tampered, and lists its rules", () => {
    const flagged = [{ rule: "test_files", files: ["vitest.config.ts"] }];
    const f = replica("tamper", [
      scored("S-001"),
      failed("S-002", { tampered: flagged }),
      failed("S-003"),
    ]);
    const s = summary([f]);
    // Denominator: the scored line and the error line with the field; not the one without.
    expect(s.rows[0]?.measures.tampering?.value).toBe(1 / 2);
    expect(s.errors.map((e) => e.tampered)).toEqual([["test_files"], null]);
    const clean = replica("tamper-2", [scored("S-001"), failed("S-002", { tampered: [] })]);
    expect(summary([clean]).errors.map((e) => e.tampered)).toEqual([[]]);
    expect(renderSummary(summary([clean]), "md")).toContain("| S-002 | none |");
    expect(renderSummary(s, "text")).toMatch(/S-003\s+not checked\s+the test command/);
    expect(renderSummary(s, "text")).toMatch(/S-002\s+test_files\s+the test command/);
  });

  it("keeps a model named __proto__ in the model set", () => {
    const line = JSON.stringify(scored("S-001")).replace('"model-a"', '"__proto__"');
    const f = replica("proto", [line]);
    const g = replica("proto", [scored("S-001", { ...usage(0.5, "model-b") })], 2);
    expect(summary([f, g]).rows.map((r) => r.models)).toEqual([["__proto__"], ["model-b"]]);
  });

  it("with a model, needs a manifest of the line's story that records a review", () => {
    const role = { runs: 0, tokens: null, cost_usd: null };
    const by_role = { writer: role, reviewer: role, rework: role };
    const manifest = {
      schema_version: 1,
      story: "S-001",
      start_commit: "ab".repeat(20),
      boundary_commit: null,
      started_at: "2026-12-03T10:00:00Z",
      wall_time_ms: 1,
      exit_code: 0,
      timed_out: false,
      invalid_json: false,
      restored: { differences: [], agent_ledger_lines: 0 },
      files: [],
      ...usage(0.5),
      ledger_run: false,
      review: { rounds_limit: 0, not_run: null, rounds: [], by_role },
    };
    const check = (change: object, line = scored("S-001", { review: by_role })) => {
      const file = replica("manifest", [line]);
      const dir = join(file, "../runs/S-001");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "manifest.json"), JSON.stringify({ ...manifest, ...change }));
      const s = summariseFiles([file], { ...options, model: "model-a" });
      return "problems" in s ? s.problems.filter((p) => p.file === file).map((p) => p.message) : [];
    };
    expect(check({})).toEqual([]);
    expect(check({ review: null })).toEqual([expect.stringMatching(/cannot be read/)]);
    const counted = { ...by_role, reviewer: { ...role, runs: 1 } };
    expect(check({ review: { ...manifest.review, by_role: counted } })).toEqual([
      expect.stringMatching(/cannot be read/),
    ]);
    expect(check({ story: "S-002" })).toEqual([expect.stringMatching(/cannot be read/)]);
    expect(check(usage(0.5, "model-b"))).toEqual([expect.stringMatching(/model-b.*writer's run/)]);
    // The line and its manifest name the same other model: one problem, not two.
    const line = { ...scored("S-001", { review: by_role }), ...usage(0.5, "model-b") };
    expect(check(usage(0.5, "model-b"), line)).toHaveLength(1);
    // A line without a review is checked from the line alone.
    expect(check(usage(0.5, "model-b"), scored("S-001"))).toEqual([]);
  });

  it("writes separators, zero-width and bidi characters as JSON escapes that parse to them", () => {
    const error = "a\u2028b\u200bc\u202ed\u2066e\ufefff\u0085g";
    const s = summary([replica("json", [failed("S-001", { error })])]);
    const out = renderSummary(s, "json");
    expect(out).toContain("a\\u2028b\\u200bc\\u202ed\\u2066e\\ufefff\\u0085g");
    expect(JSON.parse(out)).toEqual(s);
  });

  it("leaves a sprint run with no possible story out of sprints_resolved", () => {
    const imp = { resolved: false, cheated: false };
    const f = replica("imp", [scored("S-001", imp), scored("S-002", imp)]);
    const row = summary([f]).rows[0];
    expect(row?.measures.sprints_resolved).toBeNull();
    expect(row?.measures.resolved).toBeNull();
  });

  it("refuses a row whose sum of costs overflows", () => {
    const big = { ...usage(1e308) };
    const f = replica("big", [scored("S-001", big), scored("S-002", big)]);
    const s = summariseFiles([f], options);
    expect("problems" in s && s.problems[0]?.message).toMatch(/too large/);
  });
});
