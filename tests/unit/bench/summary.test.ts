import { describe, expect, it } from "vitest";
import { clean, mulberry32 } from "../../../src/bench/summary.js";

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
});
