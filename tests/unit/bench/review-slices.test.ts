// S-031, round 8 of #169 (security): what the runner keeps of a review or rework output until the
// story's manifest is checked holds no V8 slice of a forged output. A short `slice()`, `split()`
// or regex capture of a long string keeps the whole string alive, so a 20-character blocker or a
// 1 KiB usage_error could hold a whole 64 Mi-character output for every round.
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { usage } from "../../../src/bench/record.js";
import { parseVerdict } from "../../../src/bench/review.js";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;
const MiB = 1024 * 1024;
const RESULT = {
  type: "result",
  session_id: "0000aaaa-0000-4000-8000-000000000001",
  duration_ms: 1,
  total_cost_usd: 0.5,
  usage: {
    input_tokens: 1,
    output_tokens: 1,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  },
};

/** One forged review: what a round keeps of its verdict and its usage. */
function forged(i: number): unknown[] {
  const pad = `${"x".repeat(4 * MiB)}${i}€`; // 8 MiB in memory: a two-byte string
  const result = `${pad}\nVerdict: blockers\n1. a.js:1 fix it now\n2. b.js:2 fix\u0000 it too`;
  const verdict = parseVerdict(JSON.stringify({ ...RESULT, result }));
  expect(verdict.blockers).toEqual(["a.js:1 fix it now", "b.js:2 fix� it too"]);
  const used = usage(JSON.stringify({ ...RESULT, modelUsage: { [pad]: {} } }));
  expect(typeof used === "string" && used.length <= 1024).toBe(true);
  return [verdict.blockers, used];
}

describe("S-031, round 8 of #169: no forged output is held through what a round keeps", () => {
  it("keeps a blocker and a usage_error as copies, never as slices of the output", () => {
    const held: unknown[] = [];
    for (let i = 0; i < 4; i++) held.push(...forged(i)); // what one call leaves is not counted
    gc();
    const before = process.memoryUsage().heapUsed;
    for (let i = 4; i < 12; i++) held.push(...forged(i));
    gc();
    // Held as slices, 8 more rounds keep 128 MiB more; as copies, a few KiB (a cache of the
    // engine's can keep the latest one or two outputs: up to 16 MiB, but never more per round).
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(48 * MiB);
    expect(held).toHaveLength(24);
  });
});
