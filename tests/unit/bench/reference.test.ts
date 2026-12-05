import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { checkReferenceCommand, stopDeadline } from "../../../src/bench/reference.js";

describe("stopDeadline", () => {
  it("is the Stop hook's timeout in plugin/hooks/hooks.json", () => {
    const hooks = JSON.parse(readFileSync("plugin/hooks/hooks.json", "utf8"));
    expect(stopDeadline()).toBe(hooks.hooks.Stop[0].hooks[0].timeout);
    expect(stopDeadline()).toBe(1800);
  });
});

describe("checkReferenceCommand", () => {
  it("refuses a timeout that is not a whole number of seconds, before anything else", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const timeout of ["0", "1.5", "x", "-3", "2147484"])
        expect(await checkReferenceCommand("/nonexistent", { timeout })).toBe(1);
      expect(error.mock.calls.flat().join("\n")).toMatch(/--timeout/);
    } finally {
      error.mockRestore();
    }
  });

  it("fails on a folder without a benchmark", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await checkReferenceCommand("/nonexistent", { timeout: "10" })).toBe(1);
      expect(error.mock.calls.flat().join("\n")).toMatch(/benchmark\.yaml/);
    } finally {
      error.mockRestore();
    }
  });
});
