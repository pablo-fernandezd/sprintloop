import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { move } from "../../../src/cli/move.js";

let dir: string;
let out: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "spl-move-cap-"));
  out = [];
  for (const method of ["log", "error"] as const)
    vi.spyOn(console, method).mockImplementation((line: string) => void out.push(line));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const STORY = `---
id: S-001
title: "A thing"
epic: E1
status: in_review
risk: low
sprint: 1
depends_on: []
scope: { include: ["src/**"] }
---

## Acceptance criteria

- **AC1.** Given a, When b, Then c.
`;

const WORKFLOW = `version: 1
states: [{ id: backlog }, { id: in_progress }, { id: in_review }, { id: merged }]
transitions:
  - { from: in_review, to: in_progress, gates: [review_cap] }
gates:
  review_cap: { description: The cap. }
review: { max_rounds: 3 }
`;

it("the rework move passes and says that the story has no review round recorded", async () => {
  mkdirSync(join(dir, ".sprint", "stories"), { recursive: true });
  mkdirSync(join(dir, ".sprint", "epics"));
  const epic = "---\nid: E1\ntitle: E\nstories: [S-001]\n---\n";
  writeFileSync(join(dir, ".sprint", "epics", "E1.md"), epic);
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), WORKFLOW);
  writeFileSync(join(dir, ".sprint", "stories", "S-001.md"), STORY);
  expect(await move("S-001", "in_progress", { dir, confirm: [] })).toBe(0);
  expect(out.slice(0, 2)).toEqual(["✓ review_cap", "    no review round recorded for S-001"]);
});
