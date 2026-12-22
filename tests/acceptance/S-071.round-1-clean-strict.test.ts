// Stricter acceptance tests for S-071, written by the reviewer of its pull request (ADR 0008).
// They assert only what AC1, AC2 and AC4 already require: an extra review is attested by a person,
// whatever `gates:` says about a gate of the same name.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const STORY = `---
id: S-302
title: "Fixture story"
epic: E1
status: in_review
risk: medium
sprint: 1
depends_on: []
scope:
  include:
    - "src/**"
---
`;

let dir = "";
const path = (rel: string) => join(dir, rel);

/** A medium story whose level adds `extra`; the gates `lint` and `sonar` are commands that pass. */
function project(extra: string): void {
  mkdirSync(path(".sprint/stories"), { recursive: true });
  mkdirSync(path(".sprint/epics"));
  writeFileSync(path(".sprint/epics/E1.md"), "---\nid: E1\ntitle: E\nstories: [S-302]\n---\n");
  writeFileSync(path(".sprint/stories/S-302.md"), STORY);
  writeFileSync(
    path(".sprint/workflow.yaml"),
    `version: 1
states: [{ id: in_review }, { id: merged }]
transitions: [{ from: in_review, to: merged, gates: [lint, human_approval] }]
gates:
  lint: { commands: ["exit 0"] }
  sonar: { commands: ["exit 0"] }
  human_approval: { description: Fixture manual gate. }
risk: { medium: { extra: [${extra}] } }
`,
  );
}

function move(...confirmed: string[]) {
  const args = ["move", "S-302", "merged", ...confirmed.flatMap((g) => ["--confirm", g])];
  const r = spawnSync(process.execPath, [CLI, ...args, "--dir", dir], { encoding: "utf8" });
  const out = `${r.stdout}${r.stderr}`;
  return { code: r.status, out, lines: out.split("\n").map((l) => l.trim()) };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "spl-s071-strict-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("S-071 AC1, AC2, AC4: a command that passes does not attest an extra review", () => {
  it.each([
    ["a command gate outside the transition", "sonar"],
    ["a command gate of the transition", "lint"],
  ])("an extra review with the name of %s still needs --confirm", (_what, name) => {
    project(name);
    const missing = move("human_approval");
    expect(missing.code, missing.out).toBe(1);
    expect(missing.lines, missing.out).toContain(`✗ ${name}`);
    expect(missing.out).toContain(`--confirm ${name}`);
    expect(readFileSync(path(".sprint/stories/S-302.md"), "utf8")).toBe(STORY);
    const recorded = readFileSync(path(".sprint/ledger.jsonl"), "utf8").trimEnd().split("\n");
    expect(recorded).toHaveLength(1);
    expect(JSON.parse(recorded[0] ?? "")).toMatchObject({
      kind: "gate",
      gate: name,
      story: "S-302",
      command: "spl move",
      manual: true,
      from: "in_review",
      to: "merged",
      ok: false,
    });

    const moved = move("human_approval", name);
    expect(moved.code, moved.out).toBe(0);
    expect(moved.lines).toContain(`✓ ${name} (attested with --confirm)`);
    expect(readFileSync(path(".sprint/stories/S-302.md"), "utf8")).toBe(
      STORY.replace("status: in_review", "status: merged"),
    );
  });
});
