import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LICENSES } from "../../../src/bench/benchmark.js";

describe("the license allowlist", () => {
  it("is the same in the code and in docs/bench/licenses.md", () => {
    const doc = readFileSync("docs/bench/licenses.md", "utf8");
    const ids = [...doc.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
    expect(ids).toEqual([...LICENSES]);
  });
});
