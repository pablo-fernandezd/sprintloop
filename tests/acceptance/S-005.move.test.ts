// Acceptance tests for S-005. Locked oracle: do not edit while S-005 is in progress.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const FIXTURE = "tests/fixtures/locked/S-005/basic";
let dir = "";

function spl(...args: string[]) {
  const r = spawnSync(process.execPath, ["dist/cli.js", ...args, "--dir", dir], {
    encoding: "utf8",
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const story = (id: string) => readFileSync(join(dir, ".sprint/stories", `${id}.md`), "utf8");
const original = (id: string) => readFileSync(join(FIXTURE, ".sprint/stories", `${id}.md`), "utf8");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "spl-s005-"));
  cpSync(FIXTURE, dir, { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("S-005 AC1: an allowed transition", () => {
  it("changes only the status line of the story file", () => {
    const r = spl("move", "S-001", "specified");
    expect(r.code).toBe(0);
    expect(story("S-001")).toBe(original("S-001").replace("status: refined", "status: specified"));
  });
});

describe("S-005 AC2: a transition that is not declared", () => {
  it("exits 1, lists the allowed next states and leaves the file unchanged", () => {
    const r = spl("move", "S-001", "done");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/allowed/i);
    expect(r.out).toContain("specified");
    expect(story("S-001")).toBe(original("S-001"));
  });
});

describe("S-005 AC3: a transition whose gates fail", () => {
  it("exits 1, prints the failing gate and leaves the file unchanged", () => {
    const r = spl("move", "S-002", "done");
    expect(r.code).toBe(1);
    expect(r.out).toContain("fails");
    expect(r.out).not.toMatch(/passes.*fail/i);
    expect(story("S-002")).toBe(original("S-002"));
  });
});
