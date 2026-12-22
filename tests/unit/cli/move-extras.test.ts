import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { move } from "../../../src/cli/move.js";

const STORY = `---
id: S-001
title: "Fixture"
epic: E1
status: in_review
risk: medium
sprint: 1
scope: { include: ["src/**"] }
---
`;

let dir = "";
let out: string[] = [];

/** A project whose gate `lint` runs a command that passes and whose gate `look` is manual. */
function project(extra: string): void {
  mkdirSync(join(dir, ".sprint", "stories"), { recursive: true });
  mkdirSync(join(dir, ".sprint", "epics"));
  writeFileSync(join(dir, ".sprint/epics/E1.md"), "---\nid: E1\ntitle: E\nstories: [S-001]\n---\n");
  writeFileSync(join(dir, ".sprint/stories/S-001.md"), STORY);
  writeFileSync(
    join(dir, ".sprint/workflow.yaml"),
    `version: 1
states: [{ id: in_review }, { id: merged }]
transitions: [{ from: in_review, to: merged, gates: [lint, look] }]
gates: { lint: { commands: ["exit 0"] }, look: {} }
risk: { medium: { extra: ${extra} } }
`,
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "spl-move-"));
  out = [];
  for (const method of ["log", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((line: string) => void out.push(line));
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("move to merged, when an extra review has the name of a gate of the transition", () => {
  it("asks once for a manual gate", async () => {
    project("[look]");
    expect(await move("S-001", "merged", { dir, confirm: ["look"] })).toBe(0);
    expect(out.filter((l) => l.includes("look"))).toEqual(["✓ look (attested with --confirm)"]);
  });

  it("still asks for the attestation when that gate is a command", async () => {
    project("[lint]");
    expect(await move("S-001", "merged", { dir, confirm: ["look"] })).toBe(1);
    expect(out).toContain("✗ lint");
    expect(await move("S-001", "merged", { dir, confirm: ["look", "lint"] })).toBe(0);
  });

  it("records a missing review named dor, and the other failures of the move", async () => {
    project("[dor]");
    expect(await move("S-001", "merged", { dir, confirm: [] })).toBe(1);
    const ledger = readFileSync(join(dir, ".sprint/ledger.jsonl"), "utf8").trimEnd().split("\n");
    expect(ledger.map((l) => JSON.parse(l).gate)).toEqual(["look", "dor"]);
  });
});
