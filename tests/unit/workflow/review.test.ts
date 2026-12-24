import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { maxReviewRounds } from "../../../src/workflow/review.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-max-rounds-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".sprint"));
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), text);
  return dir;
}

describe("maxReviewRounds", () => {
  it("reads the value, and nothing when there is no review key", () => {
    expect(maxReviewRounds(project("version: 1\nreview: { max_rounds: 4 }\n"))).toBe(4);
    expect(maxReviewRounds(project("version: 1\n"))).toBeUndefined();
  });

  it.each(["", " 3", " []", " {}", " { max_rounds: }", " { max_rounds: .inf }", " { rounds: 3 }"])(
    "refuses review:%s and names the key",
    (value) => {
      expect(() => maxReviewRounds(project(`review:${value}\n`))).toThrow(/review\.max_rounds/);
    },
  );

  it("throws when workflow.yaml cannot be read", () => {
    const dir = project("");
    rmSync(join(dir, ".sprint", "workflow.yaml"));
    expect(() => maxReviewRounds(dir)).toThrow();
  });
});
