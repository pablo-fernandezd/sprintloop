import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { move } from "../../../src/cli/move.js";

let dir: string;
let out: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "spl-move-oracle-"));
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
status: specified
risk: low
sprint: 1
depends_on: []
scope: { include: ["src/**"] }
---

## Acceptance criteria

- **AC1.** Given a, When b, Then c.
`;

const WORKFLOW = `version: 1
states: [{ id: specified }, { id: in_progress }]
transitions:
  - { from: specified, to: in_progress, gates: [oracle_review] }
gates:
  oracle_review: { description: The review. }
oracle: { protected_paths: ["tests/**"] }
`;

const RECORD = `---
id: X-001
story: S-001
rule: status_transition
case: { from: specified, to: in_progress }
approved_by: Rowan Vale
approved_on: 2026-12-20
approved_in: https://example.invalid/cards/1
---

The tests were reviewed elsewhere.
`;

function write(files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

function git(...args: string[]): void {
  const id = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid"];
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const r = spawnSync("git", [...id, ...args], { cwd: dir, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(r.stderr);
}

it("a story without its oracle review starts only with an approved exception", async () => {
  write({
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: E\nstories: [S-001]\n---\n",
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/stories/S-001.md": STORY,
    "tests/S-001.a.test.ts": "// a\n",
  });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "test(S-001): the thing");
  expect(await move("S-001", "in_progress", { dir, confirm: ["oracle_review"] })).toBe(1);
  expect(out.slice(0, 2)).toEqual(["✗ oracle_review", "    no oracle review of S-001 is recorded"]);

  write({ ".sprint/exceptions/X-001.md": RECORD });
  git("add", ".sprint/exceptions");
  git("commit", "-q", "-m", "chore: the record");
  out = [];
  expect(await move("S-001", "in_progress", { dir, confirm: [] })).toBe(0);
  expect(out[0]).toBe("✗ oracle_review");
  expect(out.join("\n")).toContain("by the approved exception X-001");
});
