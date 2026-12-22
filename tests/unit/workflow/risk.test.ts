import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extraReviews } from "../../../src/workflow/risk.js";

let root = "";
const workflow = (text: string) => writeFileSync(join(root, ".sprint", "workflow.yaml"), text);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "spl-risk-"));
  mkdirSync(join(root, ".sprint"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("extraReviews", () => {
  it("returns the level's names, each once, in their order", () => {
    workflow("risk:\n  high: { extra: [b, a, b] }\n  low: { extra: [c] }\n");
    expect(extraReviews(root, "high")).toEqual(["b", "a"]);
    expect(extraReviews(root, "medium")).toEqual([]);
  });

  it("does not take a name that every object has for a level", () => {
    workflow("risk: {}\n");
    expect(extraReviews(root, "constructor")).toEqual([]);
  });

  it.each([
    ["risk with no value, as when its levels lost their indent", "risk:\nmedium: { extra: [a] }\n"],
    ["risk that is a list", "risk: [medium]\n"],
    ["a level with no value", "risk:\n  medium:\n  extra: [a]\n"],
    ["a level that is a name", "risk: { medium: security_review }\n"],
    ["a level that is a list", "risk: { medium: [security_review] }\n"],
  ])("fails on %s", (_what, text) => {
    workflow(text);
    expect(() => extraReviews(root, "medium")).toThrow(/risk\.medium\.extra/);
  });

  it("fails when workflow.yaml is missing", () => {
    expect(() => extraReviews(root, "low")).toThrow(/not found/);
  });
});
