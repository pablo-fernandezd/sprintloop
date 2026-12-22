import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addHumanCheck, checkLedger } from "../../../src/cli/ledger.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("spl ledger check (S-069)", () => {
  it("names a problem on one line, with no hidden character or workflow command", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-ledger-"));
    dirs.push(dir);
    mkdirSync(join(dir, ".sprint"));
    const tokens = { input: 0, output: 0, cache_creation: 0, cache_read: 0, total: 0 };
    const line = {
      kind: "run",
      story: "S-001",
      session_id: "s",
      at: "2026-12-22T00:00:00.000Z",
      duration_ms: 1,
      tokens,
      cost_usd: 0,
      models: { "m\u202En\n::error::x##[y": { ...tokens, input: -1, cost_usd: 0 } },
    };
    writeFileSync(join(dir, ".sprint", "ledger.jsonl"), `${JSON.stringify(line)}\n`);
    const said: string[] = [];
    vi.spyOn(console, "error").mockImplementation((text) => said.push(text));
    expect(checkLedger(dir)).toBe(1);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("line 1: ");
    expect(said[0]).toContain("m?n?:\u2060:error:\u2060:x#\u2060#[y");
    expect(said[0]).not.toMatch(/\n|\u202E/);
  });

  it("shows the ledger's path by the same rule", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-ledger-a\u202Eb\n::c##[d-"));
    dirs.push(dir);
    mkdirSync(join(dir, ".sprint"));
    writeFileSync(join(dir, ".sprint", "ledger.jsonl"), "not JSON\n");
    const said: string[] = [];
    vi.spyOn(console, "error").mockImplementation((text) => said.push(text));
    expect(checkLedger(dir)).toBe(1);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("a?b?:\u2060:c#\u2060#[d-");
    expect(said[0]).not.toMatch(/\n|\u202E/);
  });
});

describe("spl ledger add-human-check (S-042)", () => {
  it("names the option, or the story, that it refuses, and writes no ledger", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-ledger-"));
    dirs.push(dir);
    mkdirSync(join(dir, ".sprint"));
    const said: string[] = [];
    vi.spyOn(console, "error").mockImplementation((text) => said.push(text));
    const given = { dir, story: "S-001", checks: "1" };
    expect(addHumanCheck({ ...given, minutes: "2 h" })).toBe(1);
    expect(addHumanCheck({ ...given, findings: "" })).toBe(1);
    expect(addHumanCheck({ ...given, checks: "9007199254740992" })).toBe(1);
    expect(addHumanCheck({ ...given, story: "S-1" })).toBe(1);
    expect(addHumanCheck(given)).toBe(1);
    const start = "✗ spl ledger add-human-check: ";
    expect(said).toEqual([
      `${start}--minutes must be a whole number of zero or more, not "2 h"`,
      `${start}--findings must be a whole number of zero or more, not ""`,
      `${start}--checks must be a whole number of zero or more, not "9007199254740992"`,
      `${start}S-1 is not a story id (S-001, for example).`,
      `${start}Unknown story S-001.`,
    ]);
    expect(existsSync(join(dir, ".sprint", "ledger.jsonl"))).toBe(false);
  });
});
