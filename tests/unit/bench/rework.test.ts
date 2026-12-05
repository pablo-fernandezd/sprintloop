import { describe, expect, it } from "vitest";
import { resultSchema } from "../../../src/bench/records.js";

const line = (rework: unknown) => ({
  schema_version: 1,
  story: "S-001",
  scored_in: "host",
  models: {},
  tokens: null,
  cost_usd: null,
  wall_time_ms: null,
  ended_normally: null,
  rework,
  review: null,
  result: "error",
  error: "the boundary commit is missing",
});

describe("the rework field of a result line", () => {
  it("is null or two whole counts, reworked at most added", () => {
    expect(resultSchema.safeParse(line(null)).success).toBe(true);
    expect(resultSchema.safeParse(line({ added: 4, reworked: 4 })).success).toBe(true);
    expect(resultSchema.safeParse(line({ added: 0, reworked: 0 })).success).toBe(true);
    for (const bad of [
      { added: 1, reworked: 2 },
      { added: 1 },
      { added: -1, reworked: 0 },
      { added: 1.5, reworked: 0 },
      { added: 1, reworked: 0, moved: 0 },
      0,
    ])
      expect(resultSchema.safeParse(line(bad)).success).toBe(false);
  });
});
